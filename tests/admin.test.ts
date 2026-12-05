import { Address, BigInt, Bytes } from "@graphprotocol/graph-ts";
import { afterEach, assert, beforeAll, beforeEach, clearStore, describe, test } from "matchstick-as/assembly/index";
import { disableTimeseries, positionId } from "../src/market";
import * as LL from "../generated/LidoLend/LidoLend";
import * as CT from "../generated/LidoLendMarketController/LidoLendMarketController";
import * as GS from "../generated/GuardianSignals/GuardianSignals";
import * as VA from "../generated/LidoLendERC4626/LidoLendERC4626";
import * as CB from "../generated/CircuitBreaker/CircuitBreaker";
import { MarketIrmSet } from "../generated/IrmRouter/IrmRouter";
import { IrmConfigApplied } from "../generated/AdaptiveCurveIrm/AdaptiveCurveIrm";
import {
  handleCreateMarket, handleEnableIrm, handleEnableLltv, handleEnableSettlement, handleFlashLoan, handleSetAuthorization,
  handleSetMarketController, handleSetOwner, handleSupply, handleSupplyCollateral,
} from "../src/core";
import { handleIrmConfigApplied, handleMarketIrmSet } from "../src/irm";
import {
  handleControllerCollateralActivated, handleControllerCollateralActivationConfigSet, handleControllerCollateralDrained,
  handleControllerCollateralDusted, handleControllerFrozenSet, handleControllerGuardianSignalsSet,
  handleControllerInstantActivationSet, handleControllerPaused, handleControllerResumed, handleControllerRoleGranted,
  handleControllerRoleRevoked, handleControllerSettlementConfigSet, handleControllerSettlementLtvSet,
  handleControllerSupplyCapSet,
} from "../src/controller";
import {
  handleGuardianDelegateSet, handleGuardianFlagPruned, handleGuardianGuardianAdded, handleGuardianGuardianRemoved,
  handleGuardianQuorumSet, handleGuardianSuspectCleared, handleGuardianSuspected, handleGuardianSuspectPruned,
  handleGuardianSuspectWindowSet, handleGuardianUnbanned, handleGuardianUnflagged, handleGuardianBanned,
  handleGuardianRoleGranted, handleGuardianRoleRevoked,
} from "../src/guardian";
import { eventId } from "../src/helpers";
import { handleVaultFallbackExit, handleVaultSettled, handleVaultTransfer, handleVaultWithdraw } from "../src/vault";
import { handleHeartbeatUpdated, handlePauserSet, handlePauseTriggered } from "../src/circuitBreaker";
import {
  A, ALICE, BOB, BOOL, CONTROLLER, CORE, createMarketEvent, e18, F, GSIG, GUARDIAN, IRM_MODEL, IRM_ROUTER, MARKET_ID,
  mk, mockCalls, P, setMarketControllerEvent, supplyCapSetEvent, supplyCollateralEvent, supplyEvent, T0, TUP, U, UI,
  VAULT, vaultTransferEvent, bannedEvent,
} from "./utils";

const M = MARKET_ID.toHexString();
const CB_ADDR = Address.fromString("0xd0a81a130a303237d338a0b5835edcb011ab3afd");
const PAUSER = Address.fromString("0x604b13ed638663aa0c1eef0c3482e51f228ba2e1");
const ROLE = Bytes.fromHexString("0x65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a");

beforeAll(() => { disableTimeseries(); });

