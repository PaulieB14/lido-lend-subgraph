import { Address, BigDecimal, BigInt, Bytes, ethereum } from "@graphprotocol/graph-ts";
import {
  Deposit, FallbackExit, Settled, Transfer, Withdraw,
} from "../generated/LidoLendERC4626/LidoLendERC4626";
import { ERC20 } from "../generated/LidoLendERC4626/ERC20";
import {
  Market, Position, Vault, VaultDailySnapshot, VaultDeposit, VaultHolder, VaultSettlement, VaultWithdraw,
} from "../generated/schema";
import { marketVault, vaultMarket, ZERO, ZERO_BD } from "./constants";
import { dayIndex, eventId, isDust, safeDiv, toAssetsDown } from "./helpers";
import { positionId } from "./market";

const ADDRESS_ZERO = Address.zero();

function getOrCreateVault(address: Address): Vault {
  let v = Vault.load(address);
  if (v == null) {
    v = new Vault(address);
    v.market = vaultMarket(address);
    let erc20 = ERC20.bind(address);
    let name = erc20.try_name();
    let symbol = erc20.try_symbol();
    v.name = name.reverted ? "" : name.value;
    v.symbol = symbol.reverted ? "" : symbol.value;
    v.asset = Bytes.empty();
    v.totalSupply = ZERO;
    v.totalAssets = ZERO;
    v.sharePrice = BigDecimal.fromString("1");
    v.holderCount = 0;
    v.depositCount = 0;
    v.withdrawCount = 0;
    v.settleCount = 0;
    v.fallbackExitCount = 0;
    v.cumulativeDeposited = ZERO;
    v.cumulativeWithdrawn = ZERO;
    v.cumulativeSettledShares = ZERO;
    v.cumulativeCollateralPaidOut = ZERO;
  }
  return v;
}

/**
 * totalAssets = vault's core supply shares at the market's last-known totals (no eth_call).
 * Vault events always follow the matching core Supply/Withdraw/Settle in the same tx.
 */
function refreshVault(v: Vault, loaded: Market | null = null): void {
  let market = loaded != null ? loaded : Market.load(v.market);
  if (market != null) {
    v.asset = market.loanToken;
    let pos = Position.load(positionId(market.id, v.id));
    v.totalAssets = pos == null ? ZERO : toAssetsDown(pos.supplyShares, market.totalSupplyAssets, market.totalSupplyShares);
  }
  v.sharePrice = v.totalSupply.isZero() ? BigDecimal.fromString("1") : safeDiv(v.totalAssets.toBigDecimal(), v.totalSupply.toBigDecimal());
}

function commitVault(v: Vault, event: ethereum.Event, deposited: BigInt, withdrawn: BigInt, settledShares: BigInt, market: Market | null = null): void {
  refreshVault(v, market);
  v.save();
  let day = dayIndex(event.block.timestamp);
  let id = v.id.concatI32(day);
  let s = VaultDailySnapshot.load(id);
  if (s == null) {
    s = new VaultDailySnapshot(id);
    s.vault = v.id;
    s.day = day;
    s.date = day * 86400;
    s.dailyDeposited = ZERO;
    s.dailyWithdrawn = ZERO;
    s.dailySettledShares = ZERO;
  }
  s.totalAssets = v.totalAssets;
  s.totalSupply = v.totalSupply;
  s.sharePrice = v.sharePrice;
  s.dailyDeposited = s.dailyDeposited.plus(deposited);
  s.dailyWithdrawn = s.dailyWithdrawn.plus(withdrawn);
  s.dailySettledShares = s.dailySettledShares.plus(settledShares);
  s.lastBlock = event.block.number;
  s.save();
}

function updateHolder(v: Vault, account: Address, delta: BigInt): void {
  if (account.equals(ADDRESS_ZERO)) return;
  let id = v.id.concat(account);
  let h = VaultHolder.load(id);
  if (h == null) {
    h = new VaultHolder(id);
    h.vault = v.id;
    h.account = account;
    h.balance = ZERO;
  }
  let wasZero = h.balance.isZero();
  h.balance = h.balance.plus(delta);
  let isZero = h.balance.isZero();
  if (wasZero && !isZero) v.holderCount = v.holderCount + 1;
  if (!wasZero && isZero) v.holderCount = v.holderCount - 1;
  h.save();
}

