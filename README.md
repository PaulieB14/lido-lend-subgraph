# Lido Lend Subgraph

[The Graph](https://thegraph.com) subgraph for **[Lido Lend](https://docs.lido.fi/lend/)** on Ethereum mainnet.
Lido Lend is a fork of Morpho Blue. It adds per-market controllers (collateral activation, supply caps, pause and freeze), guardian signals, an ERC-4626 lender vault and **`settle`**, a lender-exit primitive that cancels a borrower's debt against a lender's supply at the oracle price.

The subgraph indexes all of it. That covers markets, positions with LTV and health factor, every core action, settlements, interest accrual and IRM rate updates. It also covers controller policy, the guardian committee (heartbeats aggregated, not stored one by one), the circuit breaker and the vault share price. On top of that you get daily snapshots and hourly/daily **timeseries aggregations**.

## Contracts (Ethereum mainnet)

| Data source | Address | Start block |
| --- | --- | --- |
| LidoLend core (proxy) | `0x026a770badc7126c7252Ef8d407E5b9C56147491` | 26291294 (proxy deploy) |
| IrmRouter | `0x81B7cC9523B30429110282d90db2fa90ff443d91` | 26291294 |
| AdaptiveCurveIrm | `0xf6f1565F4fD3d29E6bDAb86764A50BCde381422f` | 26291294 |
| LidoLendMarketController (WETH/wstETH) | `0xCF1B266d320CA9c0d4e13eF2C46465962F040e88` | 26406479 (deploy) |
| GuardianSignals | `0xc8a8CBBF4c55980F85332fD8470DF0fC52d690aC` | 26406479 (deploy) |
| LidoLendERC4626 vault `lendWETHwstETH` | `0xd8765FA896be3D30A49B9a7d95453E34E2c7A056` | 26406479 (deploy) |
| CircuitBreaker | `0xd0A81A130a303237d338A0b5835edcB011Ab3afd` | 26527199 (first event) |

The WETH/wstETH market id is `0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29`. It was created at block 26527199 (2026-11-30, 4:29 AM ET) with 98% LLTV and a 10% fee. Its oracle is WstEthRateOracle `0x20a0…b151`.

ABIs are the verified implementation ABIs: Sourcify for the core, vault, guardian, IRMs and circuit breaker, and Blockscout for the controller.
The controller, guardian and vault are static data sources because they emit their configuration at initialisation, before the core binds them to a market. A dynamic template created from `SetMarketController` would miss that configuration.

## Entities

**Core state**
- `Protocol`: owner, fee recipient, enabled IRMs and LLTVs, counters.
- `Token`
- `Market`
  - Params, fee, controller, settlement flag.
  - Totals in assets and shares, as raw values and decimals.
  - Utilization, rates (instant borrow rate, APR/APY, supply APY, rateAtTarget), oracle price, collateral value, supply cap.
  - Cumulative volumes and counters.
- `MarketIrm`: router → AdaptiveCurveIrm model and config.
- `Account`
- `Position`
  - Supply and borrow shares, collateral.
  - Derived assets, LTV, health factor and liquidation price drop.
  - Lido controller buckets: activating, dust and active collateral, plus the personal settlement LTV.
  - Guardian state: suspect count, strikes, banned.

**Immutable events** (id = `txHash ++ logIndex`)
- Lending: `Supply`, `Withdraw`, `Borrow`, `Repay`, `SupplyCollateral`, `WithdrawCollateral`, `Liquidation`, `Settlement`
- Rates and loans: `InterestAccrual`, `RateUpdate`, `FlashLoan`
- Admin: `AuthorizationChange`, `AdminEvent`
- Controller and committee: `ControllerEvent`, `CollateralActivationEvent`, `RoleChange`, `GuardianSignal`, `PauseTrigger`
- Vault: `VaultDeposit`, `VaultWithdraw`, `VaultSettlement`

**Snapshots and timeseries**
- `MarketDailySnapshot`: end-of-day state plus daily flows. `daily*` BigInts are raw wei; `*BD` fields are token units. The oracle is refreshed on every market event.
- `MarketDataPoint` (`@entity(timeseries: true)`) → `MarketStats` (`@aggregation(intervals: ["hour","day"])`): summed volumes in token units, last state, min/max borrow APY. Timestamps are microseconds. `collateralWithdrawn` is voluntary withdrawals only.
- `VaultDailySnapshot`, `GuardianDailyStat`: heartbeats, frontier advances, signals, max heartbeat gap.

**Periphery**
- `Controller` (supply cap, freeze/pause, settlement and activation configs) and `InstantActivator`
- `GuardianRegistry` (the GuardianSignals contract: quorum, suspect window, frontier, heartbeat counters) and `Guardian`
- `Vault` (totalSupply, totalAssets, share price, holders) and `VaultHolder`
- `Pauser`

## Example queries

Market state and rates:
```graphql
{
  markets {
    id loanToken { symbol } collateralToken { symbol }
    totalSupply totalBorrow totalCollateralBD utilization
    borrowAPY supplyAPY rateAtTargetAPR
    supplyCap oraclePriceBD totalCollateralValue
    activeSupplierCount activeBorrowerCount settlementEnabled
    controller { frozen paused minActivationDelay delayPerStrike }
  }
}
```

Riskiest borrowers (health as of each position's last update):
```graphql
{
  positions(where: { borrowShares_gt: "0" }, orderBy: healthFactor, orderDirection: asc, first: 20) {
    account { id } collateralBD activeCollateral activatingCollateral borrow ltv healthFactor liquidationPriceDrop
    strikes suspectCount banned settlementLtv
  }
}
```

Settlements (lender exits) and liquidations:
```graphql
{
  settlements(orderBy: timestamp, orderDirection: desc) {
    timestamp lender { id } borrower { id } receiver debtCanceled collateralSeized impliedPrice transactionHash
  }
  liquidations(orderBy: timestamp, orderDirection: desc) { timestamp borrower { id } repaid seized badDebt }
}
```

Daily rates and volumes (timeseries aggregation):
```graphql
{
  marketStats(interval: "day", where: { market: "0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29" }, first: 30) {
    timestamp borrowAPY minBorrowAPY maxBorrowAPY supplyAPY utilization totalSupply totalBorrow
    supplied withdrawn borrowed repaid interest settledDebt
  }
}
```

Rate history from the IRM:
```graphql
{ rateUpdates(orderBy: timestamp, orderDirection: desc, first: 100) { timestamp avgBorrowAPR rateAtTargetAPR } }
```

Vault share price, guardian liveness, and guardian signal events:
```graphql
{
  vaults { symbol totalAssets totalSupply sharePrice holderCount settleCount fallbackExitCount
    dailySnapshots(orderBy: day) { date sharePrice totalAssets } }
  guardianRegistries { quorum lastHeartbeatAt heartbeatCount
    guardians { id active delegate lastHeartbeatAt }
    dailyStats(orderBy: day, orderDirection: desc, first: 7) { date heartbeats maxHeartbeatGap signals } }
  guardianSignals(first: 20, orderBy: timestamp, orderDirection: desc) { type account strikes timestamp }
}
```

`vaultSettlements` stores both `settle()` and `fallbackExit()`. A `FALLBACK_EXIT` row increments `fallbackExitCount` and does not increment `settleCount`. Filter with `kind` or `isFallbackExit`:
```graphql
{ vaultSettlements(where: { isFallbackExit: false }) { kind sharesBurned debtCanceled } }
```

Daily snapshot flows in token units (the `BigInt` `daily*` fields are raw wei):
```graphql
{ marketDailySnapshots(first: 7, orderBy: day, orderDirection: desc) {
  date dailySupplied dailySuppliedBD dailyCollateralWithdrawn dailyCollateralWithdrawnBD dailySettledCollateralBD
} }
```

## Design notes and gotchas

- **Morpho math.** Supply assets use `toAssetsDown` and debt uses `toAssetsUp`, with 1e6 virtual shares and 1 virtual asset. Repay, liquidation and settlement floor `totalBorrowAssets` at zero, like the core. The settle state transition follows the [Lido Lend spec](https://github.com/lidofinance/lend/blob/main/SPECIFICATION.md#settlement), including the one-wei overshoot.
- **Collateral volumes are split.** `cumulativeCollateralWithdrawn`, `dailyCollateralWithdrawn` and `MarketStats.collateralWithdrawn` are voluntary `WithdrawCollateral` only. Collateral seized in `settle` is `cumulativeSettledCollateral` / `settledCollateral`. Collateral seized in `liquidate` is `cumulativeLiquidatedCollateral` / `liquidatedCollateral`. Conservation: `totalCollateral = deposited − withdrawn − settled − liquidated`.
- **Units.** `MarketDailySnapshot` `daily*` `BigInt` fields are raw base units (wei). The `*BD` twins, `MarketDataPoint` and `MarketStats` volumes are token units. `MarketStats.timestamp` and `MarketDataPoint.timestamp` are **microseconds** since the Unix epoch (`block.timestamp * 1_000_000`). Every other timestamp in the schema is seconds.
- **Guardian registry name.** The contract entity is `GuardianRegistry`. The root field `guardianSignals` is the `GuardianSignal` event list (`type`, account, strikes). Heartbeats are not stored as events.
- **Vault exits.** `VaultSettlement.kind` is `SETTLED` or `FALLBACK_EXIT`. `Vault.settleCount` counts `settle()` only. `fallbackExitCount` counts `fallbackExit()`. Querying `vaultSettlements` without a filter returns both.
- **Guardian heartbeats** fire about once an hour. Mainnet showed 260 heartbeats in about 4.4 days, roughly 24 a day, not once a minute. They are not stored individually. They update `GuardianRegistry`, `Guardian` and `GuardianDailyStat` (count and max gap).
- **Vault dust.** The vault makes many tiny (< 0.01 WETH) re-supplies and withdrawals. They are stored with `isDust: true`, so you can filter them. The vault's totalAssets and share price are derived from its core supply position, with no calls. They are re-synced on every vault-related core event and accrual.
- **Vault → market binding** is a constant in `src/constants.ts`, because there is no on-chain link event. When Lido launches new markets, add their controller, vault and IRM as data sources and extend `vaultMarket`/`marketVault`.
- `indexerHints.prune: auto` is set. Every event entity is immutable with Bytes ids, and reverse relations use `@derivedFrom`. `Market` exposes its supplies, borrows, repays, withdrawals, collateral events, accruals and admin events that way.

## Staleness

Derived values are exact at the last event that wrote them. There is no block handler.

- **Market totals** move only when the core accrues, which is on interaction. `market()` storage matches the subgraph at the indexed block. Pending interest is not applied until the next interaction, on chain or here.
- **`Market.borrowRate`** is the AdaptiveCurve curve (steepness 4, target utilisation 90%) at `rateAtTarget` and the post-event utilisation, using the same integer math as the contract. AdaptiveCurveIrm then keeps moving `rateAtTarget` with time (`ADJUSTMENT_SPEED` times the utilisation error times seconds since `lastUpdate`). `borrowRateView` reflects that drift; this field does not, until the next `BorrowRateUpdate`. A live check saw the stored rate about 1.05% above `borrowRateView`. Use `lastUpdate` as the freshness timestamp, or `eth_call` `borrowRateView`. The IrmRouter has no `rateAtTarget()`; the value here comes from `BorrowRateUpdate` on the model.
- **`oraclePrice`** is an `eth_call` on every market-changing event. It used to be once per UTC day. It is still stale between events. Token metadata and the vault name are read once at creation.
- **`Position.supplyAssets` and `borrowAssets`** convert shares at the market totals from the last time that position was touched (`lastUpdatedTimestamp`). Interest since then is missing. `AccrueInterest` rewrites the fee-recipient position only. LTV and health factor use those assets and the oracle price from that update.

## On-chain check

`scripts/verify-rpc.mjs` compares the subgraph to Ethereum at the indexed head and at a historic block (`block: { number: N }` on the query, the same number on `eth_call`). It checks `market()`, every indexed position via `position()` and `positionOf()`, vault `totalAssets` and `totalSupply`, and `borrowRateView`. Borrow-rate drift is printed and does not fail the run.

```bash
# Public RPC is the default. The gateway URL or the API key is required.
# Neither value is printed.
GRAPH_API_KEY=... node scripts/verify-rpc.mjs
# or
GRAPH_GATEWAY_URL="https://gateway.thegraph.com/api/<key>/subgraphs/id/CYN2yvoiGyJjCrJV3EgTVtWK58MZ31rYhxojeYtdXoYR" \
  HISTORIC_BLOCK=26557006 \
  node scripts/verify-rpc.mjs
```

Set `ETHERSCAN_API_KEY` to also count logs through Etherscan API v2 (`chainid=1`) and spot-check those transaction hashes in the subgraph. Leave it unset to stay on public RPC state checks only. `ETHEREUM_RPC_URL` overrides the public RPC list (comma-separated).

## Discoverability

`subgraph.yaml` carries `description` and `repository`. Explorer keyword search and `get_schema_by_subgraph_id` do not read this GitHub repo. They read the published network subgraph. A Studio deployment can be queried with a gateway key and still return "Schema not found", and a search for "lido lend" stays empty, until a version is published and indexed. After `graph publish`, set the Studio display name to `Lido Lend`, mention Ethereum mainnet in the Studio description, and add the docs site. Signal the subgraph if no indexer has it yet.

## Verification

- **Unit tests (Matchstick 0.6.0): 31 tests passing.** They call all 62 handlers and check supply, withdraw, borrow and repay; collateral conservation and the cumulative totals; accrual with fee shares; AdaptiveCurve rate math; liquidation with bad debt; settlement, including the overshoot floor and seized collateral kept out of `collateralWithdrawn`; the controller activation lifecycle; guardian aggregation and signals on `GuardianRegistry`; vault share price, `SETTLED` vs `FALLBACK_EXIT`; and the circuit breaker.
- **Mainnet replay test (`tests/replay.test.ts`).** It is generated by `scripts/gen_replay_test.py` from every real log of the seven contracts between block 26291294 and block 26557006: 775 logs, 748 with handlers. After the replay it asserts that the market totals (`totalSupplyAssets/Shares`, `totalBorrowAssets/Shares`, `lastUpdate`, `fee`) and **all 18 positions** (supply shares, borrow shares, collateral, controller activating buckets) **equal the live `market()`, `position()` and `positionOf()` eth_calls at that block, exactly to the wei**. It also checks the vault share supply and the heartbeat count.
- Matchstick 0.6 cannot store the `Timestamp` value kind, so tests call `disableTimeseries()`. Production always writes `MarketDataPoint`. The daily snapshot `*BD` fields are the same token-unit numbers the datapoints would store.

```bash
npm install
npm run codegen && npm run build
graph test            # or: ./tools/matchstick-binary-linux-22 (matchstick binary 0.6.0)
# refresh the replay fixture
python scripts/fetch_logs.py && python scripts/live_state.py && python scripts/gen_replay_test.py
# compare a deployment to mainnet (needs a gateway key; Etherscan key is optional)
GRAPH_API_KEY=... node scripts/verify-rpc.mjs
```

## Deploy

Do not graft this version onto `QmcmEEGi4VHxspnza8BTESfUUGMaJCSJ7PHHHuiPow78Uh`. `GuardianSignals` was renamed to `GuardianRegistry`, seized collateral was removed from the withdrawal totals, and new required fields were added. A graft would leave the registry empty and would mix the old and new meanings of `collateralWithdrawn` across the graft block. The indexed range starts at block 26291294, with the market created at block 26527199 (2026-11-30), so a full resync is a short one.

```bash
graph auth <DEPLOY_KEY>
graph codegen && graph build
graph deploy lido-lend --version-label v0.2.0
# After the full sync finishes and scripts/verify-rpc.mjs passes:
graph publish lido-lend --version-label v0.2.0
```

In Subgraph Studio, set the display name to `Lido Lend` and describe it as the Ethereum mainnet WETH/wstETH market before publishing. That is what Explorer search indexes.

Built by [Graphtronauts](https://github.com/PaulieB14).
