#!/usr/bin/env python3
"""Fetch all logs for Lido Lend contracts from core deploy block to head (read-only, public RPC)."""
import json, sys, time, urllib.request
RPCS = ["https://rpc.mevblocker.io", "https://ethereum.publicnode.com", "https://ethereum-rpc.publicnode.com", "https://eth.drpc.org"]
ADDRS = {
 "core": "0x026a770badc7126c7252Ef8d407E5b9C56147491", "vault": "0xd8765FA896be3D30A49B9a7d95453E34E2c7A056",
 "controller": "0xCF1B266d320CA9c0d4e13eF2C46465962F040e88", "guardianSignals": "0xc8a8CBBF4c55980F85332fD8470DF0fC52d690aC",
 "irmRouter": "0x81B7cC9523B30429110282d90db2fa90ff443d91", "irm": "0xf6f1565F4fD3d29E6bDAb86764A50BCde381422f",
 "circuitBreaker": "0xd0A81A130a303237d338A0b5835edcB011Ab3afd"}
def rpc(m, p):
    last = None
    for r in range(4):
        for u in RPCS:
            try:
                req = urllib.request.Request(u, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode(), headers={"content-type": "application/json", "user-agent": "Mozilla/5.0"})
                d = json.load(urllib.request.urlopen(req, timeout=30))
                if "error" in d: raise RuntimeError(d["error"])
                return d["result"]
            except Exception as e: last = e
        time.sleep(2 * (r + 1))
    raise RuntimeError(last)
start = int(sys.argv[1]) if len(sys.argv) > 1 else 26291294
head = int(sys.argv[2]) if len(sys.argv) > 2 else int(rpc("eth_blockNumber", []), 16)
logs, cur = [], start
while cur <= head:
    to = min(cur + 9999, head)
    logs += rpc("eth_getLogs", [{"address": list(ADDRS.values()), "fromBlock": hex(cur), "toBlock": hex(to)}])
    cur = to + 1; time.sleep(0.1)
json.dump({"start": start, "head": head, "logs": logs}, open(__import__("os").path.join(__import__("os").path.dirname(__file__), "logs.json"), "w"))
print(len(logs), "logs", start, head)
