import { Bytes } from "@graphprotocol/graph-ts";
import {
  HeartbeatUpdated as HeartbeatUpdatedEvent, PauserSet as PauserSetEvent, PauseTriggered as PauseTriggeredEvent,
} from "../generated/CircuitBreaker/CircuitBreaker";
import { Pauser, PauseTrigger } from "../generated/schema";
import { eventId } from "./helpers";

function getOrCreatePauser(id: Bytes): Pauser {
  let p = Pauser.load(id);
  if (p == null) {
    p = new Pauser(id);
    p.pauseCount = 0;
  }
  return p;
}

export function handlePauserSet(event: PauserSetEvent): void {
  let p = getOrCreatePauser(event.params.newPauser);
  p.pausable = event.params.pausable;
  p.save();
}

export function handleHeartbeatUpdated(event: HeartbeatUpdatedEvent): void {
  let p = getOrCreatePauser(event.params.pauser);
  p.heartbeatExpiry = event.params.newHeartbeatExpiry;
  p.save();
}

export function handlePauseTriggered(event: PauseTriggeredEvent): void {
  let p = getOrCreatePauser(event.params.pauser);
  p.pausable = event.params.pausable;
  p.pauseCount = p.pauseCount + 1;
  p.save();
  let e = new PauseTrigger(eventId(event));
  e.pausable = event.params.pausable;
  e.pauser = event.params.pauser;
  e.pauseDuration = event.params.pauseDuration;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.save();
}