describe("Core governance events", () => {
  beforeEach(() => { mockCalls(); handleCreateMarket(createMarketEvent(T0)); });
  afterEach(() => { clearStore(); });

  test("SetOwner / EnableIrm / EnableLltv / EnableSettlement / SetAuthorization / FlashLoan", () => {
    handleSetOwner(changetype<LL.SetOwner>(mk(CORE, T0, [P("newOwner", A(ALICE))])));
    handleEnableIrm(changetype<LL.EnableIrm>(mk(CORE, T0, [P("irm", A(IRM_ROUTER))])));
    handleEnableLltv(changetype<LL.EnableLltv>(mk(CORE, T0, [P("lltv", U(BigInt.fromString("980000000000000000")))])));
    handleEnableSettlement(changetype<LL.EnableSettlement>(mk(CORE, T0, [P("id", F(MARKET_ID))])));
    handleSetAuthorization(changetype<LL.SetAuthorization>(mk(CORE, T0, [P("caller", A(ALICE)), P("authorizer", A(ALICE)), P("authorized", A(BOB)), P("newIsAuthorized", BOOL(true))])));
    handleFlashLoan(changetype<LL.FlashLoan>(mk(CORE, T0, [P("caller", A(BOB)), P("token", A(Address.fromString("0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"))), P("assets", U(e18("5")))])));
    let pr = CORE.toHexString();
    assert.fieldEquals("Protocol", pr, "owner", ALICE.toHexString());
    assert.fieldEquals("Protocol", pr, "enabledIrms", "[" + IRM_ROUTER.toHexString() + "]");
    assert.fieldEquals("Protocol", pr, "enabledLltvs", "[980000000000000000]");
    assert.fieldEquals("Protocol", pr, "flashLoanCount", "1");
    assert.fieldEquals("Market", M, "settlementEnabled", "true");
    assert.entityCount("AuthorizationChange", 1);
    assert.entityCount("FlashLoan", 1);
    assert.entityCount("AdminEvent", 4);
  });

  test("IrmRouter MarketIrmSet + IrmConfigApplied (emitted before CreateMarket) land on MarketIrm", () => {
    let cfg = Address.fromString("0x6076f89f5cd68c526c73ea1f730d9ce8f05301a6");
    handleMarketIrmSet(changetype<MarketIrmSet>(mk(IRM_ROUTER, T0, [P("id", F(MARKET_ID)), P("irm", A(IRM_MODEL))])));
    handleIrmConfigApplied(changetype<IrmConfigApplied>(mk(IRM_MODEL, T0, [P("marketId", F(MARKET_ID)), P("config", A(cfg))])));
    assert.fieldEquals("MarketIrm", M, "model", IRM_MODEL.toHexString());
    assert.fieldEquals("MarketIrm", M, "config", cfg.toHexString());
    assert.fieldEquals("MarketIrm", M, "router", IRM_ROUTER.toHexString());
    assert.fieldEquals("Market", M, "irmInfo", M);
  });
});

