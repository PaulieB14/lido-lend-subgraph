import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import { createMockedFunction, newMockEvent } from "matchstick-as/assembly/index";
import {
  AccrueInterest, Borrow, CreateMarket, Liquidate, Repay, SetFee, SetFeeRecipient, SetMarketController, Settle, Supply,
  SupplyCollateral, Withdraw, WithdrawCollateral,
} from "../generated/LidoLend/LidoLend";
import { BorrowRateUpdate } from "../generated/AdaptiveCurveIrm/AdaptiveCurveIrm";
import {
  CollateralActivating, SupplyCapSet,
} from "../generated/LidoLendMarketController/LidoLendMarketController";
import { Heartbeat, QuorumFrontierAdvanced, Suspected, Flagged, Banned } from "../generated/GuardianSignals/GuardianSignals";
import { Deposit, Transfer } from "../generated/LidoLendERC4626/LidoLendERC4626";

export const CORE = Address.fromString("0x026a770badc7126c7252ef8d407e5b9c56147491");
export const CONTROLLER = Address.fromString("0xcf1b266d320ca9c0d4e13ef2c46465962f040e88");
export const GSIG = Address.fromString("0xc8a8cbbf4c55980f85332fd8470df0fc52d690ac");
export const IRM_MODEL = Address.fromString("0xf6f1565f4fd3d29e6bdab86764a50bcde381422f");
export const IRM_ROUTER = Address.fromString("0x81b7cc9523b30429110282d90db2fa90ff443d91");
export const VAULT = Address.fromString("0xd8765fa896be3d30a49b9a7d95453e34e2c7a056");
export const ORACLE = Address.fromString("0x20a078f9940dc05c46de4153d1bcbd54d2b5b151");
export const WETH = Address.fromString("0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2");
export const WSTETH = Address.fromString("0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0");
export const FEE_RECIPIENT = Address.fromString("0x3e40d73eb977dc6a537af587d48316fee66e9c8c");
export const MARKET_ID = Bytes.fromHexString("0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29");
export const ALICE = Address.fromString("0x00000000000000000000000000000000000a11ce");
export const BOB = Address.fromString("0x0000000000000000000000000000000000000b0b");
export const GUARDIAN = Address.fromString("0x1011e8a0668da8bbed925cb5a6da5aa128c2bb5e");
// Live values (Dec 4 2026) used to make tests realistic
export const ORACLE_PRICE = BigInt.fromString("1250923204813450232831104891023067828");
export const LLTV = BigInt.fromString("980000000000000000");
export const T0: i32 = 1764494951; // 2025-11-30T09:29:11Z-ish base timestamp (any UTC day works)

export function e18(x: string): BigInt {
  return BigInt.fromString(x).times(BigInt.fromString("1000000000000000000"));
}

let logIndex: i32 = 0;

function prep<T extends ethereum.Event>(e: T, address: Address, ts: i32): T {
  e.address = address;
  e.block.timestamp = BigInt.fromI32(ts);
  e.block.number = BigInt.fromI32(26527199 + (ts - T0) / 12);
  e.logIndex = BigInt.fromI32(logIndex++);
  e.parameters = new Array();
  return e;
}

function p(name: string, v: ethereum.Value): ethereum.EventParam {
  return new ethereum.EventParam(name, v);
}
const addr = (a: Address): ethereum.Value => ethereum.Value.fromAddress(a);
const uint = (b: BigInt): ethereum.Value => ethereum.Value.fromUnsignedBigInt(b);
const b32 = (b: Bytes): ethereum.Value => ethereum.Value.fromFixedBytes(b);

