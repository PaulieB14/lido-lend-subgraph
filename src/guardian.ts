import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import {
  Banned, DelegateSet, FlagPruned, Flagged, GuardianAdded, GuardianRemoved, Heartbeat, QuorumFrontierAdvanced,
  QuorumSet, RoleGranted, RoleRevoked, SuspectCleared, SuspectPruned, SuspectWindowSet, Suspected, Unbanned, Unflagged,
} from "../generated/GuardianSignals/GuardianSignals";
import { Guardian, GuardianDailyStat, GuardianRegistry, GuardianSignal, Market } from "../generated/schema";
import { ZERO } from "./constants";
import { dayIndex, eventId } from "./helpers";
import { commitPosition, getOrCreatePosition, PositionFlags } from "./market";
import { roleChange } from "./controller";

function getOrCreateRegistry(address: Address): GuardianRegistry {
  let r = GuardianRegistry.load(address);
  if (r == null) {
    r = new GuardianRegistry(address);
    r.heartbeatCount = ZERO;
    r.frontierAdvanceCount = ZERO;
    r.signalCount = 0;
  }
  return r;
}

function getOrCreateGuardian(registry: Bytes, address: Bytes): Guardian {
  let g = Guardian.load(address);
  if (g == null) {
    g = new Guardian(address);
    g.registry = registry;
    g.active = true;
    g.heartbeatCount = ZERO;
  }
  return g;
}

function getOrCreateDaily(registry: Bytes, timestamp: BigInt): GuardianDailyStat {
  let day = dayIndex(timestamp);
  let id = registry.concatI32(day);
  let s = GuardianDailyStat.load(id);
  if (s == null) {
    s = new GuardianDailyStat(id);
    s.registry = registry;
    s.day = day;
    s.date = day * 86400;
    s.heartbeats = 0;
    s.frontierAdvances = 0;
    s.signals = 0;
    s.maxHeartbeatGap = ZERO;
  }
  return s;
}

// ----------------------------------------------------- liveness (aggregated only) -----

/** About once an hour (~24/day on mainnet). Never stored per event. Updates registry, guardian and daily counters. */
export function handleGuardianHeartbeat(event: Heartbeat): void {
  let registry = getOrCreateRegistry(event.address);
  let ts = event.block.timestamp;
  let daily = getOrCreateDaily(registry.id, ts);
  if (registry.lastHeartbeatAt !== null && daily.heartbeats > 0) {
    let gap = ts.minus(registry.lastHeartbeatAt!);
    if (gap.gt(daily.maxHeartbeatGap)) daily.maxHeartbeatGap = gap;
  }
  if (daily.firstHeartbeatAt === null) daily.firstHeartbeatAt = ts;
  daily.lastHeartbeatAt = ts;
  daily.heartbeats = daily.heartbeats + 1;
  daily.save();

  registry.heartbeatCount = registry.heartbeatCount.plus(BigInt.fromI32(1));
  registry.lastHeartbeatAt = ts;
  registry.lastHeartbeatGuardian = event.params.guardian;
  registry.save();

  let g = getOrCreateGuardian(registry.id, event.params.guardian);
  g.heartbeatCount = g.heartbeatCount.plus(BigInt.fromI32(1));
  g.lastHeartbeatAt = event.params.timestamp;
  g.lastHeartbeatBlock = event.params.blockNumber;
  g.lastHeartbeatData = event.params.data;
  g.save();
}

export function handleGuardianQuorumFrontierAdvanced(event: QuorumFrontierAdvanced): void {
  let registry = getOrCreateRegistry(event.address);
  registry.quorumFrontier = event.params.timestamp;
  registry.frontierAdvanceCount = registry.frontierAdvanceCount.plus(BigInt.fromI32(1));
  registry.save();
  let daily = getOrCreateDaily(registry.id, event.block.timestamp);
  daily.frontierAdvances = daily.frontierAdvances + 1;
  daily.save();
}

// ----------------------------------------------------- configuration ------------------

export function handleGuardianGuardianAdded(event: GuardianAdded): void {
  let registry = getOrCreateRegistry(event.address);
  registry.save();
  let g = getOrCreateGuardian(registry.id, event.params.guardian);
  g.active = true;
  g.addedAt = event.block.timestamp;
  g.save();
}

