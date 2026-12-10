import { createPublicClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../config";
import { decodeAnchor, encodeAnchor } from "./receipt";

/**
 * BorgChain (CAFECA's EVM mainnet, chain 28222) as the notary's witness. A batch anchor is a plain transaction from the
 * anchoring wallet to itself, value 0, whose data is the batch (see encodeAnchor) — no contract to deploy or trust.
 * Legacy transactions with an explicit gas price keep the needed RPC methods to the basic eth_* set.
 */
export const ANCHOR_GAS = 60_000n;

let pub: { url: string; client: ReturnType<typeof createPublicClient> } | null = null;
export function borgClient() {
  const url = config.notary.rpcUrl;
  if (pub?.url === url) return pub.client;
  const chain = defineChain({ id: config.notary.chainId, name: "BorgChain", nativeCurrency: { name: "nanite", symbol: "nanite", decimals: 18 }, rpcUrls: { default: { http: [url] } } });
  return (pub = { url, client: createPublicClient({ chain, transport: http(url, { timeout: 30_000 }) }) }).client;
}

export function anchorAccount() {
  const k = config.notary.walletKey;
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error("notary.walletKey is not set (0x + 64 hex)");
  return privateKeyToAccount(k as Hex);
}

export const anchorAddress = () => (config.notary.anchoring ? anchorAccount().address : null);
export const txUrl = (hash: string) => `${config.notary.explorer}/tx/${hash}`;
export const addressUrl = (a: string) => `${config.notary.explorer}/address/${a}`;

/** The RPC must be on the configured chain: a batch written elsewhere would never verify */
export async function checkChain() {
  const id = await borgClient().getChainId();
  if (id !== config.notary.chainId) throw new Error(`notary RPC is on chain ${id}, expected ${config.notary.chainId}`);
}

/** Sends one batch anchor; returns its transaction hash (not yet mined) */
export async function sendAnchor(seq: number, root: Hex, count: number): Promise<Hex> {
  await checkChain();
  const pc = borgClient();
  const account = anchorAccount();
  const [nonce, gasPrice] = await Promise.all([pc.getTransactionCount({ address: account.address, blockTag: "pending" }), pc.getGasPrice()]);
  const raw = await account.signTransaction({
    type: "legacy",
    chainId: config.notary.chainId,
    nonce,
    to: account.address,
    value: 0n,
    data: encodeAnchor(seq, root, count),
    gas: ANCHOR_GAS,
    // a little headroom over the current price so a busy block does not leave it waiting
    gasPrice: (gasPrice * 12n) / 10n + 1n,
  });
  return pc.sendRawTransaction({ serializedTransaction: raw });
}

/** Mined state of an anchor transaction: null while unknown or pending */
export async function anchorReceipt(hash: Hex): Promise<{ ok: boolean; blockNumber: bigint } | null> {
  const r = await borgClient()
    .getTransactionReceipt({ hash })
    .catch(() => null);
  return r ? { ok: r.status === "success", blockNumber: r.blockNumber } : null;
}

/** Reads a batch anchor back from the chain (for verification): the batch it carries and who sent it */
export async function readAnchor(hash: Hex) {
  const tx = await borgClient().getTransaction({ hash });
  const batch = decodeAnchor(tx.input);
  return batch ? { ...batch, from: tx.from, to: tx.to, blockNumber: tx.blockNumber } : null;
}

export async function anchorBalance(): Promise<bigint> {
  return borgClient().getBalance({ address: anchorAccount().address });
}
