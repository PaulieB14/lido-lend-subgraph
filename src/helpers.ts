import { BigDecimal, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import {
  CURVE_STEEPNESS, ONE, SECONDS_PER_DAY, SECONDS_PER_YEAR, TARGET_UTILIZATION, VIRTUAL_ASSETS, VIRTUAL_SHARES,
  WAD, WAD_BD, ZERO, ZERO_BD,
} from "./constants";

export function eventId(event: ethereum.Event): Bytes {
  return event.transaction.hash.concatI32(event.logIndex.toI32());
}

export function dayIndex(timestamp: BigInt): i32 {
  return timestamp.toI32() / SECONDS_PER_DAY;
}

export function exp10(decimals: i32): BigDecimal {
  return BigInt.fromI32(10).pow(<u8>decimals).toBigDecimal();
}

export function toDecimal(value: BigInt, decimals: i32): BigDecimal {
  return value.toBigDecimal().div(exp10(decimals));
}

export function wadToDecimal(value: BigInt): BigDecimal {
  return value.toBigDecimal().div(WAD_BD);
}

export function safeDiv(a: BigDecimal, b: BigDecimal): BigDecimal {
  if (b.equals(ZERO_BD)) return ZERO_BD;
  return a.div(b);
}

export function min(a: BigInt, b: BigInt): BigInt {
  return a.lt(b) ? a : b;
}

export function zeroFloorSub(a: BigInt, b: BigInt): BigInt {
  return a.gt(b) ? a.minus(b) : ZERO;
}

export function mulDivDown(x: BigInt, y: BigInt, d: BigInt): BigInt {
  return x.times(y).div(d);
}

export function mulDivUp(x: BigInt, y: BigInt, d: BigInt): BigInt {
  return x.times(y).plus(d.minus(ONE)).div(d);
}

// Morpho SharesMathLib (virtual shares 1e6, virtual assets 1)
export function toAssetsDown(shares: BigInt, totalAssets: BigInt, totalShares: BigInt): BigInt {
  return mulDivDown(shares, totalAssets.plus(VIRTUAL_ASSETS), totalShares.plus(VIRTUAL_SHARES));
}

export function toAssetsUp(shares: BigInt, totalAssets: BigInt, totalShares: BigInt): BigInt {
  return mulDivUp(shares, totalAssets.plus(VIRTUAL_ASSETS), totalShares.plus(VIRTUAL_SHARES));
}

export function toSharesDown(assets: BigInt, totalAssets: BigInt, totalShares: BigInt): BigInt {
  return mulDivDown(assets, totalShares.plus(VIRTUAL_SHARES), totalAssets.plus(VIRTUAL_ASSETS));
}

// Morpho MathLib.wTaylorCompounded: e^(x*n) - 1 to 3rd order, WAD
export function wTaylorCompounded(x: BigInt, n: BigInt): BigInt {
  let firstTerm = x.times(n);
  let secondTerm = mulDivDown(firstTerm, firstTerm, WAD.times(BigInt.fromI32(2)));
  let thirdTerm = mulDivDown(secondTerm, firstTerm, WAD.times(BigInt.fromI32(3)));
  return firstTerm.plus(secondTerm).plus(thirdTerm);
}

export function ratePerSecondToAPR(rate: BigInt): BigDecimal {
  return wadToDecimal(rate.times(SECONDS_PER_YEAR));
}

export function ratePerSecondToAPY(rate: BigInt): BigDecimal {
  return wadToDecimal(wTaylorCompounded(rate, SECONDS_PER_YEAR));
}

/**
 * AdaptiveCurveIrm curve evaluated at `utilization` for a given rateAtTarget (both WAD).
 * err = (u - target) / (u > target ? 1 - target : target);
 * coeff = err < 0 ? 1 - 1/C : C - 1;  rate = (coeff * err + 1) * rateAtTarget
 */
export function adaptiveCurveRate(rateAtTarget: BigInt, utilization: BigInt): BigInt {
  let errNormFactor = utilization.gt(TARGET_UTILIZATION) ? WAD.minus(TARGET_UTILIZATION) : TARGET_UTILIZATION;
  // signed WAD math (BigInt is arbitrary precision & signed; division truncates toward zero like Solidity)
  let err = utilization.minus(TARGET_UTILIZATION).times(WAD).div(errNormFactor);
  let coeff = err.lt(ZERO) ? WAD.minus(WAD.times(WAD).div(CURVE_STEEPNESS)) : CURVE_STEEPNESS.minus(WAD);
  let factor = coeff.times(err).div(WAD).plus(WAD);
  return factor.times(rateAtTarget).div(WAD);
}

export function isDust(assets: BigInt, decimals: i32): boolean {
  // < 0.01 token
  let threshold = decimals >= 2 ? BigInt.fromI32(10).pow(<u8>(decimals - 2)) : ONE;
  return assets.lt(threshold);
}
