import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import {
  AccrueInterest as AccrueInterestEvent, Borrow as BorrowEvent, CreateMarket as CreateMarketEvent,
  EnableIrm as EnableIrmEvent, EnableLltv as EnableLltvEvent, EnableSettlement as EnableSettlementEvent,
  FlashLoan as FlashLoanEvent, Liquidate as LiquidateEvent, Repay as RepayEvent,
  SetAuthorization as SetAuthorizationEvent, SetFee as SetFeeEvent, SetFeeRecipient as SetFeeRecipientEvent,
  SetMarketController as SetMarketControllerEvent, SetOwner as SetOwnerEvent, Settle as SettleEvent,
  Supply as SupplyEvent, SupplyCollateral as SupplyCollateralEvent, Withdraw as WithdrawEvent,
  WithdrawCollateral as WithdrawCollateralEvent,
} from "../generated/LidoLend/LidoLend";
import { ERC20 } from "../generated/LidoLend/ERC20";
import {
  AdminEvent, AuthorizationChange, Borrow, Controller, FlashLoan, InterestAccrual, Liquidation, Market, Repay,
  Settlement, Supply, SupplyCollateral, Token, Withdraw, WithdrawCollateral,
} from "../generated/schema";
import { marketVault, ZERO, ZERO_BD } from "./constants";
import { eventId, isDust, ratePerSecondToAPR, safeDiv, toDecimal, wadToDecimal, zeroFloorSub } from "./helpers";
import { syncVault } from "./vault";
import {
  commitMarket, commitPosition, Flows, getOrCreatePosition, getOrCreateProtocol, PositionFlags,
} from "./market";

function getOrCreateToken(address: Address): Token {
  let token = Token.load(address);
  if (token == null) {
    token = new Token(address);
    let erc20 = ERC20.bind(address);
    let symbol = erc20.try_symbol();
    let name = erc20.try_name();
    let decimals = erc20.try_decimals();
    token.symbol = symbol.reverted ? "UNKNOWN" : symbol.value;
    token.name = name.reverted ? "UNKNOWN" : name.value;
    token.decimals = decimals.reverted ? 18 : decimals.value;
    token.save();
  }
  return token;
}

