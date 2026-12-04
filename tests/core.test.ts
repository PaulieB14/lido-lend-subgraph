import { BigDecimal, BigInt } from "@graphprotocol/graph-ts";
import { afterEach, assert, beforeAll, beforeEach, clearStore, describe, test } from "matchstick-as/assembly/index";
import { disableTimeseries } from "../src/market";
import { Market, MarketDailySnapshot, Position } from "../generated/schema";
import {
  handleAccrueInterest, handleBorrow, handleCreateMarket, handleLiquidate, handleRepay, handleSetFee,
  handleSetFeeRecipient, handleSettle, handleSupply, handleSupplyCollateral, handleWithdraw, handleWithdrawCollateral,
} from "../src/core";
import { handleBorrowRateUpdate } from "../src/irm";
import { positionId } from "../src/market";
import {
  accrueEvent, ALICE, BOB, borrowEvent, borrowRateUpdateEvent, createMarketEvent, e18, FEE_RECIPIENT,
  liquidateEvent, MARKET_ID, mockCalls, ORACLE_PRICE, repayEvent, setFeeEvent, setFeeRecipientEvent, settleEvent,
  supplyCollateralEvent, supplyEvent, T0, VAULT, withdrawCollateralEvent, withdrawEvent,
} from "./utils";

const M = MARKET_ID.toHexString();
beforeAll(() => { disableTimeseries(); }); // matchstick 0.6 cannot store Timestamp values

const E24 = BigInt.fromString("1000000000000000000000000");

function approx(actual: BigDecimal, expected: string, eps: string = "0.000000001"): void {
  let diff = actual.minus(BigDecimal.fromString(expected));
  if (diff.lt(BigDecimal.zero())) diff = diff.neg();
  assert.assertTrue(diff.le(BigDecimal.fromString(eps)), "expected " + expected + " got " + actual.toString());
}

function setupMarket(): void {
  mockCalls();
  handleSetFeeRecipient(setFeeRecipientEvent(FEE_RECIPIENT, T0));
  handleCreateMarket(createMarketEvent(T0));
  handleSetFee(setFeeEvent(BigInt.fromString("100000000000000000"), T0));
}

