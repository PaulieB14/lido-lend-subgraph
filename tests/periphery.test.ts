import { BigDecimal, BigInt } from "@graphprotocol/graph-ts";
import { afterEach, assert, beforeAll, beforeEach, clearStore, describe, test } from "matchstick-as/assembly/index";
import { disableTimeseries } from "../src/market";
import { Vault } from "../generated/schema";
import {
  handleAccrueInterest, handleCreateMarket, handleSetMarketController, handleSupply, handleSupplyCollateral,
} from "../src/core";
import { handleControllerCollateralActivating, handleControllerSupplyCapSet } from "../src/controller";
import {
  handleGuardianBanned, handleGuardianFlagged, handleGuardianHeartbeat, handleGuardianQuorumFrontierAdvanced,
  handleGuardianSuspected,
} from "../src/guardian";
import { handleVaultDeposit, handleVaultTransfer } from "../src/vault";
import { eventId } from "../src/helpers";
import { positionId } from "../src/market";
import {
  accrueEvent, ALICE, bannedEvent, BOB, collateralActivatingEvent, CONTROLLER, createMarketEvent, e18, flaggedEvent,
  frontierEvent, GSIG, heartbeatEvent, MARKET_ID, mockCalls, setMarketControllerEvent, supplyCapSetEvent,
  supplyCollateralEvent, supplyEvent, suspectedEvent, T0, VAULT, vaultDepositEvent, vaultTransferEvent,
} from "./utils";
import { Address } from "@graphprotocol/graph-ts";

const M = MARKET_ID.toHexString();
beforeAll(() => { disableTimeseries(); }); // matchstick 0.6 cannot store Timestamp values

const E24 = BigInt.fromString("1000000000000000000000000");

function approx(actual: BigDecimal, expected: string, eps: string = "0.000000001"): void {
  let diff = actual.minus(BigDecimal.fromString(expected));
  if (diff.lt(BigDecimal.zero())) diff = diff.neg();
  assert.assertTrue(diff.le(BigDecimal.fromString(eps)), "expected " + expected + " got " + actual.toString());
}

describe("Controller", () => {
  beforeEach(() => {
    mockCalls();
    // controller is initialised (cap set) before the market exists, like on mainnet
    handleControllerSupplyCapSet(supplyCapSetEvent(e18("5000"), T0 - 1000));
    handleCreateMarket(createMarketEvent(T0));
    handleSetMarketController(setMarketControllerEvent(T0));
  });
  afterEach(() => { clearStore(); });

  test("binding mirrors supply cap onto the market", () => {
    assert.fieldEquals("Controller", CONTROLLER.toHexString(), "market", M);
    assert.fieldEquals("Market", M, "controller", CONTROLLER.toHexString());
    assert.fieldEquals("Market", M, "supplyCap", e18("5000").toString());
    handleControllerSupplyCapSet(supplyCapSetEvent(e18("6000"), T0 + 10));
    assert.fieldEquals("Market", M, "supplyCap", e18("6000").toString());
    assert.entityCount("ControllerEvent", 2);
  });

  test("collateral activation buckets -> activeCollateral (live 0x83dd... numbers)", () => {
    handleSupplyCollateral(supplyCollateralEvent(BOB, BigInt.fromString("40999000000000000000"), T0 + 60));
    handleControllerCollateralActivating(collateralActivatingEvent(BOB, BigInt.fromString("10390000000000000000"),
      BigInt.zero(), BigInt.fromString("10390000000000000000"), T0 + 60, 7416, T0 + 60));
    let pid = positionId(MARKET_ID, BOB).toHexString();
    assert.fieldEquals("Position", pid, "activatingCollateral", "10390000000000000000");
    assert.fieldEquals("Position", pid, "activeCollateral", "30609000000000000000");
    assert.fieldEquals("Position", pid, "activatingDelay", "7416");
  });
});

