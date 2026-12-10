import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createCafecaVerifier, type CafecaConfiguration, type SignInResponse } from "../src/lib/cafeca/verify";

/**
 * CAFECA moved from the Boltchain testnet (8018) to BorgChain (28222). The verifier must follow the published
 * configuration: re-read it when a response names another chain, and never verify against an RPC on the wrong chain.
 */
const WALLET = "https://wallet.test";
const ACCOUNT = "0x1111111111111111111111111111111111111111";

function conf(id: number, rpc: string): CafecaConfiguration {
  return { issuer: WALLET, chain: { id, rpc }, contracts: null };
}

const realFetch = globalThis.fetch;
const realNow = Date.now;
afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

/** Serves the configuration plus JSON-RPC nodes (url → chain id); records every RPC url hit. */
function fakeNet(current: () => CafecaConfiguration, nodes: Record<string, number>) {
  const seen = { config: 0, rpc: [] as string[] };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/.well-known/cafeca-configuration")) {
      seen.config++;
      return Response.json(current());
    }
    const base = url.replace(/\/$/, "");
    if (base in nodes) {
      seen.rpc.push(base);
      const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : "{}")));
      const one = (r: { id: number; method: string }) =>
        r.method === "eth_chainId"
          ? { jsonrpc: "2.0", id: r.id, result: "0x" + nodes[base].toString(16) }
          : { jsonrpc: "2.0", id: r.id, error: { code: 3, message: "execution reverted" } };
      return Response.json(Array.isArray(body) ? body.map(one) : one(body));
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
  return seen;
}

function response(chainId: number): SignInResponse {
  const now = Math.floor(realNow() / 1000);
  return {
    v: 1,
    type: "cafeca:auth",
    account: ACCOUNT,
    chainId,
    message: { domain: "https://sinobee.ai", uri: "https://sinobee.ai/", nonce: "n1", issuedAt: now, expiresAt: now + 300, statement: "", claims: "", channel: "" },
    signature: "0x00",
    claims: {},
  };
}

test("a response on a new chain makes the verifier re-read the configuration and use the new RPC", async () => {
  let cfg = conf(8018, "https://bolt.test");
  const seen = fakeNet(() => cfg, { "https://bolt.test": 8018, "https://borg.test": 28222 });
  const v = createCafecaVerifier({ wallet: WALLET });
  assert.equal((await v.config()).chain.id, 8018);
  assert.equal(seen.config, 1);

  // CAFECA switches chains; a minute later a user signs in on the new chain
  cfg = conf(28222, "https://borg.test");
  Date.now = () => realNow() + 2 * 60_000;
  await assert.rejects(v.verify(response(28222), { domain: "https://sinobee.ai", nonce: "n1" }), /簽章/);
  assert.equal(seen.config, 2);
  assert.ok(seen.rpc.includes("https://borg.test"));
  assert.ok(!seen.rpc.includes("https://bolt.test"));
});

test("the configuration is refreshed after an hour even without a chain change", async () => {
  const seen = fakeNet(() => conf(28222, "https://borg.test"), { "https://borg.test": 28222 });
  const v = createCafecaVerifier({ wallet: WALLET });
  await v.config();
  await v.config();
  assert.equal(seen.config, 1);
  Date.now = () => realNow() + 61 * 60_000;
  await v.config();
  assert.equal(seen.config, 2);
});

test("an rpcUrl override on another chain is ignored; one on the right chain is used", async () => {
  const seen = fakeNet(() => conf(28222, "https://borg.test"), { "https://old.test": 8018, "https://borg.test": 28222, "https://mine.test": 28222 });

  const stale = createCafecaVerifier({ wallet: WALLET, rpcUrl: "https://old.test" });
  assert.equal(await stale.isValid(ACCOUNT, `0x${"00".repeat(32)}`, "0x00"), false);
  assert.deepEqual([...new Set(seen.rpc)], ["https://old.test", "https://borg.test"]);
  assert.equal(seen.rpc.filter((u) => u === "https://old.test").length, 1, "only the chain id is asked of the stale node");

  seen.rpc.length = 0;
  const own = createCafecaVerifier({ wallet: WALLET, rpcUrl: "https://mine.test" });
  await own.isValid(ACCOUNT, `0x${"00".repeat(32)}`, "0x00");
  assert.deepEqual([...new Set(seen.rpc)], ["https://mine.test"]);
});