describe("Controller configuration & activation lifecycle", () => {
  beforeEach(() => {
    mockCalls();
    handleControllerSupplyCapSet(supplyCapSetEvent(e18("5000"), T0 - 10));
    handleCreateMarket(createMarketEvent(T0));
    handleSetMarketController(setMarketControllerEvent(T0));
  });
  afterEach(() => { clearStore(); });

  test("configs, freeze, pause/resume, instant activation, guardian binding, roles", () => {
    handleControllerCollateralActivationConfigSet(changetype<CT.CollateralActivationConfigSet>(mk(CONTROLLER, T0, [P("config",
      TUP([UI(7200), UI(28800), U(e18("1000")), U(e18("1")), UI(0), U(e18("10")), UI(172800), UI(43200), UI(43200)]))])));
    handleControllerSettlementConfigSet(changetype<CT.SettlementConfigSet>(mk(CONTROLLER, T0, [P("config",
      TUP([UI(100), U(e18("10")), U(e18("10")), UI(100)]))])));
    handleControllerFrozenSet(changetype<CT.FrozenSet>(mk(CONTROLLER, T0, [P("frozen", BOOL(true)), P("account", A(ALICE))])));
    handleControllerPaused(changetype<CT.Paused>(mk(CONTROLLER, T0 + 1, [P("duration", UI(3600))])));
    let c = CONTROLLER.toHexString();
    assert.fieldEquals("Controller", c, "paused", "true");
    handleControllerResumed(changetype<CT.Resumed>(mk(CONTROLLER, T0 + 2, [])));
    handleControllerInstantActivationSet(changetype<CT.InstantActivationSet>(mk(CONTROLLER, T0, [P("caller", A(VAULT)), P("enabled", BOOL(true))])));
    handleControllerGuardianSignalsSet(changetype<CT.GuardianSignalsSet>(mk(CONTROLLER, T0, [P("guardianSignals", A(GSIG))])));
    handleControllerRoleGranted(changetype<CT.RoleGranted>(mk(CONTROLLER, T0, [P("role", F(ROLE)), P("account", A(ALICE)), P("sender", A(BOB))])));
    handleControllerRoleRevoked(changetype<CT.RoleRevoked>(mk(CONTROLLER, T0, [P("role", F(ROLE)), P("account", A(ALICE)), P("sender", A(BOB))])));
    assert.fieldEquals("Controller", c, "minActivationDelay", "7200");
    assert.fieldEquals("Controller", c, "maxActivationDelay", "28800");
    assert.fieldEquals("Controller", c, "minActivationAmount", e18("10").toString());
    assert.fieldEquals("Controller", c, "delayPerSuspect", "43200");
    assert.fieldEquals("Controller", c, "sliceFloorBps", "100");
    assert.fieldEquals("Controller", c, "ltvStepBps", "100");
    assert.fieldEquals("Controller", c, "frozen", "true");
    assert.fieldEquals("Controller", c, "paused", "false");
    assert.fieldEquals("Controller", c, "lastPauseDuration", "3600");
    assert.fieldEquals("Controller", c, "guardianSignals", GSIG.toHexString());
    assert.fieldEquals("InstantActivator", CONTROLLER.concat(VAULT).toHexString(), "enabled", "true");
    assert.entityCount("RoleChange", 2);
    assert.entityCount("ControllerEvent", 8); // 1 cap + 7 here (roles are RoleChange)
  });

  test("ACTIVATED / DUSTED / DRAINED and personal settlement LTV update the position", () => {
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("12"), T0 + 5));
    
    handleControllerCollateralDusted(changetype<CT.CollateralDusted>(mk(CONTROLLER, T0 + 5, [P("borrower", A(BOB)), P("amount", U(e18("2"))), P("position", TUP([U(e18("2")), U(e18("10")), UI(T0), UI(7200)]))])));
    let pid = positionId(MARKET_ID, BOB).toHexString();
    assert.fieldEquals("Position", pid, "activeCollateral", "0");
    handleControllerCollateralActivated(changetype<CT.CollateralActivated>(mk(CONTROLLER, T0 + 7300, [P("borrower", A(BOB)), P("amount", U(e18("10"))), P("position", TUP([U(e18("2")), U(BigInt.zero()), UI(T0), UI(7200)]))])));
    assert.fieldEquals("Position", pid, "activeCollateral", e18("10").toString());
    handleControllerCollateralDrained(changetype<CT.CollateralDrained>(mk(CONTROLLER, T0 + 7400, [P("borrower", A(BOB)), P("amount", U(e18("2"))), P("position", TUP([U(BigInt.zero()), U(BigInt.zero()), UI(T0), UI(7200)]))])));
    assert.fieldEquals("Position", pid, "dustCollateral", "0");
    assert.fieldEquals("Position", pid, "activeCollateral", e18("12").toString());
    handleControllerSettlementLtvSet(changetype<CT.SettlementLtvSet>(mk(CONTROLLER, T0 + 7400, [P("borrower", A(BOB)), P("ltv", U(BigInt.fromString("900000000000000000")))])));
    assert.fieldEquals("Position", pid, "settlementLtv", "900000000000000000");
    assert.entityCount("CollateralActivationEvent", 3);
  });
});