export function mockCalls(): void {
  createMockedFunction(ORACLE, "price", "price():(uint256)").returns([uint(ORACLE_PRICE)]);
  createMockedFunction(WETH, "symbol", "symbol():(string)").returns([ethereum.Value.fromString("WETH")]);
  createMockedFunction(WETH, "name", "name():(string)").returns([ethereum.Value.fromString("Wrapped Ether")]);
  createMockedFunction(WETH, "decimals", "decimals():(uint8)").returns([ethereum.Value.fromI32(18)]);
  createMockedFunction(WSTETH, "symbol", "symbol():(string)").returns([ethereum.Value.fromString("wstETH")]);
  createMockedFunction(WSTETH, "name", "name():(string)").returns([ethereum.Value.fromString("Wrapped liquid staked Ether 2.0")]);
  createMockedFunction(WSTETH, "decimals", "decimals():(uint8)").returns([ethereum.Value.fromI32(18)]);
  createMockedFunction(VAULT, "name", "name():(string)").returns([ethereum.Value.fromString("Lido Lend WETH (wstETH)")]);
  createMockedFunction(VAULT, "symbol", "symbol():(string)").returns([ethereum.Value.fromString("lendWETHwstETH")]);
}

export function createMarketEvent(ts: i32): CreateMarket {
  let e = prep(changetype<CreateMarket>(newMockEvent()), CORE, ts);
  let t = new ethereum.Tuple();
  t.push(addr(WETH));
  t.push(addr(WSTETH));
  t.push(addr(ORACLE));
  t.push(addr(IRM_ROUTER));
  t.push(uint(LLTV));
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("marketParams", ethereum.Value.fromTuple(t)));
  return e;
}

export function setFeeEvent(fee: BigInt, ts: i32): SetFee {
  let e = prep(changetype<SetFee>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("newFee", uint(fee)));
  return e;
}

export function setFeeRecipientEvent(r: Address, ts: i32): SetFeeRecipient {
  let e = prep(changetype<SetFeeRecipient>(newMockEvent()), CORE, ts);
  e.parameters.push(p("newFeeRecipient", addr(r)));
  return e;
}

export function setMarketControllerEvent(ts: i32): SetMarketController {
  let e = prep(changetype<SetMarketController>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("controller", addr(CONTROLLER)));
  return e;
}

export function supplyEvent(onBehalf: Address, assets: BigInt, shares: BigInt, ts: i32): Supply {
  let e = prep(changetype<Supply>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(onBehalf)));
  e.parameters.push(p("onBehalf", addr(onBehalf)));
  e.parameters.push(p("assets", uint(assets)));
  e.parameters.push(p("shares", uint(shares)));
  return e;
}

export function withdrawEvent(onBehalf: Address, assets: BigInt, shares: BigInt, ts: i32): Withdraw {
  let e = prep(changetype<Withdraw>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(onBehalf)));
  e.parameters.push(p("onBehalf", addr(onBehalf)));
  e.parameters.push(p("receiver", addr(onBehalf)));
  e.parameters.push(p("assets", uint(assets)));
  e.parameters.push(p("shares", uint(shares)));
  return e;
}

export function borrowEvent(onBehalf: Address, assets: BigInt, shares: BigInt, ts: i32): Borrow {
  let e = prep(changetype<Borrow>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(onBehalf)));
  e.parameters.push(p("onBehalf", addr(onBehalf)));
  e.parameters.push(p("receiver", addr(onBehalf)));
  e.parameters.push(p("assets", uint(assets)));
  e.parameters.push(p("shares", uint(shares)));
  return e;
}

export function repayEvent(onBehalf: Address, assets: BigInt, shares: BigInt, ts: i32): Repay {
  let e = prep(changetype<Repay>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(onBehalf)));
  e.parameters.push(p("onBehalf", addr(onBehalf)));
  e.parameters.push(p("assets", uint(assets)));
  e.parameters.push(p("shares", uint(shares)));
  return e;
}

export function supplyCollateralEvent(onBehalf: Address, assets: BigInt, ts: i32): SupplyCollateral {
  let e = prep(changetype<SupplyCollateral>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(onBehalf)));
  e.parameters.push(p("onBehalf", addr(onBehalf)));
  e.parameters.push(p("assets", uint(assets)));
  return e;
}