describe("GuardianSignals", () => {
  beforeEach(() => { mockCalls(); handleCreateMarket(createMarketEvent(T0)); });
  afterEach(() => { clearStore(); });

  test("heartbeats are aggregated (no per-heartbeat entities) with daily max gap", () => {
    handleGuardianHeartbeat(heartbeatEvent(T0 + 10));
    handleGuardianHeartbeat(heartbeatEvent(T0 + 70));
    handleGuardianHeartbeat(heartbeatEvent(T0 + 210));
    handleGuardianQuorumFrontierAdvanced(frontierEvent(T0 + 210));
    let reg = GSIG.toHexString();
    assert.fieldEquals("GuardianRegistry", reg, "heartbeatCount", "3");
    assert.fieldEquals("GuardianRegistry", reg, "frontierAdvanceCount", "1");
    assert.fieldEquals("GuardianRegistry", reg, "quorumFrontier", (T0 + 210).toString());
    assert.fieldEquals("Guardian", "0x1011e8a0668da8bbed925cb5a6da5aa128c2bb5e", "heartbeatCount", "3");
    let dayId = GSIG.concatI32((T0 + 10) / 86400).toHexString();
    assert.fieldEquals("GuardianDailyStat", dayId, "heartbeats", "3");
    assert.fieldEquals("GuardianDailyStat", dayId, "maxHeartbeatGap", "140");
    assert.fieldEquals("GuardianDailyStat", dayId, "frontierAdvances", "1");
    assert.entityCount("GuardianSignal", 0);
    assert.entityCount("GuardianDailyStat", 1);
    // next UTC day starts a fresh bucket
    handleGuardianHeartbeat(heartbeatEvent(T0 + 86400));
    assert.entityCount("GuardianDailyStat", 2);
  });

  test("suspect / flag / ban signals are stored and update the position", () => {
    let suspected = suspectedEvent(ALICE, T0 + 10);
    handleGuardianSuspected(suspected);
    handleGuardianFlagged(flaggedEvent(ALICE, 2, T0 + 20));
    handleGuardianBanned(bannedEvent(ALICE, T0 + 30));
    let pid = positionId(MARKET_ID, ALICE).toHexString();
    assert.fieldEquals("Position", pid, "suspectCount", "1");
    assert.fieldEquals("Position", pid, "strikes", "2");
    assert.fieldEquals("Position", pid, "banned", "true");
    assert.entityCount("GuardianSignal", 3);
    assert.entityCount("GuardianRegistry", 1);
    assert.fieldEquals("GuardianSignal", eventId(suspected).toHexString(), "type", "SUSPECTED");
    assert.fieldEquals("GuardianRegistry", GSIG.toHexString(), "signalCount", "3");
  });
});

describe("ERC4626 vault", () => {
  beforeEach(() => { mockCalls(); handleCreateMarket(createMarketEvent(T0)); });
  afterEach(() => { clearStore(); });

  test("share price derives from the vault's core supply position and rises with interest", () => {
    // deposit 20 WETH: core Supply (onBehalf = vault) -> vault mint -> Deposit
    handleSupply(supplyEvent(VAULT, e18("20"), E24.times(BigInt.fromI32(20)), T0 + 60));
    handleVaultTransfer(vaultTransferEvent(Address.zero(), ALICE, e18("20"), T0 + 60));
    handleVaultDeposit(vaultDepositEvent(ALICE, e18("20"), e18("20"), T0 + 60));
    let v = Vault.load(VAULT)!;
    assert.stringEquals("lendWETHwstETH", v.symbol);
    assert.bigIntEquals(e18("20"), v.totalSupply);
    assert.i32Equals(1, v.holderCount);
    approx(v.sharePrice, "1");
    // 1 WETH interest accrues to suppliers (vault is the only supplier)
    handleAccrueInterest(accrueEvent(BigInt.fromI32(1000), e18("1"), BigInt.zero(), T0 + 3600));
    handleSupply(supplyEvent(VAULT, BigInt.fromI32(1000), BigInt.fromI32(952380952), T0 + 3600));
    handleVaultDeposit(vaultDepositEvent(BOB, BigInt.fromI32(1000), BigInt.fromI32(952), T0 + 3600));
    v = Vault.load(VAULT)!;
    approx(v.sharePrice, "1.05", "0.0000001");
    assert.entityCount("VaultDailySnapshot", 1);
  });
});
