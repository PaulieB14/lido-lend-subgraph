import { Address, BigDecimal, BigInt, Bytes } from "@graphprotocol/graph-ts";

export const ZERO = BigInt.zero();
export const ONE = BigInt.fromI32(1);
export const WAD = BigInt.fromString("1000000000000000000");
export const ORACLE_PRICE_SCALE = BigInt.fromString("1000000000000000000000000000000000000"); // 1e36
export const VIRTUAL_SHARES = BigInt.fromI32(1000000); // 1e6
export const VIRTUAL_ASSETS = ONE;
export const SECONDS_PER_YEAR = BigInt.fromI32(31536000);
export const SECONDS_PER_DAY: i32 = 86400;
export const ZERO_BD = BigDecimal.zero();
export const ONE_BD = BigDecimal.fromString("1");
export const WAD_BD = WAD.toBigDecimal();

// AdaptiveCurveIrm curve parameters (Morpho defaults; matched against live rates on mainnet)
export const CURVE_STEEPNESS = BigInt.fromString("4000000000000000000"); // 4 WAD
export const TARGET_UTILIZATION = BigInt.fromString("900000000000000000"); // 0.9 WAD

export const CORE_ADDRESS = Address.fromString("0x026a770badc7126c7252ef8d407e5b9c56147491");

// The ERC4626 vault has no on-chain link event to its market, so the binding is a constant.
// Add new vault -> market pairs here when Lido lists more markets.
export function vaultMarket(vault: Address): Bytes {
  // lendWETHwstETH -> WETH/wstETH market
  if (vault.equals(Address.fromString("0xd8765fa896be3d30a49b9a7d95453e34e2c7a056"))) {
    return Bytes.fromHexString("0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29");
  }
  return Bytes.empty();
}

export function marketVault(marketId: Bytes): Bytes {
  if (marketId.equals(Bytes.fromHexString("0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29"))) {
    return Bytes.fromHexString("0xd8765fa896be3d30a49b9a7d95453e34e2c7a056");
  }
  return Bytes.empty();
}