export function withdrawCollateralEvent(onBehalf: Address, assets: BigInt, ts: i32): WithdrawCollateral {
  let e = prep(changetype<WithdrawCollateral>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(onBehalf)));
  e.parameters.push(p("onBehalf", addr(onBehalf)));
  e.parameters.push(p("receiver", addr(onBehalf)));
  e.parameters.push(p("assets", uint(assets)));
  return e;
}

export function accrueEvent(rate: BigInt, interest: BigInt, feeShares: BigInt, ts: i32): AccrueInterest {
  let e = prep(changetype<AccrueInterest>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("prevBorrowRate", uint(rate)));
  e.parameters.push(p("interest", uint(interest)));
  e.parameters.push(p("feeShares", uint(feeShares)));
  return e;
}

export function liquidateEvent(borrower: Address, repaidAssets: BigInt, repaidShares: BigInt, seized: BigInt,
  badDebtAssets: BigInt, badDebtShares: BigInt, ts: i32): Liquidate {
  let e = prep(changetype<Liquidate>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(ALICE)));
  e.parameters.push(p("borrower", addr(borrower)));
  e.parameters.push(p("repaidAssets", uint(repaidAssets)));
  e.parameters.push(p("repaidShares", uint(repaidShares)));
  e.parameters.push(p("seizedAssets", uint(seized)));
  e.parameters.push(p("badDebtAssets", uint(badDebtAssets)));
  e.parameters.push(p("badDebtShares", uint(badDebtShares)));
  return e;
}

export function settleEvent(lender: Address, borrower: Address, receiver: Address, supplySharesBurned: BigInt,
  borrowAssetsCanceled: BigInt, borrowSharesCanceled: BigInt, seized: BigInt, ts: i32): Settle {
  let e = prep(changetype<Settle>(newMockEvent()), CORE, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("caller", addr(lender)));
  e.parameters.push(p("onBehalf", addr(lender)));
  e.parameters.push(p("borrower", addr(borrower)));
  e.parameters.push(p("receiver", addr(receiver)));
  e.parameters.push(p("supplySharesBurned", uint(supplySharesBurned)));
  e.parameters.push(p("borrowAssetsCanceled", uint(borrowAssetsCanceled)));
  e.parameters.push(p("borrowSharesCanceled", uint(borrowSharesCanceled)));
  e.parameters.push(p("seizedAssets", uint(seized)));
  return e;
}

export function borrowRateUpdateEvent(avg: BigInt, rateAtTarget: BigInt, ts: i32): BorrowRateUpdate {
  let e = prep(changetype<BorrowRateUpdate>(newMockEvent()), IRM_MODEL, ts);
  e.parameters.push(p("id", b32(MARKET_ID)));
  e.parameters.push(p("avgBorrowRate", uint(avg)));
  e.parameters.push(p("rateAtTarget", uint(rateAtTarget)));
  return e;
}

export function supplyCapSetEvent(cap: BigInt, ts: i32): SupplyCapSet {
  let e = prep(changetype<SupplyCapSet>(newMockEvent()), CONTROLLER, ts);
  e.parameters.push(p("cap", uint(cap)));
  e.parameters.push(p("account", addr(ALICE)));
  return e;
}

export function collateralActivatingEvent(borrower: Address, amount: BigInt, dust: BigInt, activating: BigInt,
  start: i32, delay: i32, ts: i32): CollateralActivating {
  let e = prep(changetype<CollateralActivating>(newMockEvent()), CONTROLLER, ts);
  let t = new ethereum.Tuple();
  t.push(uint(dust));
  t.push(uint(activating));
  t.push(uint(BigInt.fromI32(start)));
  t.push(uint(BigInt.fromI32(delay)));
  e.parameters.push(p("borrower", addr(borrower)));
  e.parameters.push(p("amount", uint(amount)));
  e.parameters.push(p("position", ethereum.Value.fromTuple(t)));
  return e;
}