describe("GuardianSignals committee & signal lifecycle", () => {
  beforeEach(() => { mockCalls(); handleCreateMarket(createMarketEvent(T0)); });
  afterEach(() => { clearStore(); });

  test("committee config", () => {
    handleGuardianGuardianAdded(changetype<GS.GuardianAdded>(mk(GSIG, T0, [P("guardian", A(GUARDIAN))])));
    handleGuardianDelegateSet(changetype<GS.DelegateSet>(mk(GSIG, T0, [P("guardian", A(GUARDIAN)), P("oldDelegate", A(Address.zero())), P("newDelegate", A(BOB))])));
    handleGuardianQuorumSet(changetype<GS.QuorumSet>(mk(GSIG, T0, [P("quorum", UI(1))])));
    handleGuardianSuspectWindowSet(changetype<GS.SuspectWindowSet>(mk(GSIG, T0, [P("suspectWindow", UI(86400))])));
    handleGuardianRoleGranted(changetype<GS.RoleGranted>(mk(GSIG, T0, [P("role", F(ROLE)), P("account", A(ALICE)), P("sender", A(BOB))])));
    handleGuardianRoleRevoked(changetype<GS.RoleRevoked>(mk(GSIG, T0, [P("role", F(ROLE)), P("account", A(ALICE)), P("sender", A(BOB))])));
    let g = GUARDIAN.toHexString();
    assert.fieldEquals("Guardian", g, "active", "true");
    assert.fieldEquals("Guardian", g, "delegate", BOB.toHexString());
    assert.fieldEquals("GuardianRegistry", GSIG.toHexString(), "quorum", "1");
    assert.fieldEquals("GuardianRegistry", GSIG.toHexString(), "suspectWindow", "86400");
    handleGuardianGuardianRemoved(changetype<GS.GuardianRemoved>(mk(GSIG, T0 + 1, [P("guardian", A(GUARDIAN))])));
    assert.fieldEquals("Guardian", g, "active", "false");
    assert.entityCount("RoleChange", 2);
  });

  test("suspect cleared/pruned, unflag, flag prune and unban reverse state", () => {
    let base = [P("marketId", F(MARKET_ID)), P("account", A(ALICE)), P("guardian", A(GUARDIAN))];
    handleGuardianSuspected(changetype<GS.Suspected>(mk(GSIG, T0, base.concat([P("actor", A(GUARDIAN)), P("timestamp", UI(T0))]))));
    handleGuardianSuspected(changetype<GS.Suspected>(mk(GSIG, T0, base.concat([P("actor", A(GUARDIAN)), P("timestamp", UI(T0))]))));
    handleGuardianSuspectCleared(changetype<GS.SuspectCleared>(mk(GSIG, T0 + 1, base.concat([P("actor", A(GUARDIAN))]))));
    handleGuardianSuspectPruned(changetype<GS.SuspectPruned>(mk(GSIG, T0 + 2, base)));
    let pid = positionId(MARKET_ID, ALICE).toHexString();
    assert.fieldEquals("Position", pid, "suspectCount", "0");
    handleGuardianUnflagged(changetype<GS.Unflagged>(mk(GSIG, T0 + 3, base.concat([P("actor", A(GUARDIAN)), P("strikes", UI(1))]))));
    assert.fieldEquals("Position", pid, "strikes", "1");
    handleGuardianFlagPruned(changetype<GS.FlagPruned>(mk(GSIG, T0 + 4, base.concat([P("strikes", UI(0))]))));
    assert.fieldEquals("Position", pid, "strikes", "0");
    handleGuardianBanned(bannedEvent(ALICE, T0 + 5));
    handleGuardianUnbanned(changetype<GS.Unbanned>(mk(GSIG, T0 + 6, [P("marketId", F(MARKET_ID)), P("account", A(ALICE)), P("by", A(BOB))])));
    assert.fieldEquals("Position", pid, "banned", "false");
    assert.entityCount("GuardianSignal", 8);
  });
});