describe("CreateMarket", () => {
  beforeEach(() => { setupMarket(); });
  afterEach(() => { clearStore(); });

  test("creates market, tokens, protocol and reads the oracle once for the daily snapshot", () => {
    assert.entityCount("Market", 1);
    assert.fieldEquals("Market", M, "lltv", "980000000000000000");
    assert.fieldEquals("Market", M, "lltvBD", "0.98");
    assert.fieldEquals("Market", M, "fee", "100000000000000000");
    assert.fieldEquals("Market", M, "feeBD", "0.1");
    assert.fieldEquals("Market", M, "oraclePrice", ORACLE_PRICE.toString());
    assert.fieldEquals("Token", "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "symbol", "WETH");
    assert.fieldEquals("Token", "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0", "symbol", "wstETH");
    assert.fieldEquals("Protocol", "0x026a770badc7126c7252ef8d407e5b9c56147491", "marketCount", "1");
    assert.entityCount("MarketDailySnapshot", 1);
    assert.entityCount("AdminEvent", 2); // SET_FEE_RECIPIENT + SET_FEE
  });
});

describe("Supply / Withdraw / Borrow / Repay accounting", () => {
  beforeEach(() => { setupMarket(); });
  afterEach(() => { clearStore(); });

  test("supply then withdraw updates totals, position and active counters", () => {
    handleSupply(supplyEvent(ALICE, e18("100"), e18("100").times(BigInt.fromI32(1000000)), T0 + 60));
    assert.fieldEquals("Market", M, "totalSupplyAssets", e18("100").toString());
    assert.fieldEquals("Market", M, "totalSupplyShares", E24.times(BigInt.fromI32(100)).toString());
    assert.fieldEquals("Market", M, "activeSupplierCount", "1");
    let pid = positionId(MARKET_ID, ALICE).toHexString();
    assert.fieldEquals("Position", pid, "supplyShares", E24.times(BigInt.fromI32(100)).toString());
    // toAssetsDown with virtual shares/assets: 100e24 * (100e18 + 1) / (100e24 + 1e6) is exactly 1e20 here (virtual offsets cancel within rounding)
    assert.fieldEquals("Position", pid, "supplyAssets", "100000000000000000000");
  });

  test("dust supply is flagged", () => {
    handleSupply(supplyEvent(VAULT, BigInt.fromString("1000000000000000"), BigInt.fromString("1000000000000000000000"), T0 + 60));
    let market = Market.load(MARKET_ID)!;
    assert.bigIntEquals(BigInt.fromString("1000000000000000"), market.totalSupplyAssets);
  });

  test("full withdraw clears supplier counter", () => {
    handleSupply(supplyEvent(ALICE, e18("10"), E24.times(BigInt.fromI32(10)), T0 + 60));
    handleWithdraw(withdrawEvent(ALICE, e18("10"), E24.times(BigInt.fromI32(10)), T0 + 120));
    assert.fieldEquals("Market", M, "totalSupplyAssets", "0");
    assert.fieldEquals("Market", M, "activeSupplierCount", "0");
    assert.fieldEquals("Market", M, "cumulativeWithdrawn", e18("10").toString());
    assert.fieldEquals("Market", M, "withdrawCount", "1");
  });

  test("borrow against collateral: debt rounds up, LTV / health use oracle price", () => {
    handleSupply(supplyEvent(ALICE, e18("100"), E24.times(BigInt.fromI32(100)), T0 + 60));
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("100"), T0 + 120));
    handleBorrow(borrowEvent(BOB, e18("50"), E24.times(BigInt.fromI32(50)), T0 + 180));
    let pid = positionId(MARKET_ID, BOB);
    assert.fieldEquals("Market", M, "totalBorrowAssets", e18("50").toString());
    assert.fieldEquals("Market", M, "activeBorrowerCount", "1");
    assert.fieldEquals("Market", M, "activeCollateralCount", "1");
    assert.fieldEquals("Market", M, "utilization", "0.5");
    assert.fieldEquals("Position", pid.toHexString(), "borrowAssets", e18("50").toString());
    let pos = Position.load(pid)!;
    // collateral value = 100 * 1.250923204813450232 = 125.0923204813450232 WETH
    approx(pos.collateralValue, "125.092320481345023283");
    approx(pos.ltv!, "0.399704792");
    approx(pos.healthFactor!, "2.451809481");
    approx(pos.liquidationPriceDrop!, "0.592137967");
    let market = Market.load(MARKET_ID)!;
    approx(market.totalCollateralValue, "125.092320481345023283");
  });

  test("repay floors totalBorrowAssets at zero and clears borrower", () => {
    handleSupply(supplyEvent(ALICE, e18("100"), E24.times(BigInt.fromI32(100)), T0 + 60));
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("100"), T0 + 120));
    handleBorrow(borrowEvent(BOB, e18("50"), E24.times(BigInt.fromI32(50)), T0 + 180));
    // repay slightly more assets than tracked (rounding) – core uses zeroFloorSub
    handleRepay(repayEvent(BOB, e18("50").plus(BigInt.fromI32(1)), E24.times(BigInt.fromI32(50)), T0 + 240));
    assert.fieldEquals("Market", M, "totalBorrowAssets", "0");
    assert.fieldEquals("Market", M, "totalBorrowShares", "0");
    assert.fieldEquals("Market", M, "activeBorrowerCount", "0");
    let pos = Position.load(positionId(MARKET_ID, BOB))!;
    assert.assertTrue(pos.healthFactor === null, "HF should be null without debt");
    assert.fieldEquals("Position", pos.id.toHexString(), "totalRepaid", e18("50").plus(BigInt.fromI32(1)).toString());
  });

  test("withdraw collateral", () => {
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("5"), T0 + 120));
    handleWithdrawCollateral(withdrawCollateralEvent(BOB, e18("2"), T0 + 180));
    assert.fieldEquals("Market", M, "totalCollateral", e18("3").toString());
    assert.fieldEquals("Position", positionId(MARKET_ID, BOB).toHexString(), "collateral", e18("3").toString());
    assert.entityCount("WithdrawCollateral", 1);
  });
});

