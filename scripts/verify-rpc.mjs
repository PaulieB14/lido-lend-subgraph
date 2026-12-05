#!/usr/bin/env node
/**
 * Compare the Lido Lend subgraph with Ethereum mainnet.
 *
 * Required (one of):
 *   GRAPH_GATEWAY_URL   Full GraphQL endpoint. The API key may be in the URL.
 *   GRAPH_API_KEY       Builds https://gateway.thegraph.com/api/<key>/subgraphs/id/<id>
 *
 * Optional:
 *   GRAPH_SUBGRAPH_ID   Default: the live Lido Lend subgraph id.
 *   GRAPH_GATEWAY_HOST  Default: https://gateway.thegraph.com/api
 *   ETHEREUM_RPC_URL    Comma-separated JSON-RPC URLs. Default: public mainnet endpoints.
 *   HISTORIC_BLOCK      Block for the second check. Default: indexed head minus ~1 day,
 *                       and not before the market creation block.
 *   ETHERSCAN_API_KEY   When set, also count logs with Etherscan API v2 (chainid=1)
 *                       and spot-check transaction hashes in the subgraph.
 *                       When unset, only the public RPC state checks run.
 *
 * The gateway URL, Graph API key and Etherscan key are never printed.
 * Exit 0 when market storage, positions and vault totals match at both blocks.
 * Borrow-rate drift and the collateral-withdrawn definition are reported, not failed:
 * borrowRateView moves between events, and the currently published deployment still
 * folds seized collateral into the timeseries.
 */

const SUBGRAPH_ID = process.env.GRAPH_SUBGRAPH_ID || "CYN2yvoiGyJjCrJV3EgTVtWK58MZ31rYhxojeYtdXoYR";
const MARKET_ID = "0xe4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29";
const CORE = "0x026a770badc7126c7252ef8d407e5b9c56147491";
const CONTROLLER = "0xCF1B266d320CA9c0d4e13eF2C46465962F040e88";
const VAULT = "0xd8765FA896be3D30A49B9a7d95453E34E2c7A056";
const MARKET_CREATED = 26527199;
const CORE_START = 26291294;
const PERIPHERY_START = 26406479;

const SEL = {
  market: "0x5c60e39a",
  position: "0x93c52062",
  positionOf: "0xfd2d39c5",
  totalAssets: "0x01e1d114",
  totalSupply: "0x18160ddd",
  idToMarketParams: "0x2c3c9157",
  borrowRateView: "0x8c00bf6b",
};

const DEFAULT_RPCS = [
  "https://ethereum.publicnode.com",
  "https://ethereum-rpc.publicnode.com",
  "https://eth.drpc.org",
  "https://rpc.mevblocker.io",
  "https://eth.llamarpc.com",
  "https://1rpc.io/eth",
];

const secrets = [process.env.GRAPH_API_KEY, process.env.ETHERSCAN_API_KEY, process.env.GRAPH_GATEWAY_URL]
  .filter((v) => typeof v === "string" && v.length > 0);