describe("Vault exits", () => {
  beforeEach(() => {
    mockCalls();
    handleCreateMarket(createMarketEvent(T0));
    handleSupply(supplyEvent(VAULT, e18("10"), e18("10").times(BigInt.fromI32(1000000)), T0 + 1));
    handleVaultTransfer(vaultTransferEvent(Address.zero(), ALICE, e18("10"), T0 + 1));
  });
  afterEach(() => { clearStore(); });

  test("withdraw, settled and fallbackExit", () => {
    handleVaultTransfer(vaultTransferEvent(ALICE, Address.zero(), e18("1"), T0 + 2));
    handleVaultWithdraw(changetype<VA.Withdraw>(mk(VAULT, T0 + 2, [P("sender", A(ALICE)), P("receiver", A(ALICE)), P("owner", A(ALICE)), P("assets", U(e18("1"))), P("shares", U(e18("1")))])));
    let settled = changetype<VA.Settled>(mk(VAULT, T0 + 3, [P("caller", A(ALICE)), P("owner", A(ALICE)), P("receiver", A(ALICE)), P("sharesBurned", U(e18("2"))), P("collateralSeized", U(e18("1"))), P("debtCanceled", U(e18("2")))]));
    handleVaultSettled(settled);
    let fallback = changetype<VA.FallbackExit>(mk(VAULT, T0 + 4, [P("caller", A(ALICE)), P("owner", A(ALICE)), P("receiver", A(ALICE)), P("sharesBurned", U(e18("3"))), P("sharesSettled", U(e18("2"))), P("assetsWithdrawn", U(e18("1"))), P("collateralSeized", U(e18("1"))), P("debtCanceled", U(e18("2")))]));
    handleVaultFallbackExit(fallback);
    let v = VAULT.toHexString();
    assert.fieldEquals("Vault", v, "totalSupply", e18("9").toString());
    assert.fieldEquals("Vault", v, "withdrawCount", "1");
    assert.fieldEquals("Vault", v, "settleCount", "1");
    assert.fieldEquals("Vault", v, "fallbackExitCount", "1");
    assert.fieldEquals("Vault", v, "cumulativeSettledShares", e18("4").toString());
    assert.fieldEquals("Vault", v, "cumulativeCollateralPaidOut", e18("2").toString());
    assert.fieldEquals("VaultHolder", VAULT.concat(ALICE).toHexString(), "balance", e18("9").toString());
    assert.entityCount("VaultSettlement", 2);
    // Both exit kinds live on VaultSettlement. settleCount counts settle() only.
    assert.fieldEquals("VaultSettlement", eventId(settled).toHexString(), "kind", "SETTLED");
    assert.fieldEquals("VaultSettlement", eventId(settled).toHexString(), "isFallbackExit", "false");
    assert.fieldEquals("VaultSettlement", eventId(fallback).toHexString(), "kind", "FALLBACK_EXIT");
    assert.fieldEquals("VaultSettlement", eventId(fallback).toHexString(), "isFallbackExit", "true");
  });
});

describe("CircuitBreaker", () => {
  afterEach(() => { clearStore(); });
  test("pauser set, heartbeat, pause trigger", () => {
    handlePauserSet(changetype<CB.PauserSet>(mk(CB_ADDR, T0, [P("pausable", A(CONTROLLER)), P("previousPauser", A(Address.zero())), P("newPauser", A(PAUSER))])));
    handleHeartbeatUpdated(changetype<CB.HeartbeatUpdated>(mk(CB_ADDR, T0, [P("pauser", A(PAUSER)), P("newHeartbeatExpiry", UI(1827566951))])));
    handlePauseTriggered(changetype<CB.PauseTriggered>(mk(CB_ADDR, T0 + 1, [P("pausable", A(CONTROLLER)), P("pauser", A(PAUSER)), P("pauseDuration", UI(86400))])));
    let p = PAUSER.toHexString();
    assert.fieldEquals("Pauser", p, "pausable", CONTROLLER.toHexString());
    assert.fieldEquals("Pauser", p, "heartbeatExpiry", "1827566951");
    assert.fieldEquals("Pauser", p, "pauseCount", "1");
    assert.entityCount("PauseTrigger", 1);
  });
});
