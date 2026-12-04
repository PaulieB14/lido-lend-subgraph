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
- `MarketDailySnapshot`: end-of-day state plus daily flows. The oracle is read once per market per day.
- `MarketDataPoint` (`@entity(timeseries: true)`) → `MarketStats` (`@aggregation(intervals: ["hour","day"])`): summed volumes, last state, min/max borrow APY.
- `VaultDailySnapshot`, `GuardianDailyStat`: heartbeats, frontier advances, signals, max heartbeat gap.

**Periphery**
- `Controller` (supply cap, freeze/pause, settlement and activation configs) and `InstantActivator`
- `GuardianSignals` (quorum, suspect window, frontier, heartbeat counters) and `Guardian`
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

Vault share price and guardian liveness:
```graphql
{
  vaults { symbol totalAssets totalSupply sharePrice holderCount dailySnapshots(orderBy: day) { date sharePrice totalAssets } }
  guardianSignals_collection { quorum lastHeartbeatAt heartbeatCount guardians { id active delegate lastHeartbeatAt }
    dailyStats(orderBy: day, orderDirection: desc, first: 7) { date heartbeats maxHeartbeatGap signals } }
}
```

## Design notes and gotchas

- **Morpho math.** Supply assets use `toAssetsDown` and debt uses `toAssetsUp`, with 1e6 virtual shares and 1 virtual asset. Repay, liquidation and settlement floor `totalBorrowAssets` at zero, like the core. The settle state transition follows the [LidoLend spec](https://github.com/lidofinance/lend/blob/main/SPECIFICATION.md#settlement), including the one-wei overshoot.
- **Totals go stale between interactions.** Morpho only accrues interest on interactions, so `Market` totals, `Position.borrowAssets`, LTV and health are exact as of the last event that touched them. For live numbers, accrue forward from `borrowRate` and `lastUpdate`, or `eth_call` the core.
- **Instant borrow rate.** AdaptiveCurveIrm only emits `(avgBorrowRate, rateAtTarget)`. `Market.borrowRate` evaluates the AdaptiveCurve curve (C = 4, target utilisation 90%) at the post-event utilisation, with the same integer math as the contract. It matches the live `borrowRateView` to within rateAtTarget drift (0.4000% vs 0.3997% APR). The IrmRouter has no `rateAtTarget()`, so use the model or this subgraph.
- **eth_calls are minimal.** Token metadata and vault name/symbol are read once at creation. `oracle.price()` is read once per market per UTC day, on the first event of the day. There are no other calls.
- **Guardian heartbeats** fire about once a minute and make up most of the guardian contract's logs. They are not stored individually. They update `GuardianSignals`, `Guardian` and `GuardianDailyStat`, which keeps a count and the max gap.
- **Vault dust.** The vault makes many tiny (< 0.01 WETH) re-supplies and withdrawals. They are stored with `isDust: true`, so you can filter them. The vault's totalAssets and share price are derived from its core supply position, with no calls. They are re-synced on every vault-related core event and accrual.
- **Vault → market binding** is a constant in `src/constants.ts`, because there is no on-chain link event. When Lido launches new markets, add their controller, vault and IRM as data sources and extend `vaultMarket`/`marketVault`.
- `indexerHints.prune: auto` is set. Every event entity is immutable with Bytes ids, and reverse relations use `@derivedFrom`.

## Verification

- **Unit tests (Matchstick 0.6.0): 29 tests passing.** They call all 62 handlers and check supply, withdraw, borrow and repay; collateral; accrual with fee shares; AdaptiveCurve rate math; liquidation with bad debt; settlement, including the overshoot floor; the controller activation lifecycle; guardian aggregation and signals; vault share price and exits; and the circuit breaker.
- **Mainnet replay test (`tests/replay.test.ts`).** It is generated by `scripts/gen_replay_test.py` from every real log of the seven contracts between block 26291294 and block 26557006: 775 logs, 748 with handlers. After the replay it asserts that the market totals (`totalSupplyAssets/Shares`, `totalBorrowAssets/Shares`, `lastUpdate`, `fee`) and **all 18 positions** (supply shares, borrow shares, collateral, controller activating buckets) **equal the live `market()`, `position()` and `positionOf()` eth_calls at that block, exactly to the wei**. It also checks the vault share supply and the heartbeat count.
- Matchstick 0.6 cannot store the `Timestamp` value kind, so tests call `disableTimeseries()`. Production always writes `MarketDataPoint`.

```bash
npm install
npm run codegen && npm run build
graph test            # or: ./tools/matchstick-binary-linux-22 (matchstick binary 0.6.0)
# refresh the replay fixture
python scripts/fetch_logs.py && python scripts/live_state.py && python scripts/gen_replay_test.py
```

## Deploy

```bash
graph auth <DEPLOY_KEY>
graph deploy lido-lend --version-label v0.1.0
```

Built by [Graphtronauts](https://github.com/PaulieB14).