function adminEvent(event: ethereum.Event, type: string, market: Bytes | null, address: Bytes | null, value: BigInt | null): void {
  let e = new AdminEvent(eventId(event));
  e.type = type;
  e.contract = event.address;
  e.market = market;
  e.address = address;
  e.value = value;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

// ---------------------------------------------------------------- governance --------

export function handleSetOwner(event: SetOwnerEvent): void {
  let protocol = getOrCreateProtocol();
  protocol.owner = event.params.newOwner;
  protocol.save();
  adminEvent(event, "SET_OWNER", null, event.params.newOwner, null);
}

export function handleSetFeeRecipient(event: SetFeeRecipientEvent): void {
  let protocol = getOrCreateProtocol();
  protocol.feeRecipient = event.params.newFeeRecipient;
  protocol.save();
  adminEvent(event, "SET_FEE_RECIPIENT", null, event.params.newFeeRecipient, null);
}

export function handleEnableIrm(event: EnableIrmEvent): void {
  let protocol = getOrCreateProtocol();
  let irms = protocol.enabledIrms;
  irms.push(event.params.irm);
  protocol.enabledIrms = irms;
  protocol.save();
  adminEvent(event, "ENABLE_IRM", null, event.params.irm, null);
}

export function handleEnableLltv(event: EnableLltvEvent): void {
  let protocol = getOrCreateProtocol();
  let lltvs = protocol.enabledLltvs;
  lltvs.push(event.params.lltv);
  protocol.enabledLltvs = lltvs;
  protocol.save();
  adminEvent(event, "ENABLE_LLTV", null, null, event.params.lltv);
}

export function handleCreateMarket(event: CreateMarketEvent): void {
  let protocol = getOrCreateProtocol();
  protocol.marketCount = protocol.marketCount + 1;
  protocol.save();

  let p = event.params.marketParams;
  let loan = getOrCreateToken(p.loanToken);
  let coll = getOrCreateToken(p.collateralToken);

  let market = new Market(event.params.id);
  market.protocol = protocol.id;
  market.loanToken = loan.id;
  market.collateralToken = coll.id;
  market.loanDecimals = loan.decimals;
  market.collateralDecimals = coll.decimals;
  market.oracle = p.oracle;
  market.irm = p.irm;
  market.irmInfo = event.params.id; // MarketIrm written by IrmRouter/AdaptiveCurveIrm handlers
  market.lltv = p.lltv;
  market.lltvBD = wadToDecimal(p.lltv);
  market.fee = ZERO;
  market.feeBD = ZERO_BD;
  market.settlementEnabled = false;
  market.totalSupplyAssets = ZERO;
  market.totalSupplyShares = ZERO;
  market.totalBorrowAssets = ZERO;
  market.totalBorrowShares = ZERO;
  market.totalCollateral = ZERO;
  market.totalSupply = ZERO_BD;
  market.totalBorrow = ZERO_BD;
  market.totalCollateralBD = ZERO_BD;
  market.availableLiquidity = ZERO_BD;
  market.utilization = ZERO_BD;
  market.lastUpdate = event.block.timestamp;
  market.lastAvgBorrowRate = ZERO;
  market.rateAtTarget = ZERO;
  market.borrowRate = ZERO;
  market.borrowAPR = ZERO_BD;
  market.borrowAPY = ZERO_BD;
  market.supplyAPY = ZERO_BD;
  market.rateAtTargetAPR = ZERO_BD;
  market.totalCollateralValue = ZERO_BD;
  market.cumulativeSupplied = ZERO;
  market.cumulativeWithdrawn = ZERO;
  market.cumulativeBorrowed = ZERO;
  market.cumulativeRepaid = ZERO;
  market.cumulativeCollateralDeposited = ZERO;
  market.cumulativeCollateralWithdrawn = ZERO;
  market.cumulativeInterest = ZERO;
  market.cumulativeFeeShares = ZERO;
  market.cumulativeSettledDebt = ZERO;
  market.cumulativeSettledCollateral = ZERO;
  market.cumulativeLiquidatedRepaid = ZERO;
  market.cumulativeLiquidatedCollateral = ZERO;
  market.cumulativeBadDebt = ZERO;
  market.positionCount = 0;
  market.activeSupplierCount = 0;
  market.activeBorrowerCount = 0;
  market.activeCollateralCount = 0;
  market.supplyCount = 0;
  market.withdrawCount = 0;
  market.borrowCount = 0;
  market.repayCount = 0;
  market.liquidationCount = 0;
  market.settlementCount = 0;
  market.accrualCount = 0;
  market.createdAtBlock = event.block.number;
  market.createdAtTimestamp = event.block.timestamp;
  market.createdTx = event.transaction.hash;
  commitMarket(market, event, new Flows());
}

export function handleSetMarketController(event: SetMarketControllerEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  market.controller = event.params.controller;
  let controller = Controller.load(event.params.controller);
  if (controller != null) {
    controller.market = market.id;
    controller.save();
    market.supplyCap = controller.supplyCap;
  }
  market.save();
  adminEvent(event, "SET_MARKET_CONTROLLER", market.id, event.params.controller, null);
}

export function handleEnableSettlement(event: EnableSettlementEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  market.settlementEnabled = true;
  market.save();
  adminEvent(event, "ENABLE_SETTLEMENT", market.id, null, null);
}

export function handleSetFee(event: SetFeeEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  market.fee = event.params.newFee;
  market.feeBD = wadToDecimal(event.params.newFee);
  commitMarket(market, event, new Flows());
  adminEvent(event, "SET_FEE", market.id, null, event.params.newFee);
}

export function handleSetAuthorization(event: SetAuthorizationEvent): void {
  let e = new AuthorizationChange(eventId(event));
  e.caller = event.params.caller;
  e.authorizer = event.params.authorizer;
  e.authorized = event.params.authorized;
  e.isAuthorized = event.params.newIsAuthorized;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

export function handleFlashLoan(event: FlashLoanEvent): void {
  let protocol = getOrCreateProtocol();
  protocol.flashLoanCount = protocol.flashLoanCount + 1;
  protocol.save();
  let e = new FlashLoan(eventId(event));
  e.caller = event.params.caller;
  e.token = event.params.token;
  e.assets = event.params.assets;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

// ---------------------------------------------------------------- interest ----------

export function handleAccrueInterest(event: AccrueInterestEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let interest = event.params.interest;
  let feeShares = event.params.feeShares;

  let e = new InterestAccrual(eventId(event));
  e.market = market.id;
  e.prevBorrowRate = event.params.prevBorrowRate;
  e.prevBorrowAPR = ratePerSecondToAPR(event.params.prevBorrowRate);
  e.interest = interest;
  e.interestBD = toDecimal(interest, market.loanDecimals);
  e.feeShares = feeShares;
  e.elapsed = event.block.timestamp.minus(market.lastUpdate);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  market.totalBorrowAssets = market.totalBorrowAssets.plus(interest);
  market.totalSupplyAssets = market.totalSupplyAssets.plus(interest);
  market.totalSupplyShares = market.totalSupplyShares.plus(feeShares);
  market.lastUpdate = event.block.timestamp;
  market.lastAvgBorrowRate = event.params.prevBorrowRate;
  market.cumulativeInterest = market.cumulativeInterest.plus(interest);
  market.cumulativeFeeShares = market.cumulativeFeeShares.plus(feeShares);
  market.accrualCount = market.accrualCount + 1;

  if (!feeShares.isZero()) {
    let protocol = getOrCreateProtocol();
    if (protocol.feeRecipient !== null) {
      let position = getOrCreatePosition(market, protocol.feeRecipient!, event);
      let before = new PositionFlags(position);
      position.supplyShares = position.supplyShares.plus(feeShares);
      commitPosition(position, market, before, event);
    }
  }
  let flows = new Flows();
  flows.interest = interest;
  commitMarket(market, event, flows);
  syncVault(market, event);
}

// ---------------------------------------------------------------- supply side --------

export function handleSupply(event: SupplyEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let assets = event.params.assets;
  let shares = event.params.shares;
  market.totalSupplyAssets = market.totalSupplyAssets.plus(assets);
  market.totalSupplyShares = market.totalSupplyShares.plus(shares);
  market.cumulativeSupplied = market.cumulativeSupplied.plus(assets);
  market.supplyCount = market.supplyCount + 1;

  let position = getOrCreatePosition(market, event.params.onBehalf, event);
  let before = new PositionFlags(position);
  position.supplyShares = position.supplyShares.plus(shares);
  position.totalSupplied = position.totalSupplied.plus(assets);

  let e = new Supply(eventId(event));
  e.market = market.id;
  e.account = event.params.onBehalf;
  e.position = position.id;
  e.caller = event.params.caller;
  e.assets = assets;
  e.shares = shares;
  e.amount = toDecimal(assets, market.loanDecimals);
  e.isDust = isDust(assets, market.loanDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.supplied = assets;
  commitMarket(market, event, flows);
  if (marketVault(market.id).equals(event.params.onBehalf)) syncVault(market, event);
}

export function handleWithdraw(event: WithdrawEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let assets = event.params.assets;
  let shares = event.params.shares;
  market.totalSupplyAssets = market.totalSupplyAssets.minus(assets);
  market.totalSupplyShares = market.totalSupplyShares.minus(shares);
  market.cumulativeWithdrawn = market.cumulativeWithdrawn.plus(assets);
  market.withdrawCount = market.withdrawCount + 1;

  let position = getOrCreatePosition(market, event.params.onBehalf, event);
  let before = new PositionFlags(position);
  position.supplyShares = position.supplyShares.minus(shares);
  position.totalWithdrawn = position.totalWithdrawn.plus(assets);

  let e = new Withdraw(eventId(event));
  e.market = market.id;
  e.account = event.params.onBehalf;
  e.position = position.id;
  e.caller = event.params.caller;
  e.receiver = event.params.receiver;
  e.assets = assets;
  e.shares = shares;
  e.amount = toDecimal(assets, market.loanDecimals);
  e.isDust = isDust(assets, market.loanDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.withdrawn = assets;
  commitMarket(market, event, flows);
  if (marketVault(market.id).equals(event.params.onBehalf)) syncVault(market, event);
}

// ---------------------------------------------------------------- borrow side --------

export function handleBorrow(event: BorrowEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let assets = event.params.assets;
  let shares = event.params.shares;
  market.totalBorrowAssets = market.totalBorrowAssets.plus(assets);
  market.totalBorrowShares = market.totalBorrowShares.plus(shares);
  market.cumulativeBorrowed = market.cumulativeBorrowed.plus(assets);
  market.borrowCount = market.borrowCount + 1;

  let position = getOrCreatePosition(market, event.params.onBehalf, event);
  let before = new PositionFlags(position);
  position.borrowShares = position.borrowShares.plus(shares);
  position.totalBorrowed = position.totalBorrowed.plus(assets);

  let e = new Borrow(eventId(event));
  e.market = market.id;
  e.account = event.params.onBehalf;
  e.position = position.id;
  e.caller = event.params.caller;
  e.receiver = event.params.receiver;
  e.assets = assets;
  e.shares = shares;
  e.amount = toDecimal(assets, market.loanDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.borrowed = assets;
  commitMarket(market, event, flows);
}

export function handleRepay(event: RepayEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let assets = event.params.assets;
  let shares = event.params.shares;
  market.totalBorrowShares = market.totalBorrowShares.minus(shares);
  market.totalBorrowAssets = zeroFloorSub(market.totalBorrowAssets, assets);
  market.cumulativeRepaid = market.cumulativeRepaid.plus(assets);
  market.repayCount = market.repayCount + 1;

  let position = getOrCreatePosition(market, event.params.onBehalf, event);
  let before = new PositionFlags(position);
  position.borrowShares = position.borrowShares.minus(shares);
  position.totalRepaid = position.totalRepaid.plus(assets);

  let e = new Repay(eventId(event));
  e.market = market.id;
  e.account = event.params.onBehalf;
  e.position = position.id;
  e.caller = event.params.caller;
  e.assets = assets;
  e.shares = shares;
  e.amount = toDecimal(assets, market.loanDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.repaid = assets;
  commitMarket(market, event, flows);
}

// ---------------------------------------------------------------- collateral ---------

export function handleSupplyCollateral(event: SupplyCollateralEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let assets = event.params.assets;
  market.totalCollateral = market.totalCollateral.plus(assets);
  market.cumulativeCollateralDeposited = market.cumulativeCollateralDeposited.plus(assets);

  let position = getOrCreatePosition(market, event.params.onBehalf, event);
  let before = new PositionFlags(position);
  position.collateral = position.collateral.plus(assets);
  position.totalCollateralDeposited = position.totalCollateralDeposited.plus(assets);

  let e = new SupplyCollateral(eventId(event));
  e.market = market.id;
  e.account = event.params.onBehalf;
  e.position = position.id;
  e.caller = event.params.caller;
  e.assets = assets;
  e.amount = toDecimal(assets, market.collateralDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.collateralDeposited = assets;
  commitMarket(market, event, flows);
}

export function handleWithdrawCollateral(event: WithdrawCollateralEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let assets = event.params.assets;
  market.totalCollateral = market.totalCollateral.minus(assets);
  market.cumulativeCollateralWithdrawn = market.cumulativeCollateralWithdrawn.plus(assets);

  let position = getOrCreatePosition(market, event.params.onBehalf, event);
  let before = new PositionFlags(position);
  position.collateral = position.collateral.minus(assets);
  position.totalCollateralWithdrawn = position.totalCollateralWithdrawn.plus(assets);

  let e = new WithdrawCollateral(eventId(event));
  e.market = market.id;
  e.account = event.params.onBehalf;
  e.position = position.id;
  e.caller = event.params.caller;
  e.receiver = event.params.receiver;
  e.assets = assets;
  e.amount = toDecimal(assets, market.collateralDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.collateralWithdrawn = assets;
  commitMarket(market, event, flows);
}

// ---------------------------------------------------------------- exits --------------

export function handleLiquidate(event: LiquidateEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let repaidAssets = event.params.repaidAssets;
  let repaidShares = event.params.repaidShares;
  let seized = event.params.seizedAssets;
  let badDebtAssets = event.params.badDebtAssets;
  let badDebtShares = event.params.badDebtShares;

  // Morpho Blue liquidate state transition (event values are post-computation)
  market.totalBorrowShares = market.totalBorrowShares.minus(repaidShares);
  market.totalBorrowAssets = zeroFloorSub(market.totalBorrowAssets, repaidAssets);
  market.totalCollateral = market.totalCollateral.minus(seized);
  if (!badDebtShares.isZero() || !badDebtAssets.isZero()) {
    market.totalBorrowAssets = market.totalBorrowAssets.minus(badDebtAssets);
    market.totalSupplyAssets = market.totalSupplyAssets.minus(badDebtAssets);
    market.totalBorrowShares = market.totalBorrowShares.minus(badDebtShares);
  }
  market.cumulativeLiquidatedRepaid = market.cumulativeLiquidatedRepaid.plus(repaidAssets);
  market.cumulativeLiquidatedCollateral = market.cumulativeLiquidatedCollateral.plus(seized);
  market.cumulativeBadDebt = market.cumulativeBadDebt.plus(badDebtAssets);
  market.liquidationCount = market.liquidationCount + 1;

  let protocol = getOrCreateProtocol();
  protocol.liquidationCount = protocol.liquidationCount + 1;
  protocol.save();

  let position = getOrCreatePosition(market, event.params.borrower, event);
  let before = new PositionFlags(position);
  position.borrowShares = position.borrowShares.minus(repaidShares).minus(badDebtShares);
  position.collateral = position.collateral.minus(seized);
  position.liquidatedCollateral = position.liquidatedCollateral.plus(seized);

  let e = new Liquidation(eventId(event));
  e.market = market.id;
  e.borrower = event.params.borrower;
  e.position = position.id;
  e.liquidator = event.params.caller;
  e.repaidAssets = repaidAssets;
  e.repaidShares = repaidShares;
  e.seizedAssets = seized;
  e.badDebtAssets = badDebtAssets;
  e.badDebtShares = badDebtShares;
  e.repaid = toDecimal(repaidAssets, market.loanDecimals);
  e.seized = toDecimal(seized, market.collateralDecimals);
  e.badDebt = toDecimal(badDebtAssets, market.loanDecimals);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  commitPosition(position, market, before, event);
  let flows = new Flows();
  flows.liquidatedRepaid = repaidAssets;
  // Seized collateral is not a withdrawal. It has its own cumulative and timeseries fields.
  flows.liquidatedCollateral = seized;
  commitMarket(market, event, flows);
}

/** Lido Lend settle(): see lidofinance/lend SPECIFICATION.md#settlement */
export function handleSettle(event: SettleEvent): void {
  let market = Market.load(event.params.id);
  if (market == null) return;
  let burned = event.params.supplySharesBurned;
  let canceled = event.params.borrowAssetsCanceled;
  let canceledShares = event.params.borrowSharesCanceled;
  let seized = event.params.seizedAssets;

  market.totalSupplyShares = market.totalSupplyShares.minus(burned);
  market.totalSupplyAssets = market.totalSupplyAssets.minus(canceled);
  market.totalBorrowShares = market.totalBorrowShares.minus(canceledShares);
  market.totalBorrowAssets = zeroFloorSub(market.totalBorrowAssets, canceled);
  market.totalCollateral = market.totalCollateral.minus(seized);
  market.cumulativeSettledDebt = market.cumulativeSettledDebt.plus(canceled);
  market.cumulativeSettledCollateral = market.cumulativeSettledCollateral.plus(seized);
  market.settlementCount = market.settlementCount + 1;

  let protocol = getOrCreateProtocol();
  protocol.settlementCount = protocol.settlementCount + 1;
  protocol.save();

  let lender = getOrCreatePosition(market, event.params.onBehalf, event);
  let lenderBefore = new PositionFlags(lender);
  lender.supplyShares = lender.supplyShares.minus(burned);
  commitPosition(lender, market, lenderBefore, event);

  let borrower = getOrCreatePosition(market, event.params.borrower, event);
  let borrowerBefore = new PositionFlags(borrower);
  borrower.borrowShares = borrower.borrowShares.minus(canceledShares);
  borrower.collateral = borrower.collateral.minus(seized);
  borrower.settledDebt = borrower.settledDebt.plus(canceled);
  borrower.settledCollateral = borrower.settledCollateral.plus(seized);
  commitPosition(borrower, market, borrowerBefore, event);

  let e = new Settlement(eventId(event));
  e.market = market.id;
  e.lender = event.params.onBehalf;
  e.borrower = event.params.borrower;
  e.lenderPosition = lender.id;
  e.borrowerPosition = borrower.id;
  e.caller = event.params.caller;
  e.receiver = event.params.receiver;
  e.supplySharesBurned = burned;
  e.borrowAssetsCanceled = canceled;
  e.borrowSharesCanceled = canceledShares;
  e.seizedAssets = seized;
  e.debtCanceled = toDecimal(canceled, market.loanDecimals);
  e.collateralSeized = toDecimal(seized, market.collateralDecimals);
  e.impliedPrice = safeDiv(e.debtCanceled, e.collateralSeized);
  e.borrowerBorrowSharesAfter = borrower.borrowShares;
  e.borrowerCollateralAfter = borrower.collateral;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  let flows = new Flows();
  flows.settledDebt = canceled;
  // Seized collateral is not a withdrawal. cumulativeCollateralWithdrawn stays withdraw-only.
  flows.settledCollateral = seized;
  commitMarket(market, event, flows);
  if (marketVault(market.id).equals(event.params.onBehalf)) syncVault(market, event);
}