export function heartbeatEvent(ts: i32): Heartbeat {
  let e = prep(changetype<Heartbeat>(newMockEvent()), GSIG, ts);
  e.parameters.push(p("guardian", addr(GUARDIAN)));
  e.parameters.push(p("blockNumber", uint(BigInt.fromI32(26527199))));
  e.parameters.push(p("timestamp", uint(BigInt.fromI32(ts))));
  e.parameters.push(p("data", ethereum.Value.fromBytes(Bytes.fromHexString("0x01"))));
  return e;
}

export function frontierEvent(ts: i32): QuorumFrontierAdvanced {
  let e = prep(changetype<QuorumFrontierAdvanced>(newMockEvent()), GSIG, ts);
  e.parameters.push(p("caller", addr(GUARDIAN)));
  e.parameters.push(p("timestamp", uint(BigInt.fromI32(ts))));
  return e;
}

export function suspectedEvent(account: Address, ts: i32): Suspected {
  let e = prep(changetype<Suspected>(newMockEvent()), GSIG, ts);
  e.parameters.push(p("marketId", b32(MARKET_ID)));
  e.parameters.push(p("account", addr(account)));
  e.parameters.push(p("guardian", addr(GUARDIAN)));
  e.parameters.push(p("actor", addr(GUARDIAN)));
  e.parameters.push(p("timestamp", uint(BigInt.fromI32(ts))));
  return e;
}

export function flaggedEvent(account: Address, strikes: i32, ts: i32): Flagged {
  let e = prep(changetype<Flagged>(newMockEvent()), GSIG, ts);
  e.parameters.push(p("marketId", b32(MARKET_ID)));
  e.parameters.push(p("account", addr(account)));
  e.parameters.push(p("guardian", addr(GUARDIAN)));
  e.parameters.push(p("actor", addr(GUARDIAN)));
  e.parameters.push(p("strikes", uint(BigInt.fromI32(strikes))));
  return e;
}

export function bannedEvent(account: Address, ts: i32): Banned {
  let e = prep(changetype<Banned>(newMockEvent()), GSIG, ts);
  e.parameters.push(p("marketId", b32(MARKET_ID)));
  e.parameters.push(p("account", addr(account)));
  return e;
}

export function vaultTransferEvent(from: Address, to: Address, value: BigInt, ts: i32): Transfer {
  let e = prep(changetype<Transfer>(newMockEvent()), VAULT, ts);
  e.parameters.push(p("from", addr(from)));
  e.parameters.push(p("to", addr(to)));
  e.parameters.push(p("value", uint(value)));
  return e;
}

export function vaultDepositEvent(owner: Address, assets: BigInt, shares: BigInt, ts: i32): Deposit {
  let e = prep(changetype<Deposit>(newMockEvent()), VAULT, ts);
  e.parameters.push(p("sender", addr(owner)));
  e.parameters.push(p("owner", addr(owner)));
  e.parameters.push(p("assets", uint(assets)));
  e.parameters.push(p("shares", uint(shares)));
  return e;
}

// ---- generic builders (used by admin.test.ts) ----
export function A(a: Address): ethereum.Value { return ethereum.Value.fromAddress(a); }
export function U(v: BigInt): ethereum.Value { return ethereum.Value.fromUnsignedBigInt(v); }
export function UI(v: i32): ethereum.Value { return ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(v)); }
export function F(b: Bytes): ethereum.Value { return ethereum.Value.fromFixedBytes(b); }
export function BOOL(b: boolean): ethereum.Value { return ethereum.Value.fromBoolean(b); }
export function TUP(vs: ethereum.Value[]): ethereum.Value {
  let t = new ethereum.Tuple();
  for (let i = 0; i < vs.length; i++) t.push(vs[i]);
  return ethereum.Value.fromTuple(t);
}
export function P(n: string, v: ethereum.Value): ethereum.EventParam { return new ethereum.EventParam(n, v); }
export function mk(address: Address, ts: i32, params: ethereum.EventParam[]): ethereum.Event {
  let e = prep(newMockEvent(), address, ts);
  e.parameters = params;
  return e;
}
