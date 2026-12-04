#!/usr/bin/env python3
"""Read live on-chain state at the replay head block (read-only eth_call) for reconciliation."""
import json, sys, time, urllib.request
from eth_abi import encode, decode
from web3 import Web3
RPCS = ["https://ethereum.publicnode.com", "https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://rpc.mevblocker.io"]
CORE = "0x026a770badc7126c7252Ef8d407E5b9C56147491"; CTRL = "0xCF1B266d320CA9c0d4e13eF2C46465962F040e88"
VAULT = "0xd8765FA896be3D30A49B9a7d95453E34E2c7A056"; ORACLE = "0x20a078F9940dC05C46De4153D1bCbd54D2b5b151"
MID = bytes.fromhex("e4af8961b4e5a779b85d8c461be1007e4b78a7933976e0a5f23121682020de29")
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
        time.sleep(2)
    raise RuntimeError(last)
def call(to, sig, types, args, out, block):
    data = "0x" + (Web3.keccak(text=sig)[:4] + (encode(types, args) if types else b"")).hex()
    return decode(out, bytes.fromhex(rpc("eth_call", [{"to": to, "data": data}, hex(block)])[2:]))
logs = json.load(open(__import__("os").path.join(__import__("os").path.dirname(__file__), "logs.json"))); head = logs["head"]
mk = call(CORE, "market(bytes32)", ["bytes32"], [MID], ["uint128"] * 6, head)
accounts = set()
for l in logs["logs"]:
    if l["address"].lower() == CORE.lower() and len(l["topics"]) > 2 and l["topics"][1] == "0x" + MID.hex():
        for t in l["topics"][2:]: accounts.add("0x" + t[-40:])
accounts.add("0x3e40d73eb977dc6a537af587d48316fee66e9c8c")
pos = {}
for a in sorted(accounts):
    s, b, c = call(CORE, "position(bytes32,address)", ["bytes32", "address"], [MID, Web3.to_checksum_address(a)], ["uint256", "uint128", "uint128"], head)
    pp = call(CTRL, "positionOf(address)", ["address"], [Web3.to_checksum_address(a)], ["(uint256,uint256,uint256,uint256,uint256,bool,uint256,uint256,bool,uint256,uint256)"], head)[0]
    pos[a] = {"supplyShares": str(s), "borrowShares": str(b), "collateral": str(c), "active": str(pp[0]), "activating": str(pp[1])}
vts = call(VAULT, "totalSupply()", [], [], ["uint256"], head)[0]
vta = call(VAULT, "totalAssets()", [], [], ["uint256"], head)[0]
price = call(ORACLE, "price()", [], [], ["uint256"], head)[0]
out = {"head": head, "market": dict(zip(["totalSupplyAssets", "totalSupplyShares", "totalBorrowAssets", "totalBorrowShares", "lastUpdate", "fee"], map(str, mk))),
       "positions": pos, "vault": {"totalSupply": str(vts), "totalAssets": str(vta)}, "oraclePrice": str(price)}
json.dump(out, open(__import__("os").path.join(__import__("os").path.dirname(__file__), "live_state.json"), "w"), indent=1)
print(json.dumps(out["market"]), len(pos), out["vault"])