function redact(value) {
  let out = String(value);
  for (const secret of secrets) out = out.split(secret).join("[REDACTED]");
  out = out.replace(/([?&]apikey=)[^&\s"]+/gi, "$1[REDACTED]");
  out = out.replace(/(\/api\/)[A-Za-z0-9_\-]{8,}(\/)/g, "$1[REDACTED]$2");
  return out;
}

function log(line) {
  console.log(redact(line));
}

function gatewayUrl() {
  if (process.env.GRAPH_GATEWAY_URL) return process.env.GRAPH_GATEWAY_URL;
  const key = process.env.GRAPH_API_KEY;
  if (!key) return null;
  const host = (process.env.GRAPH_GATEWAY_HOST || "https://gateway.thegraph.com/api").replace(/\/$/, "");
  return `${host}/${key}/subgraphs/id/${SUBGRAPH_ID}`;
}

function rpcUrls() {
  const raw = process.env.ETHEREUM_RPC_URL;
  if (!raw) return DEFAULT_RPCS;
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_RPCS;
}

function addressOf(wordValue) {
  return "0x" + wordValue.toString(16).padStart(64, "0").slice(-40);
}

function word(n) {
  return BigInt(n).toString(16).padStart(64, "0");
}

function addrWord(a) {
  return a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
}

function dataOf(selector, words) {
  return selector + words.join("");
}

function wordsOf(hex) {
  const h = hex.replace(/^0x/, "");
  const out = [];
  for (let i = 0; i + 64 <= h.length; i += 64) out.push(BigInt("0x" + h.slice(i, i + 64)));
  return out;
}

async function rpc(method, params) {
  const urls = rpcUrls();
  let last = "no rpc response";
  for (let attempt = 0; attempt < 4; attempt++) {
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        const json = await res.json();
        if (json.error) {
          const msg = typeof json.error === "string" ? json.error : JSON.stringify(json.error);
          last = msg;
          if (/rate limit|too many|429|timeout/i.test(msg)) continue;
          throw new Error(msg);
        }
        return json.result;
      } catch (err) {
        last = err instanceof Error ? err.message : String(err);
      }
    }
    await sleep(350 * (attempt + 1));
  }
  throw new Error(redact(last));
}

async function ethCall(to, data, block) {
  await sleep(40);
  const tag = typeof block === "number" ? "0x" + block.toString(16) : block;
  const result = await rpc("eth_call", [{ to, data }, tag]);
  if (!result || result === "0x") throw new Error(`empty eth_call to ${to} at ${tag}`);
  return result;
}

async function gql(query, variables) {
  const url = gatewayUrl();
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: variables || undefined }),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`GraphQL HTTP ${res.status}: ${redact(text).slice(0, 400)}`);
  }
  if (json.errors) throw new Error(redact(JSON.stringify(json.errors)).slice(0, 800));
  return json.data;
}

function blockFilter(block) {
  return block == null ? "" : `, block: { number: ${Number(block)} }`;
}

/** Bytes id of the market this script checks. Every list read is filtered to it. */
function marketId() {
  return MARKET_ID.toLowerCase();
}

async function loadSubgraph(block) {
  const b = blockFilter(block);
  const id = marketId();
  const data = await gql(`{
    _meta { block { number } }
    markets(first: 5, where: { id: "${id}" }${b}) {
      id
      totalSupplyAssets totalSupplyShares totalBorrowAssets totalBorrowShares
      lastUpdate fee borrowRate totalCollateral
      cumulativeCollateralWithdrawn cumulativeSettledCollateral cumulativeLiquidatedCollateral
      collateralDecimals loanDecimals
    }
    vaults(first: 5, where: { market: "${id}" }${b}) { id totalAssets totalSupply }
  }`);
  const positions = [];
  for (let skip = 0; skip < 5000; skip += 1000) {
    const page = await gql(`{
      positions(first: 1000, skip: ${skip}, where: { market: "${id}" }${b}) {
        id supplyShares borrowShares collateral
        activatingCollateral dustCollateral activeCollateral
        banned settlementLtv
        account { id }
      }
    }`);
    positions.push(...page.positions);
    if (page.positions.length < 1000) break;
  }
  return { meta: data._meta, markets: data.markets, vaults: data.vaults, positions };
}

function marketById(markets) {
  const id = MARKET_ID.toLowerCase();
  const found = markets.find((m) => String(m.id).toLowerCase() === id);
  if (!found) throw new Error(`market ${MARKET_ID} not in subgraph response`);
  return found;
}

function vaultEntity(vaults) {
  const id = VAULT.toLowerCase();
  const found = vaults.find((v) => String(v.id).toLowerCase() === id);
  if (!found) throw new Error(`vault ${VAULT} not in subgraph response`);
  return found;
}