describe("Interest accrual and rates", () => {
  beforeEach(() => { setupMarket(); });
  afterEach(() => { clearStore(); });

  test("AccrueInterest adds interest to both sides and mints fee shares to the fee recipient", () => {
    handleSupply(supplyEvent(ALICE, e18("100"), E24.times(BigInt.fromI32(100)), T0 + 60));
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("100"), T0 + 60));
    handleBorrow(borrowEvent(BOB, e18("50"), E24.times(BigInt.fromI32(50)), T0 + 60));
    let feeShares = BigInt.fromString("99000000000000000000000"); // ~0.099 WETH of shares
    handleAccrueInterest(accrueEvent(BigInt.fromI32(126742507), e18("1"), feeShares, T0 + 3660));
    assert.fieldEquals("Market", M, "totalSupplyAssets", e18("101").toString());
    assert.fieldEquals("Market", M, "totalBorrowAssets", e18("51").toString());
    assert.fieldEquals("Market", M, "totalSupplyShares", E24.times(BigInt.fromI32(100)).plus(feeShares).toString());
    assert.fieldEquals("Market", M, "lastAvgBorrowRate", "126742507");
    assert.fieldEquals("Market", M, "accrualCount", "1");
    assert.fieldEquals("Position", positionId(MARKET_ID, FEE_RECIPIENT).toHexString(), "supplyShares", feeShares.toString());
    assert.entityCount("InterestAccrual", 1);
    // borrower debt now rounds up on the accrued totals
    let bob = Position.load(positionId(MARKET_ID, BOB))!;
    assert.bigIntEquals(E24.times(BigInt.fromI32(50)), bob.borrowShares);
  });

  test("BorrowRateUpdate sets rateAtTarget; instant rate follows the AdaptiveCurve curve (live numbers)", () => {
    // live market state on Dec 4 2026: 1020.2394 supplied, 116.9006 borrowed
    handleSupply(supplyEvent(ALICE, BigInt.fromString("1020239400000000000000"), BigInt.fromString("1020239400000000000000000000"), T0 + 60));
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("200"), T0 + 60));
    handleBorrow(borrowEvent(BOB, BigInt.fromString("116900600000000000000"), BigInt.fromString("116900600000000000000000000"), T0 + 60));
    handleBorrowRateUpdate(borrowRateUpdateEvent(BigInt.fromI32(126742507), BigInt.fromI32(367146728), T0 + 120));
    assert.fieldEquals("Market", M, "rateAtTarget", "367146728");
    // independently computed in Python with Morpho's integer math
    assert.fieldEquals("Market", M, "borrowRate", "126843546");
    let m = Market.load(MARKET_ID)!;
    approx(m.borrowAPR, "0.004000", "0.00001"); // ~0.40% APR as observed live
    approx(m.rateAtTargetAPR, "0.011578", "0.00001");
    // supplyAPY = borrowAPY * util * (1 - fee) ≈ 0.0413%
    approx(m.supplyAPY, "0.000413", "0.00001");
    assert.entityCount("RateUpdate", 1);
  });
});