export function handleVaultTransfer(event: Transfer): void {
  let v = getOrCreateVault(event.address);
  let from = event.params.from;
  let to = event.params.to;
  let value = event.params.value;
  if (from.equals(ADDRESS_ZERO)) v.totalSupply = v.totalSupply.plus(value);
  if (to.equals(ADDRESS_ZERO)) v.totalSupply = v.totalSupply.minus(value);
  updateHolder(v, from, value.neg());
  updateHolder(v, to, value);
  v.save();
}

export function handleVaultDeposit(event: Deposit): void {
  let v = getOrCreateVault(event.address);
  v.depositCount = v.depositCount + 1;
  v.cumulativeDeposited = v.cumulativeDeposited.plus(event.params.assets);
  commitVault(v, event, event.params.assets, ZERO, ZERO);
  let e = new VaultDeposit(eventId(event));
  e.vault = v.id;
  e.sender = event.params.sender;
  e.owner = event.params.owner;
  e.assets = event.params.assets;
  e.shares = event.params.shares;
  e.isDust = isDust(event.params.assets, 18);
  e.sharePrice = v.sharePrice;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

export function handleVaultWithdraw(event: Withdraw): void {
  let v = getOrCreateVault(event.address);
  v.withdrawCount = v.withdrawCount + 1;
  v.cumulativeWithdrawn = v.cumulativeWithdrawn.plus(event.params.assets);
  commitVault(v, event, ZERO, event.params.assets, ZERO);
  let e = new VaultWithdraw(eventId(event));
  e.vault = v.id;
  e.sender = event.params.sender;
  e.receiver = event.params.receiver;
  e.owner = event.params.owner;
  e.assets = event.params.assets;
  e.shares = event.params.shares;
  e.isDust = isDust(event.params.assets, 18);
  e.sharePrice = v.sharePrice;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

export function handleVaultSettled(event: Settled): void {
  let v = getOrCreateVault(event.address);
  v.settleCount = v.settleCount + 1;
  v.cumulativeSettledShares = v.cumulativeSettledShares.plus(event.params.sharesBurned);
  v.cumulativeCollateralPaidOut = v.cumulativeCollateralPaidOut.plus(event.params.collateralSeized);
  commitVault(v, event, ZERO, ZERO, event.params.sharesBurned);
  let e = new VaultSettlement(eventId(event));
  e.vault = v.id;
  e.kind = "SETTLED";
  e.isFallbackExit = false;
  e.caller = event.params.caller;
  e.owner = event.params.owner;
  e.receiver = event.params.receiver;
  e.sharesBurned = event.params.sharesBurned;
  e.collateralSeized = event.params.collateralSeized;
  e.debtCanceled = event.params.debtCanceled;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

export function handleVaultFallbackExit(event: FallbackExit): void {
  let v = getOrCreateVault(event.address);
  v.fallbackExitCount = v.fallbackExitCount + 1;
  v.cumulativeSettledShares = v.cumulativeSettledShares.plus(event.params.sharesSettled);
  v.cumulativeCollateralPaidOut = v.cumulativeCollateralPaidOut.plus(event.params.collateralSeized);
  commitVault(v, event, ZERO, ZERO, event.params.sharesSettled);
  let e = new VaultSettlement(eventId(event));
  e.vault = v.id;
  e.kind = "FALLBACK_EXIT";
  e.isFallbackExit = true;
  e.caller = event.params.caller;
  e.owner = event.params.owner;
  e.receiver = event.params.receiver;
  e.sharesBurned = event.params.sharesBurned;
  e.sharesSettled = event.params.sharesSettled;
  e.assetsWithdrawn = event.params.assetsWithdrawn;
  e.collateralSeized = event.params.collateralSeized;
  e.debtCanceled = event.params.debtCanceled;
  e.blockNumber = event.block.number;
  e.timestamp = event.block.timestamp;
  e.transactionHash = event.transaction.hash;
  e.logIndex = event.logIndex;
  e.save();
}

/**
 * Called from core handlers after the market changed (accrual, or a vault-owned supply/withdraw/settle):
 * keeps vault totalAssets/sharePrice current even when the vault moves funds without emitting ERC4626 events
 * (e.g. idle-dust re-supplies) and as interest accrues. Only loads when the market has a vault.
 */
export function syncVault(market: Market, event: ethereum.Event): void {
  let vaultId = marketVault(market.id);
  if (vaultId.length == 0) return;
  let v = Vault.load(vaultId);
  if (v == null) return;
  commitVault(v, event, ZERO, ZERO, ZERO, market);
}