async function readChain(block) {
  const tag = block;
  const marketWords = wordsOf(await ethCall(CORE, dataOf(SEL.market, [word(MARKET_ID)]), tag));
  const params = wordsOf(await ethCall(CORE, dataOf(SEL.idToMarketParams, [word(MARKET_ID)]), tag));
  const market = {
    totalSupplyAssets: marketWords[0],
    totalSupplyShares: marketWords[1],
    totalBorrowAssets: marketWords[2],
    totalBorrowShares: marketWords[3],
    lastUpdate: marketWords[4],
    fee: marketWords[5],
    loanToken: addressOf(params[0]),
    collateralToken: addressOf(params[1]),
    oracle: addressOf(params[2]),
    irm: addressOf(params[3]),
    lltv: params[4],
  };
  const rateData = dataOf(SEL.borrowRateView, [
    addrWord(market.loanToken),
    addrWord(market.collateralToken),
    addrWord(market.oracle),
    addrWord(market.irm),
    word(market.lltv),
    word(market.totalSupplyAssets),
    word(market.totalSupplyShares),
    word(market.totalBorrowAssets),
    word(market.totalBorrowShares),
    word(market.lastUpdate),
    word(market.fee),
  ]);
  const IRM_MODEL = "0xf6f1565F4fD3d29E6bDAb86764A50BCde381422f";
  let borrowRate;
  try {
    borrowRate = wordsOf(await ethCall(market.irm, rateData, tag))[0];
  } catch {
    borrowRate = wordsOf(await ethCall(IRM_MODEL, rateData, tag))[0];
  }
  const totalAssets = wordsOf(await ethCall(VAULT, SEL.totalAssets, tag))[0];
  const totalSupply = wordsOf(await ethCall(VAULT, SEL.totalSupply, tag))[0];
  return { market, borrowRate, totalAssets, totalSupply };
}

async function readPosition(account, block) {
  const core = wordsOf(await ethCall(CORE, dataOf(SEL.position, [word(MARKET_ID), addrWord(account)]), block));
  const dash = wordsOf(await ethCall(CONTROLLER, dataOf(SEL.positionOf, [addrWord(account)]), block));
  return {
    supplyShares: core[0],
    borrowShares: core[1],
    collateral: core[2],
    active: dash[0],
    activating: dash[1],
    dust: dash[2],
    banned: dash[5] !== 0n,
    settlementLtv: dash[7],
  };
}

function bi(value) {
  if (value == null) return 0n;
  return BigInt(value);
}

function cmp(label, subgraph, chain, failures) {
  const ok = bi(subgraph) === bi(chain);
  log(`  ${ok ? "OK  " : "FAIL"} ${label}  subgraph=${subgraph}  chain=${chain}`);
  if (!ok) failures.push(label);
}

function apr(ratePerSecond) {
  const year = ratePerSecond * 31536000n;
  const whole = year / 10n ** 18n;
  const frac = (year % 10n ** 18n).toString().padStart(18, "0").slice(0, 6);
  return `${whole}.${frac}`;
}

