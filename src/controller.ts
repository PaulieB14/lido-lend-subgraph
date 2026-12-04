import { Address, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import {
  CollateralActivated, CollateralActivating, CollateralActivationConfigSet, CollateralDrained, CollateralDusted,
  FrozenSet, GuardianSignalsSet, InstantActivationSet, Paused, Resumed, RoleGranted, RoleRevoked,
  SettlementConfigSet, SettlementLtvSet, SupplyCapSet,
} from "../generated/LidoLendMarketController/LidoLendMarketController";
import {
  CollateralActivationEvent, Controller, ControllerEvent, InstantActivator, Market, RoleChange,
} from "../generated/schema";
import { eventId } from "./helpers";
import { commitPosition, getOrCreatePosition, PositionFlags } from "./market";

function getOrCreateController(address: Address): Controller {
  let c = Controller.load(address);
  if (c == null) {
    c = new Controller(address);
    c.frozen = false;
    c.paused = false;
  }
  return c;
}

function controllerEvent(event: ethereum.Event, type: string, account: Bytes | null, value: BigInt | null, flag: boolean, hasFlag: boolean): void {
  let e = new ControllerEvent(eventId(event));
  e.controller = event.address;
  e.type = type;
  e.account = account;
  e.value = value;
  if (hasFlag) e.flag = flag;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

/** Shared handler for the 4 collateral-activation events (same payload) */
function handleActivation(
  event: ethereum.Event, type: string, borrower: Address, amount: BigInt,
  dust: BigInt, activating: BigInt, start: BigInt, delay: BigInt,
): void {
  let controller = getOrCreateController(event.address);
  let e = new CollateralActivationEvent(eventId(event));
  e.type = type;
  e.controller = controller.id;
  e.borrower = borrower;
  e.amount = amount;
  e.dust = dust;
  e.activating = activating;
  e.activatingStart = start;
  e.activatingDelay = delay;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;

  if (controller.market !== null) {
    let market = Market.load(controller.market!);
    if (market != null) {
      let position = getOrCreatePosition(market, borrower, event);
      let before = new PositionFlags(position);
      position.dustCollateral = dust;
      position.activatingCollateral = activating;
      position.activatingStart = start;
      position.activatingDelay = delay;
      commitPosition(position, market, before, event);
      market.save();
      e.market = market.id;
      e.position = position.id;
    }
  }
  e.save();
}

export function handleControllerCollateralActivating(event: CollateralActivating): void {
  let p = event.params.position;
  handleActivation(event, "ACTIVATING", event.params.borrower, event.params.amount, p.dust, p.activating, p.activatingStart, p.activatingDelay);
}

export function handleControllerCollateralActivated(event: CollateralActivated): void {
  let p = event.params.position;
  handleActivation(event, "ACTIVATED", event.params.borrower, event.params.amount, p.dust, p.activating, p.activatingStart, p.activatingDelay);
}

export function handleControllerCollateralDrained(event: CollateralDrained): void {
  let p = event.params.position;
  handleActivation(event, "DRAINED", event.params.borrower, event.params.amount, p.dust, p.activating, p.activatingStart, p.activatingDelay);
}

export function handleControllerCollateralDusted(event: CollateralDusted): void {
  let p = event.params.position;
  handleActivation(event, "DUSTED", event.params.borrower, event.params.amount, p.dust, p.activating, p.activatingStart, p.activatingDelay);
}

export function handleControllerCollateralActivationConfigSet(event: CollateralActivationConfigSet): void {
  let c = getOrCreateController(event.address);
  let cfg = event.params.config;
  c.minActivationDelay = cfg.minActivationDelay;
  c.maxActivationDelay = cfg.maxActivationDelay;
  c.maxDelayInflow = cfg.maxDelayInflow;
  c.minDepositAmount = cfg.minDepositAmount;
  c.activatingLockDuration = cfg.activatingLockDuration;
  c.minActivationAmount = cfg.minActivationAmount;
  c.maxGuardiansQuorumDelay = cfg.maxGuardiansQuorumDelay;
  c.delayPerStrike = cfg.delayPerStrike;
  c.delayPerSuspect = cfg.delayPerSuspect;
  c.save();
  controllerEvent(event, "ACTIVATION_CONFIG_SET", null, null, false, false);
}

export function handleControllerSettlementConfigSet(event: SettlementConfigSet): void {
  let c = getOrCreateController(event.address);
  let cfg = event.params.config;
  c.sliceFloorBps = cfg.sliceFloorBps;
  c.sliceFloorAssets = cfg.sliceFloorAssets;
  c.fullCutBelowCollateral = cfg.fullCutBelowCollateral;
  c.ltvStepBps = cfg.ltvStepBps;
  c.save();
  controllerEvent(event, "SETTLEMENT_CONFIG_SET", null, null, false, false);
}

export function handleControllerSettlementLtvSet(event: SettlementLtvSet): void {
  let c = getOrCreateController(event.address);
  if (c.market !== null) {
    let market = Market.load(c.market!);
    if (market != null) {
      let position = getOrCreatePosition(market, event.params.borrower, event);
      let before = new PositionFlags(position);
      position.settlementLtv = event.params.ltv;
      commitPosition(position, market, before, event);
      market.save();
    }
  }
  controllerEvent(event, "SETTLEMENT_LTV_SET", event.params.borrower, event.params.ltv, false, false);
}

export function handleControllerSupplyCapSet(event: SupplyCapSet): void {
  let c = getOrCreateController(event.address);
  c.supplyCap = event.params.cap;
  c.save();
  if (c.market !== null) {
    let market = Market.load(c.market!);
    if (market != null) {
      market.supplyCap = event.params.cap;
      market.save();
    }
  }
  controllerEvent(event, "SUPPLY_CAP_SET", event.params.account, event.params.cap, false, false);
}

export function handleControllerFrozenSet(event: FrozenSet): void {
  let c = getOrCreateController(event.address);
  c.frozen = event.params.frozen;
  c.save();
  controllerEvent(event, "FROZEN_SET", event.params.account, null, event.params.frozen, true);
}

export function handleControllerPaused(event: Paused): void {
  let c = getOrCreateController(event.address);
  c.paused = true;
  c.lastPauseDuration = event.params.duration;
  c.lastPausedAt = event.block.timestamp;
  c.save();
  controllerEvent(event, "PAUSED", null, event.params.duration, true, true);
}

export function handleControllerResumed(event: Resumed): void {
  let c = getOrCreateController(event.address);
  c.paused = false;
  c.lastResumedAt = event.block.timestamp;
  c.save();
  controllerEvent(event, "RESUMED", null, null, false, true);
}

export function handleControllerInstantActivationSet(event: InstantActivationSet): void {
  let id = event.address.concat(event.params.caller);
  let a = InstantActivator.load(id);
  if (a == null) {
    a = new InstantActivator(id);
    a.controller = event.address;
    a.caller = event.params.caller;
  }
  a.enabled = event.params.enabled;
  a.updatedAt = event.block.timestamp;
  a.save();
  getOrCreateController(event.address).save();
  controllerEvent(event, "INSTANT_ACTIVATION_SET", event.params.caller, null, event.params.enabled, true);
}

export function handleControllerGuardianSignalsSet(event: GuardianSignalsSet): void {
  let c = getOrCreateController(event.address);
  c.guardianSignals = event.params.guardianSignals;
  c.save();
  controllerEvent(event, "GUARDIAN_SIGNALS_SET", event.params.guardianSignals, null, false, false);
}

export function roleChange(event: ethereum.Event, role: Bytes, account: Bytes, sender: Bytes, granted: boolean): void {
  let e = new RoleChange(eventId(event));
  e.contract = event.address;
  e.role = role;
  e.account = account;
  e.sender = sender;
  e.granted = granted;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.save();
}

export function handleControllerRoleGranted(event: RoleGranted): void {
  roleChange(event, event.params.role, event.params.account, event.params.sender, true);
}

export function handleControllerRoleRevoked(event: RoleRevoked): void {
  roleChange(event, event.params.role, event.params.account, event.params.sender, false);
}