export function handleGuardianGuardianRemoved(event: GuardianRemoved): void {
  let registry = getOrCreateRegistry(event.address);
  registry.save();
  let g = getOrCreateGuardian(registry.id, event.params.guardian);
  g.active = false;
  g.removedAt = event.block.timestamp;
  g.save();
}

export function handleGuardianDelegateSet(event: DelegateSet): void {
  let registry = getOrCreateRegistry(event.address);
  registry.save();
  let g = getOrCreateGuardian(registry.id, event.params.guardian);
  g.delegate = event.params.newDelegate;
  g.save();
}

export function handleGuardianQuorumSet(event: QuorumSet): void {
  let registry = getOrCreateRegistry(event.address);
  registry.quorum = event.params.quorum;
  registry.save();
}

export function handleGuardianSuspectWindowSet(event: SuspectWindowSet): void {
  let registry = getOrCreateRegistry(event.address);
  registry.suspectWindow = event.params.suspectWindow;
  registry.save();
}

export function handleGuardianRoleGranted(event: RoleGranted): void {
  roleChange(event, event.params.role, event.params.account, event.params.sender, true);
}

export function handleGuardianRoleRevoked(event: RoleRevoked): void {
  roleChange(event, event.params.role, event.params.account, event.params.sender, false);
}

// ----------------------------------------------------- account signals ----------------

const KEEP: i32 = 0;

/**
 * Store an immutable GuardianSignal and update the Position's guardian state.
 * suspectDelta: +1 / -1 / 0; strikes: new strike count or null; banned: 1 ban, -1 unban, 0 unchanged.
 */
function signal(
  event: ethereum.Event, type: string, marketId: Bytes, account: Address, guardian: Bytes | null,
  actor: Bytes | null, strikes: BigInt | null, suspectDelta: i32, banned: i32,
): void {
  let registry = getOrCreateRegistry(event.address);
  registry.signalCount = registry.signalCount + 1;
  registry.save();
  let daily = getOrCreateDaily(registry.id, event.block.timestamp);
  daily.signals = daily.signals + 1;
  daily.save();

  let market = Market.load(marketId);
  if (market == null) return;
  let position = getOrCreatePosition(market, account, event);
  let before = new PositionFlags(position);
  let sc = position.suspectCount + suspectDelta;
  position.suspectCount = sc < 0 ? 0 : sc;
  if (strikes !== null) position.strikes = strikes;
  if (banned != KEEP) position.banned = banned > 0;
  commitPosition(position, market, before, event);
  market.save();

  let e = new GuardianSignal(eventId(event));
  e.registry = registry.id;
  e.type = type;
  e.market = marketId;
  e.position = position.id;
  e.account = account;
  e.guardian = guardian;
  e.actor = actor;
  e.strikes = strikes;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

export function handleGuardianSuspected(event: Suspected): void {
  let p = event.params;
  signal(event, "SUSPECTED", p.marketId, p.account, p.guardian, p.actor, null, 1, KEEP);
}

export function handleGuardianSuspectCleared(event: SuspectCleared): void {
  let p = event.params;
  signal(event, "SUSPECT_CLEARED", p.marketId, p.account, p.guardian, p.actor, null, -1, KEEP);
}

export function handleGuardianSuspectPruned(event: SuspectPruned): void {
  let p = event.params;
  signal(event, "SUSPECT_PRUNED", p.marketId, p.account, p.guardian, null, null, -1, KEEP);
}

export function handleGuardianFlagged(event: Flagged): void {
  let p = event.params;
  signal(event, "FLAGGED", p.marketId, p.account, p.guardian, p.actor, p.strikes, 0, KEEP);
}

export function handleGuardianUnflagged(event: Unflagged): void {
  let p = event.params;
  signal(event, "UNFLAGGED", p.marketId, p.account, p.guardian, p.actor, p.strikes, 0, KEEP);
}

export function handleGuardianFlagPruned(event: FlagPruned): void {
  let p = event.params;
  signal(event, "FLAG_PRUNED", p.marketId, p.account, p.guardian, null, p.strikes, 0, KEEP);
}

export function handleGuardianBanned(event: Banned): void {
  let p = event.params;
  signal(event, "BANNED", p.marketId, p.account, null, null, null, 0, 1);
}

export function handleGuardianUnbanned(event: Unbanned): void {
  let p = event.params;
  signal(event, "UNBANNED", p.marketId, p.account, null, p.by, null, 0, -1);
}