function tokenUnits(raw, decimals) {
  const scale = 10n ** BigInt(decimals);
  const neg = raw < 0n;
  const v = neg ? -raw : raw;
  const whole = v / scale;
  const frac = (v % scale).toString().padStart(Number(decimals), "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? "." + frac : ""}`;
}

async function pageMarketStats(block, fields) {
  const b = blockFilter(block);
  const id = marketId();
  const rows = [];
  for (let skip = 0; skip < 5000; skip += 1000) {
    const data = await gql(`{
      marketStats(interval: "day", first: 1000, skip: ${skip}, where: { market: "${id}" }${b}) { ${fields} }
    }`);
    const page = data.marketStats || [];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

async function collateralReport(block) {
  let hasSeized = true;
  let rows;
  try {
    rows = await pageMarketStats(block, "collateralWithdrawn settledCollateral liquidatedCollateral");
  } catch {
    hasSeized = false;
    rows = await pageMarketStats(block, "collateralWithdrawn");
  }
  return { rows, hasSeized };
}

function sumDecimal(rows, field) {
  let acc = 0n;
  for (const row of rows) {
    const text = String(row[field] ?? "0");
    if (text === "null") continue;
    const neg = text.startsWith("-");
    const [w, f = ""] = text.replace("-", "").split(".");
    const digits = (f + "000000000000000000").slice(0, 18);
    const scaled = BigInt(w || "0") * 10n ** 18n + BigInt(digits);
    acc += neg ? -scaled : scaled;
  }
  return acc;
}

async function checkBlock(label, block, failures) {
  log(`\n== ${label}${block == null ? " (subgraph head)" : ` block ${block}`} ==`);
  const sub = await loadSubgraph(block);
  const indexed = Number(sub.meta.block.number);
  const at = block == null ? indexed : block;
  if (block != null && block > indexed) {
    throw new Error(`historic block ${block} is past the indexed head ${indexed}`);
  }
  const market = marketById(sub.markets);
  const vault = vaultEntity(sub.vaults);
  const chain = await readChain(at);
  log(`  indexed head ${indexed}; eth_call block ${at}`);
  for (const field of ["totalSupplyAssets", "totalSupplyShares", "totalBorrowAssets", "totalBorrowShares", "lastUpdate", "fee"]) {
    cmp(`market.${field}`, market[field], chain.market[field], failures);
  }
  cmp("vault.totalSupply", vault.totalSupply, chain.totalSupply, failures);
  const assetsSub = bi(vault.totalAssets);
  const assetsChain = chain.totalAssets;
  if (assetsSub === assetsChain) {
    log(`  OK   vault.totalAssets  subgraph=${assetsSub}  chain=${assetsChain}`);
  } else if (assetsSub < assetsChain) {
    log(`  INFO vault.totalAssets  subgraph=${assetsSub}  chain=${assetsChain}  gap=${assetsChain - assetsSub} (chain view includes interest since the last interaction)`);
  } else {
    log(`  FAIL vault.totalAssets  subgraph=${assetsSub}  chain=${assetsChain}`);
    failures.push("vault.totalAssets");
  }

  const rateSub = bi(market.borrowRate);
  const rateChain = chain.borrowRate;
  const drift = rateChain === 0n ? 0 : Number((rateSub - rateChain) * 1000000n / rateChain) / 10000;
  log(`  INFO borrowRate subgraph=${rateSub} (${apr(rateSub)}% APR)  borrowRateView=${rateChain} (${apr(rateChain)}% APR)  subgraph-vs-chain=${drift}%`);
  log("       borrowRate is the curve at the last event. borrowRateView keeps adapting until the next interaction.");

  let positionFails = 0;
  let bucketWarns = 0;
  for (const pos of sub.positions) {
    const account = pos.account.id;
    const onchain = await readPosition(account, at);
    const fields = [
      ["supplyShares", pos.supplyShares, onchain.supplyShares],
      ["borrowShares", pos.borrowShares, onchain.borrowShares],
      ["collateral", pos.collateral, onchain.collateral],
    ];
    for (const [name, s, c] of fields) {
      if (bi(s) !== bi(c)) {
        positionFails++;
        failures.push(`position ${account} ${name}`);
        log(`  FAIL position ${account} ${name}  subgraph=${s}  chain=${c}`);
      }
    }
    if (bi(pos.activatingCollateral) !== onchain.activating || bi(pos.dustCollateral) !== onchain.dust) {
      bucketWarns++;
      log(`  WARN positionOf ${account} activating/dust subgraph=${pos.activatingCollateral}/${pos.dustCollateral} chain=${onchain.activating}/${onchain.dust}`);
    }
  }
  log(`  positions ${sub.positions.length} checked via position(); storage mismatches=${positionFails}; positionOf bucket warnings=${bucketWarns}`);

  const report = await collateralReport(block);
  const decimals = Number(market.collateralDecimals || 18);
  const withdrawn = sumDecimal(report.rows, "collateralWithdrawn");
  const cumulative = bi(market.cumulativeCollateralWithdrawn);
  const settled = bi(market.cumulativeSettledCollateral);
  const liquidated = bi(market.cumulativeLiquidatedCollateral);
  const scale = 10n ** BigInt(decimals);
  const withdrawnRaw = withdrawn / (10n ** 18n / scale);
  const gap = withdrawnRaw - cumulative;
  let verdict = "MATCH_WITHDRAW_ONLY";
  if (gap !== 0n) verdict = gap === settled + liquidated ? "INCLUDES_SEIZED" : "MISMATCH";
  log(`  collateralWithdrawn timeseries=${tokenUnits(withdrawnRaw, decimals)} cumulativeWithdrawn=${tokenUnits(cumulative, decimals)} settled=${tokenUnits(settled, decimals)} liquidated=${tokenUnits(liquidated, decimals)} => ${verdict}`);
  if (!report.hasSeized) log("       this deployment has no settledCollateral / liquidatedCollateral aggregate fields");
  if (verdict === "INCLUDES_SEIZED") {
    log("       WARN timeseries collateralWithdrawn still includes seized collateral. The next deployment splits it out.");
  } else if (verdict === "MISMATCH") {
    log("       WARN timeseries collateralWithdrawn does not match either definition. See the gap above.");
  }
}

const LOG_CHECKS = [
  { name: "Supply", address: CORE, topic0: "0xedf88704", entity: "supplies", start: CORE_START },
  { name: "Withdraw", address: CORE, topic0: "0xa56fc0ad", entity: "withdraws", start: CORE_START },
  { name: "Borrow", address: CORE, topic0: "0x57095454", entity: "borrows", start: CORE_START },
  { name: "Repay", address: CORE, topic0: "0x52acb05c", entity: "repays", start: CORE_START },
  { name: "SupplyCollateral", address: CORE, topic0: "0xa3b9472a", entity: "supplyCollaterals", start: CORE_START },
  { name: "WithdrawCollateral", address: CORE, topic0: "0xe80ebd7c", entity: "withdrawCollaterals", start: CORE_START },
  { name: "Liquidate", address: CORE, topic0: "0xa4946ede", entity: "liquidations", start: CORE_START },
  { name: "Settle", address: CORE, topic0: "0x7b99f5d4", entity: "settlements", start: CORE_START },
  { name: "AccrueInterest", address: CORE, topic0: "0x9d9bd501", entity: "interestAccruals", start: CORE_START },
  { name: "VaultDeposit", address: VAULT, topic0: "0xdcbc1c05", entity: "vaultDeposits", start: PERIPHERY_START },
  { name: "VaultWithdraw", address: VAULT, topic0: "0xfbde797d", entity: "vaultWithdraws", start: PERIPHERY_START },
  { name: "VaultSettled", address: VAULT, topic0: "0x48441837", entity: "vaultSettlements", start: PERIPHERY_START, where: '{ kind: "SETTLED" }' },
  { name: "FallbackExit", address: VAULT, topic0: "0x017cdb3d", entity: "vaultSettlements", start: PERIPHERY_START, where: '{ kind: "FALLBACK_EXIT" }' },
  { name: "Heartbeat", address: "0xc8a8CBBF4c55980F85332fD8470DF0fC52d690aC", topic0: "0x9068f88c", entity: null, start: PERIPHERY_START },
  { name: "Suspected", address: "0xc8a8CBBF4c55980F85332fD8470DF0fC52d690aC", topic0: "0xbed1c862", entity: "guardianSignals", start: PERIPHERY_START, where: '{ type: SUSPECTED }' },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function etherscan(params) {
  const key = process.env.ETHERSCAN_API_KEY;
  const url = new URL("https://api.etherscan.io/v2/api");
  url.searchParams.set("chainid", "1");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set("apikey", key);
  await sleep(250);
  const res = await fetch(url);
  const json = await res.json();
  return json;
}

async function fetchLogs(address, topic0, fromBlock, toBlock) {
  if (fromBlock > toBlock) return [];
  const json = await etherscan({
    module: "logs",
    action: "getLogs",
    address,
    topic0,
    fromBlock,
    toBlock,
    page: 1,
    offset: 1000,
  });
  const message = String(json.message || "");
  const result = json.result;
  if (message.toLowerCase().includes("no records") || (json.status === "0" && Array.isArray(result) && result.length === 0)) {
    return [];
  }
  if (!Array.isArray(result)) {
    if (fromBlock === toBlock) throw new Error(`etherscan logs ${fromBlock}: ${redact(message || JSON.stringify(result)).slice(0, 240)}`);
    const mid = Math.floor((fromBlock + toBlock) / 2);
    const left = await fetchLogs(address, topic0, fromBlock, mid);
    const right = await fetchLogs(address, topic0, mid + 1, toBlock);
    return left.concat(right);
  }
  if (result.length >= 1000) {
    if (fromBlock === toBlock) return result;
    const mid = Math.floor((fromBlock + toBlock) / 2);
    const left = await fetchLogs(address, topic0, fromBlock, mid);
    const right = await fetchLogs(address, topic0, mid + 1, toBlock);
    return left.concat(right);
  }
  return result;
}

async function countEntities(field, block, where) {
  let total = 0;
  const b = blockFilter(block);
  const w = where ? `, where: ${where}` : "";
  for (let skip = 0; skip < 6000; skip += 1000) {
    const data = await gql(`{ ${field}(first: 1000, skip: ${skip}${b}${w}) { id } }`);
    const rows = data[field] || [];
    total += rows.length;
    if (rows.length < 1000) return { total, truncated: false };
  }
  return { total, truncated: true };
}

async function spotCheck(field, tx, block, whereExtra) {
  const b = blockFilter(block);
  const filters = [`transactionHash: "${tx.toLowerCase()}"`];
  if (whereExtra) {
    const inner = whereExtra.replace(/^\{|\}$/g, "").trim();
    if (inner) filters.push(inner);
  }
  const data = await gql(`{ ${field}(first: 5, where: { ${filters.join(", ")} }${b}) { id } }`);
  return (data[field] || []).length;
}

async function etherscanCrossCheck(indexed, failures) {
  log("\n== Etherscan log cross-check (chainid=1, through indexed head) ==");
  const registry = await detectRegistry(indexed);
  for (const check of LOG_CHECKS) {
    const logs = await fetchLogs(check.address, check.topic0, check.start, indexed);
    if (check.name === "Heartbeat") {
      const count = registry ? bi(registry.heartbeatCount) : null;
      const ok = count != null && count === BigInt(logs.length);
      log(`  ${ok ? "OK  " : "FAIL"} Heartbeat logs=${logs.length}  GuardianRegistry.heartbeatCount=${count}`);
      if (!ok) failures.push("heartbeat count");
      continue;
    }
    let entity = check.entity;
    let where = check.where || "";
    if (check.name === "Suspected" && registry && registry.legacy) {
      entity = null;
      log(`  INFO Suspected logs=${logs.length} (legacy schema: root guardianSignals is the registry, not the event list)`);
      if (logs[0]) {
        const tx = logs[0].transactionHash;
        const data = await gql(`{ guardianSignals_collection { signals(where: { transactionHash: "${tx.toLowerCase()}" }, first: 3) { id type } } }`);
        const n = (data.guardianSignals_collection || []).reduce((a, r) => a + (r.signals || []).length, 0);
        log(`  ${n > 0 ? "OK  " : "FAIL"} spot-check ${tx} via guardianSignals_collection.signals`);
        if (n === 0) failures.push(`spot ${check.name} ${tx}`);
      }
      continue;
    }
    const counted = await countEntities(entity, null, where);
    const ok = !counted.truncated && counted.total === logs.length;
    log(`  ${ok ? "OK  " : "FAIL"} ${check.name} etherscan=${logs.length}  subgraph ${entity}=${counted.total}${counted.truncated ? " (truncated)" : ""}`);
    if (!ok) failures.push(`${check.name} count`);
    if (logs[0]) {
      const tx = logs[0].transactionHash;
      const n = await spotCheck(entity, tx, null, where);
      log(`  ${n > 0 ? "OK  " : "FAIL"} spot-check ${check.name} ${tx} rows=${n}`);
      if (n === 0) failures.push(`spot ${check.name} ${tx}`);
    }
  }
}

async function detectRegistry(block) {
  const b = blockFilter(block);
  const typed = await gql(`{ __type(name: "GuardianRegistry") { name } }`);
  if (typed.__type) {
    const data = await gql(`{ guardianRegistries(first: 5${b}) { id heartbeatCount signalCount } }`);
    const row = (data.guardianRegistries || [])[0];
    return row ? { ...row, legacy: false } : { heartbeatCount: "0", legacy: false };
  }
  let data;
  try {
    data = await gql(`{ guardianSignals_collection(first: 5${b}) { id heartbeatCount signalCount } }`);
    const row = (data.guardianSignals_collection || [])[0];
    return row ? { ...row, legacy: true } : null;
  } catch {
    data = await gql(`{ guardianSignals(first: 5${b}) { id heartbeatCount signalCount } }`);
    const row = (data.guardianSignals || [])[0];
    return row ? { ...row, legacy: true } : null;
  }
}

function historicBlock(indexed) {
  if (process.env.HISTORIC_BLOCK) return Number(process.env.HISTORIC_BLOCK);
  const day = 7200;
  const candidate = indexed - day;
  return candidate > MARKET_CREATED ? candidate : MARKET_CREATED;
}

async function main() {
  const url = gatewayUrl();
  if (!url) {
    log("GRAPH_GATEWAY_URL or GRAPH_API_KEY is required. Neither is set.");
    log("Example:");
    log("  GRAPH_API_KEY=... node scripts/verify-rpc.mjs");
    log("  GRAPH_GATEWAY_URL='https://gateway.thegraph.com/api/<key>/subgraphs/id/" + SUBGRAPH_ID + "' node scripts/verify-rpc.mjs");
    log("Optional: ETHERSCAN_API_KEY=... adds log counts and transaction spot-checks. ETHEREUM_RPC_URL overrides the public RPC list.");
    process.exit(2);
  }
  log(`Lido Lend subgraph check. subgraph id ${SUBGRAPH_ID}. deployment query uses the gateway from the environment.`);
  log(`Etherscan: ${process.env.ETHERSCAN_API_KEY ? "enabled (key not printed)" : "skipped, ETHERSCAN_API_KEY unset; public RPC state checks only"}`);
  const head = await rpc("eth_blockNumber", []);
  const chainHead = Number(BigInt(head));
  let probe;
  try {
    probe = await gql(`{ _meta { block { number } hasIndexingErrors } }`);
  } catch {
    probe = await gql(`{ _meta { block { number } } }`);
    probe._meta.hasIndexingErrors = "unknown";
  }
  const indexed = Number(probe._meta.block.number);
  log(`chain head ${chainHead}; subgraph indexed ${indexed}; indexingErrors=${probe._meta.hasIndexingErrors}`);
  const historic = historicBlock(indexed);
  const failures = [];
  await checkBlock("latest", null, failures);
  await checkBlock("historic", historic, failures);
  if (process.env.ETHERSCAN_API_KEY) {
    try {
      await etherscanCrossCheck(indexed, failures);
    } catch (err) {
      failures.push("etherscan");
      log(`  FAIL etherscan cross-check: ${redact(err instanceof Error ? err.message : String(err))}`);
    }
  }
  log(`\n${failures.length === 0 ? "PASS" : "FAIL"} ${failures.length} mismatch(es).`);
  if (failures.length) {
    for (const f of failures) log(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((err) => {
  log(`ERROR ${err instanceof Error ? err.stack || err.message : String(err)}`);
  process.exit(1);
});
