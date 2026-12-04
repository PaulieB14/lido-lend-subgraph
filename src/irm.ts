import { Bytes, ethereum } from "@graphprotocol/graph-ts";
import { MarketIrmSet as MarketIrmSetEvent } from "../generated/IrmRouter/IrmRouter";
import {
  BorrowRateUpdate as BorrowRateUpdateEvent, IrmConfigApplied as IrmConfigAppliedEvent,
} from "../generated/AdaptiveCurveIrm/AdaptiveCurveIrm";
import { AdminEvent, Market, MarketIrm, RateUpdate } from "../generated/schema";
import { eventId, ratePerSecondToAPR } from "./helpers";
import { updateMarketDerived } from "./market";

function getOrCreateMarketIrm(id: Bytes, event: ethereum.Event): MarketIrm {
  let irm = MarketIrm.load(id);
  if (irm == null) irm = new MarketIrm(id);
  irm.updatedAt = event.block.timestamp;
  return irm;
}

function adminEvent(event: ethereum.Event, type: string, market: Bytes, address: Bytes): void {
  let e = new AdminEvent(eventId(event));
  e.type = type;
  e.contract = event.address;
  e.market = market; // may reference a market created later in the same tx
  e.address = address;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

export function handleMarketIrmSet(event: MarketIrmSetEvent): void {
  let irm = getOrCreateMarketIrm(event.params.id, event);
  irm.router = event.address;
  irm.model = event.params.irm;
  irm.save();
  adminEvent(event, "MARKET_IRM_SET", event.params.id, event.params.irm);
}

export function handleIrmConfigApplied(event: IrmConfigAppliedEvent): void {
  let irm = getOrCreateMarketIrm(event.params.marketId, event);
  irm.config = event.params.config;
  if (irm.model === null) irm.model = event.address;
  irm.save();
  adminEvent(event, "IRM_CONFIG_APPLIED", event.params.marketId, event.params.config);
}

/** Emitted by AdaptiveCurveIrm inside every accrual, right before the core AccrueInterest. */
export function handleBorrowRateUpdate(event: BorrowRateUpdateEvent): void {
  let e = new RateUpdate(eventId(event));
  e.market = event.params.id;
  e.avgBorrowRate = event.params.avgBorrowRate;
  e.rateAtTarget = event.params.rateAtTarget;
  e.avgBorrowAPR = ratePerSecondToAPR(event.params.avgBorrowRate);
  e.rateAtTargetAPR = ratePerSecondToAPR(event.params.rateAtTarget);
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();

  let market = Market.load(event.params.id);
  if (market == null) return;
  market.rateAtTarget = event.params.rateAtTarget;
  updateMarketDerived(market);
  market.save();
}
