import { Address, BigDecimal, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import { Account, Market, MarketDailySnapshot, MarketDataPoint, Position, Protocol } from "../generated/schema";
import { Oracle } from "../generated/LidoLend/Oracle";
import { CORE_ADDRESS, ONE_BD, ORACLE_PRICE_SCALE, WAD, ZERO, ZERO_BD } from "./constants";
import {
  adaptiveCurveRate, dayIndex, ratePerSecondToAPR, ratePerSecondToAPY, safeDiv, toAssetsDown, toAssetsUp, toDecimal,
  wadToDecimal,
} from "./helpers";

// Timeseries datapoints are always written in production. Matchstick 0.6 cannot store the
// `Timestamp` value kind, so unit tests switch the write off via disableTimeseries().
let timeseriesEnabled = true;
export function disableTimeseries(): void {
  timeseriesEnabled = false;
}

export function getOrCreateProtocol(): Protocol {
  let protocol = Protocol.load(CORE_ADDRESS);
  if (protocol == null) {
    protocol = new Protocol(CORE_ADDRESS);
    protocol.enabledIrms = [];
    protocol.enabledLltvs = [];
    protocol.marketCount = 0;
    protocol.settlementCount = 0;
    protocol.liquidationCount = 0;
    protocol.flashLoanCount = 0;
  }
  return protocol;
}

/** Per-event flows used for daily snapshots and the MarketStats timeseries */
export class Flows {
  supplied: BigInt = ZERO;
  withdrawn: BigInt = ZERO;
  borrowed: BigInt = ZERO;
  repaid: BigInt = ZERO;
  collateralDeposited: BigInt = ZERO;
  /** Voluntary WithdrawCollateral only. Settlement and liquidation use the seized fields. */
  collateralWithdrawn: BigInt = ZERO;
  interest: BigInt = ZERO;
  settledDebt: BigInt = ZERO;
  settledCollateral: BigInt = ZERO;
  liquidatedRepaid: BigInt = ZERO;
  liquidatedCollateral: BigInt = ZERO;
}

function refreshOraclePrice(market: Market, timestamp: BigInt): void {
  // Recurring eth_call, once per market-changing event (not per block). Still stale between events.
  let result = Oracle.bind(Address.fromBytes(market.oracle)).try_price();
  if (!result.reverted) {
    market.oraclePrice = result.value;
    market.oraclePriceBD = result.value.toBigDecimal().div(ORACLE_PRICE_SCALE.toBigDecimal())
      .times(safeDiv(BigInt.fromI32(10).pow(<u8>market.collateralDecimals).toBigDecimal(), BigInt.fromI32(10).pow(<u8>market.loanDecimals).toBigDecimal()));
    market.oraclePriceUpdatedAt = timestamp;
  }
}

export function collateralValueOf(market: Market, collateral: BigInt): BigDecimal {
  if (market.oraclePrice === null) return ZERO_BD;
  let raw = collateral.times(market.oraclePrice!).div(ORACLE_PRICE_SCALE);
  return toDecimal(raw, market.loanDecimals);
}

/** Recompute derived market fields after totals changed. */
export function updateMarketDerived(market: Market): void {
  market.totalSupply = toDecimal(market.totalSupplyAssets, market.loanDecimals);
  market.totalBorrow = toDecimal(market.totalBorrowAssets, market.loanDecimals);
  market.totalCollateralBD = toDecimal(market.totalCollateral, market.collateralDecimals);
  market.availableLiquidity = market.totalSupply.minus(market.totalBorrow);
  let utilWad = market.totalSupplyAssets.isZero() ? ZERO : market.totalBorrowAssets.times(WAD).div(market.totalSupplyAssets);
  market.utilization = wadToDecimal(utilWad);
  if (!market.rateAtTarget.isZero()) {
    market.borrowRate = adaptiveCurveRate(market.rateAtTarget, utilWad);
  } else {
    market.borrowRate = market.lastAvgBorrowRate;
  }
  market.borrowAPR = ratePerSecondToAPR(market.borrowRate);
  market.borrowAPY = ratePerSecondToAPY(market.borrowRate);
  market.supplyAPY = market.borrowAPY.times(market.utilization).times(ONE_BD.minus(market.feeBD));
  market.rateAtTargetAPR = ratePerSecondToAPR(market.rateAtTarget);
  market.totalCollateralValue = collateralValueOf(market, market.totalCollateral);
}

function zeroDaily(snap: MarketDailySnapshot): void {
  snap.dailySupplied = ZERO;
  snap.dailyWithdrawn = ZERO;
  snap.dailyBorrowed = ZERO;
  snap.dailyRepaid = ZERO;
  snap.dailyCollateralDeposited = ZERO;
  snap.dailyCollateralWithdrawn = ZERO;
  snap.dailyInterest = ZERO;
  snap.dailySettledDebt = ZERO;
  snap.dailySettledCollateral = ZERO;
  snap.dailyLiquidatedRepaid = ZERO;
  snap.dailyLiquidatedCollateral = ZERO;
  snap.dailySuppliedBD = ZERO_BD;
  snap.dailyWithdrawnBD = ZERO_BD;
  snap.dailyBorrowedBD = ZERO_BD;
  snap.dailyRepaidBD = ZERO_BD;
  snap.dailyCollateralDepositedBD = ZERO_BD;
  snap.dailyCollateralWithdrawnBD = ZERO_BD;
  snap.dailyInterestBD = ZERO_BD;
  snap.dailySettledDebtBD = ZERO_BD;
  snap.dailySettledCollateralBD = ZERO_BD;
  snap.dailyLiquidatedRepaidBD = ZERO_BD;
  snap.dailyLiquidatedCollateralBD = ZERO_BD;
}

/**
 * Finalise a market-changing core event: oracle read, derived fields, daily snapshot,
 * timeseries datapoint, save.
 */
export function commitMarket(market: Market, event: ethereum.Event, flows: Flows): void {
  refreshOraclePrice(market, event.block.timestamp);
  let day = dayIndex(event.block.timestamp);
  let snapId = market.id.concatI32(day);
  let snap = MarketDailySnapshot.load(snapId);
  if (snap == null) {
    snap = new MarketDailySnapshot(snapId);
    snap.market = market.id;
    snap.day = day;
    snap.date = day * 86400;
    zeroDaily(snap);
    snap.eventCount = 0;
  }
  updateMarketDerived(market);

  snap.totalSupplyAssets = market.totalSupplyAssets;
  snap.totalBorrowAssets = market.totalBorrowAssets;
  snap.totalCollateral = market.totalCollateral;
  snap.totalSupply = market.totalSupply;
  snap.totalBorrow = market.totalBorrow;
  snap.totalCollateralBD = market.totalCollateralBD;
  snap.totalCollateralValue = market.totalCollateralValue;
  snap.utilization = market.utilization;
  snap.borrowRate = market.borrowRate;
  snap.rateAtTarget = market.rateAtTarget;
  snap.borrowAPY = market.borrowAPY;
  snap.supplyAPY = market.supplyAPY;
  snap.oraclePrice = market.oraclePrice;
  snap.supplyCap = market.supplyCap;
  if (market.supplyCap !== null && !market.supplyCap!.isZero()) {
    snap.capUsage = market.totalSupplyAssets.toBigDecimal().div(market.supplyCap!.toBigDecimal());
  }
  snap.dailySupplied = snap.dailySupplied.plus(flows.supplied);
  snap.dailyWithdrawn = snap.dailyWithdrawn.plus(flows.withdrawn);
  snap.dailyBorrowed = snap.dailyBorrowed.plus(flows.borrowed);
  snap.dailyRepaid = snap.dailyRepaid.plus(flows.repaid);
  snap.dailyCollateralDeposited = snap.dailyCollateralDeposited.plus(flows.collateralDeposited);
  snap.dailyCollateralWithdrawn = snap.dailyCollateralWithdrawn.plus(flows.collateralWithdrawn);
  snap.dailyInterest = snap.dailyInterest.plus(flows.interest);
  snap.dailySettledDebt = snap.dailySettledDebt.plus(flows.settledDebt);
  snap.dailySettledCollateral = snap.dailySettledCollateral.plus(flows.settledCollateral);
  snap.dailyLiquidatedRepaid = snap.dailyLiquidatedRepaid.plus(flows.liquidatedRepaid);
  snap.dailyLiquidatedCollateral = snap.dailyLiquidatedCollateral.plus(flows.liquidatedCollateral);
  snap.dailySuppliedBD = toDecimal(snap.dailySupplied, market.loanDecimals);
  snap.dailyWithdrawnBD = toDecimal(snap.dailyWithdrawn, market.loanDecimals);
  snap.dailyBorrowedBD = toDecimal(snap.dailyBorrowed, market.loanDecimals);
  snap.dailyRepaidBD = toDecimal(snap.dailyRepaid, market.loanDecimals);
  snap.dailyCollateralDepositedBD = toDecimal(snap.dailyCollateralDeposited, market.collateralDecimals);
  snap.dailyCollateralWithdrawnBD = toDecimal(snap.dailyCollateralWithdrawn, market.collateralDecimals);
  snap.dailyInterestBD = toDecimal(snap.dailyInterest, market.loanDecimals);
  snap.dailySettledDebtBD = toDecimal(snap.dailySettledDebt, market.loanDecimals);
  snap.dailySettledCollateralBD = toDecimal(snap.dailySettledCollateral, market.collateralDecimals);
  snap.dailyLiquidatedRepaidBD = toDecimal(snap.dailyLiquidatedRepaid, market.loanDecimals);
  snap.dailyLiquidatedCollateralBD = toDecimal(snap.dailyLiquidatedCollateral, market.collateralDecimals);
  snap.activeSupplierCount = market.activeSupplierCount;
  snap.activeBorrowerCount = market.activeBorrowerCount;
  snap.eventCount = snap.eventCount + 1;
  snap.lastBlock = event.block.number;
  snap.save();

  if (timeseriesEnabled) writeDataPoint(market, event, flows);
  market.save();
}

function writeDataPoint(market: Market, event: ethereum.Event, flows: Flows): void {
  // Timeseries Timestamp is microseconds. id is assigned by graph-node.
  let point = new MarketDataPoint(0);
  point.timestamp = event.block.timestamp.toI64() * 1000000;
  point.market = market.id;
  point.totalSupply = market.totalSupply;
  point.totalBorrow = market.totalBorrow;
  point.totalCollateral = market.totalCollateralBD;
  point.utilization = market.utilization;
  point.borrowAPY = market.borrowAPY;
  point.supplyAPY = market.supplyAPY;
  point.rateAtTargetAPR = market.rateAtTargetAPR;
  point.supplied = toDecimal(flows.supplied, market.loanDecimals);
  point.withdrawn = toDecimal(flows.withdrawn, market.loanDecimals);
  point.borrowed = toDecimal(flows.borrowed, market.loanDecimals);
  point.repaid = toDecimal(flows.repaid, market.loanDecimals);
  point.collateralDeposited = toDecimal(flows.collateralDeposited, market.collateralDecimals);
  point.collateralWithdrawn = toDecimal(flows.collateralWithdrawn, market.collateralDecimals);
  point.interest = toDecimal(flows.interest, market.loanDecimals);
  point.settledDebt = toDecimal(flows.settledDebt, market.loanDecimals);
  point.settledCollateral = toDecimal(flows.settledCollateral, market.collateralDecimals);
  point.liquidatedRepaid = toDecimal(flows.liquidatedRepaid, market.loanDecimals);
  point.liquidatedCollateral = toDecimal(flows.liquidatedCollateral, market.collateralDecimals);
  point.save();
}

// ------------------------------------------------------------------ positions -------

export function positionId(marketId: Bytes, account: Bytes): Bytes {
  return marketId.concat(account);
}

/** Load or create a position. Creating one also creates the Account and bumps counters on `market` (caller saves market). */
export function getOrCreatePosition(market: Market, account: Bytes, event: ethereum.Event): Position {
  let id = positionId(market.id, account);
  let position = Position.load(id);
  if (position == null) {
    let acc = Account.load(account);
    if (acc == null) {
      acc = new Account(account);
      acc.positionCount = 0;
    }
    acc.positionCount = acc.positionCount + 1;
    acc.save();

    position = new Position(id);
    position.market = market.id;
    position.account = account;
    position.supplyShares = ZERO;
    position.borrowShares = ZERO;
    position.collateral = ZERO;
    position.supplyAssets = ZERO;
    position.borrowAssets = ZERO;
    position.supply = ZERO_BD;
    position.borrow = ZERO_BD;
    position.collateralBD = ZERO_BD;
    position.collateralValue = ZERO_BD;
    position.activatingCollateral = ZERO;
    position.dustCollateral = ZERO;
    position.activeCollateral = ZERO;
    position.suspectCount = 0;
    position.strikes = ZERO;
    position.banned = false;
    position.totalSupplied = ZERO;
    position.totalWithdrawn = ZERO;
    position.totalBorrowed = ZERO;
    position.totalRepaid = ZERO;
    position.totalCollateralDeposited = ZERO;
    position.totalCollateralWithdrawn = ZERO;
    position.settledDebt = ZERO;
    position.settledCollateral = ZERO;
    position.liquidatedCollateral = ZERO;
    position.createdAtTimestamp = event.block.timestamp;
    position.lastUpdatedBlock = event.block.number;
    position.lastUpdatedTimestamp = event.block.timestamp;
    market.positionCount = market.positionCount + 1;
  }
  return position;
}

/** Snapshot of the activity flags before a mutation, to maintain market active-* counters. */
export class PositionFlags {
  supplier: boolean;
  borrower: boolean;
  collateral: boolean;
  constructor(p: Position) {
    this.supplier = !p.supplyShares.isZero();
    this.borrower = !p.borrowShares.isZero();
    this.collateral = !p.collateral.isZero();
  }
}

function delta(before: boolean, after: boolean): i32 {
  if (before == after) return 0;
  return after ? 1 : -1;
}

/** Recompute derived position values and active counters, then save. */
export function commitPosition(position: Position, market: Market, before: PositionFlags, event: ethereum.Event): void {
  market.activeSupplierCount += delta(before.supplier, !position.supplyShares.isZero());
  market.activeBorrowerCount += delta(before.borrower, !position.borrowShares.isZero());
  market.activeCollateralCount += delta(before.collateral, !position.collateral.isZero());

  position.supplyAssets = toAssetsDown(position.supplyShares, market.totalSupplyAssets, market.totalSupplyShares);
  position.borrowAssets = position.borrowShares.isZero()
    ? ZERO
    : toAssetsUp(position.borrowShares, market.totalBorrowAssets, market.totalBorrowShares);
  position.supply = toDecimal(position.supplyAssets, market.loanDecimals);
  position.borrow = toDecimal(position.borrowAssets, market.loanDecimals);
  position.collateralBD = toDecimal(position.collateral, market.collateralDecimals);
  position.collateralValue = collateralValueOf(market, position.collateral);
  let active = position.collateral.minus(position.activatingCollateral).minus(position.dustCollateral);
  position.activeCollateral = active.lt(ZERO) ? ZERO : active;

  if (position.borrowAssets.isZero()) {
    position.ltv = null;
    position.healthFactor = null;
    position.liquidationPriceDrop = null;
  } else if (position.collateralValue.equals(ZERO_BD)) {
    position.ltv = null;
    position.healthFactor = ZERO_BD;
    position.liquidationPriceDrop = ZERO_BD;
  } else {
    let ltv = position.borrow.div(position.collateralValue);
    let hf = market.lltvBD.times(position.collateralValue).div(position.borrow);
    position.ltv = ltv;
    position.healthFactor = hf;
    position.liquidationPriceDrop = hf.gt(ONE_BD) ? ONE_BD.minus(ONE_BD.div(hf)) : ZERO_BD;
  }
  position.lastUpdatedBlock = event.block.number;
  position.lastUpdatedTimestamp = event.block.timestamp;
  position.save();
}
