/**
 * A minimal EVM JSON-RPC node for notary tests: plain value transfers with data (no contracts), legacy and EIP-1559
 * raw transactions, receipts once "mined" (mine()), balances charged gas × price.
 */
import http from "node:http";
import { keccak256, parseTransaction, recoverTransactionAddress, toHex, type Hex, type TransactionSerialized } from "viem";

type Tx = { hash: Hex; from: Hex; to: Hex; input: Hex; nonce: number; gasPrice: bigint; block: bigint | null; status: "0x1" | "0x0" };

export class StubEvm {
  chainId: number;
  height = 100n;
  gasPrice = 10_000_000n; // 0.01 gwei
  balances = new Map<string, bigint>();
  nonces = new Map<string, number>();
  txs = new Map<Hex, Tx>();
  pool: Hex[] = [];
  /** when set, eth_sendRawTransaction fails with this message */
  failSend: string | null = null;
  /** when set, every call fails (an unreachable node) */
  down = false;
  server?: http.Server;
  url = "";

  constructor(chainId = 28222) {
    this.chainId = chainId;
  }

  async start() {
    this.server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", async () => {
        if (this.down) {
          res.statusCode = 503;
          return res.end("down");
        }
        const one = async (m: { id: number; method: string; params: unknown[] }) => {
          try {
            return { jsonrpc: "2.0", id: m.id, result: await this.handle(m.method, m.params ?? []) };
          } catch (e) {
            return { jsonrpc: "2.0", id: m.id, error: { code: -32000, message: (e as Error).message } };
          }
        };
        const msg = JSON.parse(body);
        const out = Array.isArray(msg) ? await Promise.all(msg.map(one)) : await one(msg);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(out, (_, v) => (typeof v === "bigint" ? toHex(v) : v)));
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", () => r()));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
    return this;
  }
  stop() {
    this.server?.close();
  }

  /** includes every pooled transaction in a new block */
  mine(status: "0x1" | "0x0" = "0x1") {
    this.height++;
    for (const h of this.pool) {
      const t = Object.assign(this.txs.get(h)!, { block: this.height, status });
      this.nonces.set(t.from, Math.max(this.nonces.get(t.from) ?? 0, t.nonce + 1));
    }
    this.pool = [];
  }

  private async handle(method: string, p: unknown[]): Promise<unknown> {
    switch (method) {
      case "eth_chainId":
        return toHex(this.chainId);
      case "eth_blockNumber":
        return this.height;
      case "eth_gasPrice":
        return this.gasPrice;
      case "eth_getBalance":
        return this.balances.get(String(p[0]).toLowerCase()) ?? 0n;
      case "eth_getTransactionCount": {
        const a = String(p[0]).toLowerCase();
        const mined = this.nonces.get(a) ?? 0;
        return toHex(p[1] === "pending" ? mined + this.pool.filter((h) => this.txs.get(h)!.from === a).length : mined);
      }
      case "eth_sendRawTransaction": {
        if (this.failSend) throw new Error(this.failSend);
        const raw = p[0] as TransactionSerialized;
        const tx = parseTransaction(raw);
        if (tx.chainId !== this.chainId) throw new Error("wrong chain id");
        const from = (await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase() as Hex;
        const price = tx.gasPrice ?? tx.maxFeePerGas ?? 0n;
        const cost = (tx.gas ?? 0n) * price;
        const bal = this.balances.get(from) ?? 0n;
        if (bal < cost) throw new Error("insufficient funds for gas * price + value");
        const expect = (this.nonces.get(from) ?? 0) + this.pool.filter((h) => this.txs.get(h)!.from === from).length;
        if (tx.nonce !== expect) throw new Error(`nonce ${tx.nonce}, expected ${expect}`);
        this.balances.set(from, bal - 21_000n * price);
        const hash = keccak256(raw);
        this.txs.set(hash, { hash, from, to: (tx.to ?? "0x").toLowerCase() as Hex, input: tx.data ?? "0x", nonce: tx.nonce!, gasPrice: price, block: null, status: "0x1" });
        this.pool.push(hash);
        return hash;
      }
      case "eth_getTransactionReceipt": {
        const t = this.txs.get(p[0] as Hex);
        if (!t?.block) return null;
        return {
          transactionHash: t.hash, transactionIndex: "0x0", blockHash: keccak256(toHex(t.block)), blockNumber: t.block, from: t.from, to: t.to,
          cumulativeGasUsed: 21_000n, gasUsed: 21_000n, effectiveGasPrice: t.gasPrice, contractAddress: null, logs: [], logsBloom: "0x" + "00".repeat(256), status: t.status, type: "0x0",
        };
      }
      case "eth_getTransactionByHash": {
        const t = this.txs.get(p[0] as Hex);
        if (!t) return null;
        return {
          hash: t.hash, from: t.from, to: t.to, input: t.input, nonce: toHex(t.nonce), gas: toHex(60_000), gasPrice: t.gasPrice, value: "0x0", type: "0x0",
          blockHash: t.block ? keccak256(toHex(t.block)) : null, blockNumber: t.block, transactionIndex: t.block ? "0x0" : null, chainId: toHex(this.chainId), v: "0x1b", r: "0x1", s: "0x1",
        };
      }
      default:
        throw new Error(`method ${method} not supported`);
    }
  }
}