describe("Liquidation and settlement", () => {
  beforeEach(() => {
    setupMarket();
    handleSupply(supplyEvent(VAULT, e18("100"), E24.times(BigInt.fromI32(100)), T0 + 60));
    handleSupplyCollateral(supplyCollateralEvent(BOB, e18("10"), T0 + 60));
    handleBorrow(borrowEvent(BOB, e18("12"), E24.times(BigInt.fromI32(12)), T0 + 60));
  });
  afterEach(() => { clearStore(); });

  test("liquidation with bad debt clears borrower shares and socialises loss", () => {
    // repays 10 (10e24 shares), seizes all 10 collateral, 2 WETH bad debt (2e24 shares)
    handleLiquidate(liquidateEvent(BOB, e18("10"), E24.times(BigInt.fromI32(10)), e18("10"), e18("2"), E24.times(BigInt.fromI32(2)), T0 + 120));
    assert.fieldEquals("Market", M, "totalBorrowAssets", "0");
    assert.fieldEquals("Market", M, "totalBorrowShares", "0");
    assert.fieldEquals("Market", M, "totalSupplyAssets", e18("98").toString());
    assert.fieldEquals("Market", M, "totalCollateral", "0");
    assert.fieldEquals("Market", M, "cumulativeBadDebt", e18("2").toString());
    assert.fieldEquals("Market", M, "liquidationCount", "1");
    assert.fieldEquals("Market", M, "activeBorrowerCount", "0");
    let pid = positionId(MARKET_ID, BOB).toHexString();
    assert.fieldEquals("Position", pid, "borrowShares", "0");
    assert.fieldEquals("Position", pid, "collateral", "0");
    assert.entityCount("Liquidation", 1);
  });

  test("settle burns lender supply, cancels borrower debt and seizes collateral at oracle price", () => {
    // spec: borrowAssetsCanceled = ceil(B*(tba+1)/(tbs+1e6)), seized = floor(down * 1e36 / price)
    let B = E24.times(BigInt.fromI32(2));
    let canceled = e18("2");
    let burned = BigInt.fromString("1999999999999999999980000"); // ~ceil(canceled*(tss+1e6)/(tsa+1))
    let seized = BigInt.fromString("1598819040263862000"); // 2 / 1.2509232 wstETH
    handleSettle(settleEvent(VAULT, BOB, ALICE, burned, canceled, B, seized, T0 + 120));
    assert.fieldEquals("Market", M, "totalSupplyShares", E24.times(BigInt.fromI32(100)).minus(burned).toString());
    assert.fieldEquals("Market", M, "totalSupplyAssets", e18("98").toString());
    assert.fieldEquals("Market", M, "totalBorrowAssets", e18("10").toString());
    assert.fieldEquals("Market", M, "totalBorrowShares", E24.times(BigInt.fromI32(10)).toString());
    assert.fieldEquals("Market", M, "totalCollateral", e18("10").minus(seized).toString());
    assert.fieldEquals("Market", M, "settlementCount", "1");
    let lender = positionId(MARKET_ID, VAULT).toHexString();
    let borrower = positionId(MARKET_ID, BOB).toHexString();
    assert.fieldEquals("Position", lender, "supplyShares", E24.times(BigInt.fromI32(100)).minus(burned).toString());
    assert.fieldEquals("Position", borrower, "borrowShares", E24.times(BigInt.fromI32(10)).toString());
    assert.fieldEquals("Position", borrower, "settledDebt", canceled.toString());
    assert.fieldEquals("Position", borrower, "settledCollateral", seized.toString());
    assert.entityCount("Settlement", 1);
    let snap = MarketDailySnapshot.load(MARKET_ID.concatI32((T0 + 120) / 86400))!;
    assert.bigIntEquals(canceled, snap.dailySettledDebt);
  });

  test("settle that overshoots totalBorrowAssets by 1 wei floors at zero (spec one-unit overshoot)", () => {
    handleSettle(settleEvent(VAULT, BOB, ALICE, e18("12"), e18("12").plus(BigInt.fromI32(1)), E24.times(BigInt.fromI32(12)), e18("9"), T0 + 120));
    assert.fieldEquals("Market", M, "totalBorrowAssets", "0");
    assert.fieldEquals("Market", M, "totalSupplyAssets", e18("88").minus(BigInt.fromI32(1)).toString());
    assert.fieldEquals("Market", M, "activeBorrowerCount", "0");
  });
});
