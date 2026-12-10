import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { config } from "../config";

/**
 * The notary's ed25519 key (setting notary.signingKey, generated automatically). Receipts are signed over their exact
 * canonical-JSON bytes; signatures are base64url. Public keys are raw 32 bytes, base64url, published at
 * /.well-known/sinobee-notary.json together with earlier keys that existing receipts were signed with.
 */
let cached: { src: string; priv: KeyObject; pub: string; keyId: string } | null = null;

const b64u = (b: Buffer) => b.toString("base64url");
/** first 8 bytes of sha256(raw public key), hex */
export const keyIdOf = (pubRaw: string) => createHash("sha256").update(Buffer.from(pubRaw, "base64url")).digest("hex").slice(0, 16);

function keys() {
  const src = config.notary.signingKey;
  if (!src) return null;
  if (cached?.src === src) return cached;
  const priv = createPrivateKey({ key: Buffer.from(src, "base64"), format: "der", type: "pkcs8" });
  const spki = createPublicKey(priv).export({ format: "der", type: "spki" });
  const pub = b64u(Buffer.from(spki.subarray(spki.length - 32)));
  return (cached = { src, priv, pub, keyId: keyIdOf(pub) });
}

export const notaryPublicKey = () => keys()?.pub ?? null;

/** Current key first, then the earlier ones (accepted in base64 or base64url) */
export function notaryPublicKeys(): { keyId: string; key: string; current: boolean }[] {
  const k = keys();
  const prev = config.notary.previousKeys.map((s) => b64u(Buffer.from(s.trim(), s.includes("-") || s.includes("_") ? "base64url" : "base64"))).filter((p) => p.length === 43 && p !== k?.pub);
  return [...(k ? [{ keyId: k.keyId, key: k.pub, current: true }] : []), ...[...new Set(prev)].map((p) => ({ keyId: keyIdOf(p), key: p, current: false }))];
}

export function signReceiptText(text: string): { signature: string; keyId: string } {
  const k = keys();
  if (!k) throw new Error("notary.signingKey is not set");
  return { signature: b64u(sign(null, Buffer.from(text, "utf8"), k.priv)), keyId: k.keyId };
}

/** Raw-key ed25519 verification (also used by the verify page for keys it was given) */
export function verifyWithKey(text: string, signature: string, pubRaw: string): boolean {
  try {
    const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pubRaw, "base64url")]);
    return verify(null, Buffer.from(text, "utf8"), createPublicKey({ key: der, format: "der", type: "spki" }), Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

export function verifyReceiptText(text: string, signature: string, keyId: string): boolean {
  const k = notaryPublicKeys().find((x) => x.keyId === keyId);
  return !!k && verifyWithKey(text, signature, k.key);
}
