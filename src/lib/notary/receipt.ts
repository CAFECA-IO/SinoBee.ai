import { concat, encodeAbiParameters, keccak256, numberToHex, size as byteSize, slice, toHex, hexToBigInt, hexToNumber, type Hex } from "viem";
import { codeOf, encodeCode, rootOf, type FileHash } from "../boltchain/certificates";

/**
 * Notary receipts (pure functions, shared by the server, the verify page and tests).
 *
 * A receipt is canonical JSON (sorted keys) holding content hashes only — never names or content. SinoBee signs those
 * exact bytes with its ed25519 notary key when the receipt is made, so a receipt is valid from the first second.
 * Every hour the receipts made since the last batch become the leaves of a Merkle tree whose root is written to
 * BorgChain in one transaction (data = ANCHOR_MAGIC ‖ seq ‖ root ‖ count); the chain only witnesses when the receipt
 * existed and can be replaced without reissuing receipts.
 */
export type { FileHash };

export const RECEIPT_TYPE = "sinobee-notary-receipt";
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

export type Receipt = {
  v: 1;
  type: typeof RECEIPT_TYPE;
  /** the site that signed it (its origin) */
  issuer: string;
  code: string;
  salt: Hex;
  /** Merkle root of the files (prefixed-abi-v1, same tree as the Boltchain certificates) */
  root: Hex;
  files: FileHash[];
  /** when SinoBee signed it (ISO 8601, UTC) */
  issuedAt: string;
  /** the content itself is public (e.g. a legal document); the verify page links to it */
  public?: true;
  /** this content was first notarized on the Boltchain testnet; the old certificate is kept as history */
  legacy?: { chain: "boltchain"; chainId: number; txHash: string | null; issuedAt: string | null };
};

/** Canonical JSON: object keys sorted, undefined dropped, no whitespace */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** A new receipt's code: bytes10(keccak256(abi.encode(root, 0x0, salt))) in Crockford base-32 */
export const newCode = (root: Hex, salt: Hex) => encodeCode(codeOf(root, ZERO_ADDRESS, salt));

export function makeReceipt(p: { issuer: string; files: FileHash[]; salt: Hex; code?: string; issuedAt: Date; public?: boolean; legacy?: Receipt["legacy"] }): Receipt {
  const files = p.files.map((f) => ({ keccak256: f.keccak256, sha256: f.sha256, size: f.size }));
  const root = rootOf(files);
  return {
    v: 1,
    type: RECEIPT_TYPE,
    issuer: p.issuer,
    code: p.code ?? newCode(root, p.salt),
    salt: p.salt,
    root,
    files,
    issuedAt: p.issuedAt.toISOString(),
    ...(p.public ? { public: true as const } : {}),
    ...(p.legacy ? { legacy: p.legacy } : {}),
  };
}

export const receiptText = (r: Receipt) => canonicalJson(r);

/** A receipt's leaf in its batch tree */
export function leafOf(receipt: string): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes1" }, { type: "bytes32" }], ["0x00", keccak256(toHex(new TextEncoder().encode(receipt)))]));
}

const node = (l: Hex, r: Hex) => keccak256(encodeAbiParameters([{ type: "bytes1" }, { type: "bytes32" }, { type: "bytes32" }], ["0x01", l, r]));

/** Merkle root over leaves in order; a lone node is carried up unchanged */
export function batchRoot(leaves: Hex[]): Hex {
  if (!leaves.length) throw new Error("a batch holds at least one receipt");
  let layer = leaves;
  while (layer.length > 1) {
    const next: Hex[] = [];
    for (let i = 0; i < layer.length; i += 2) next.push(i + 1 < layer.length ? node(layer[i], layer[i + 1]) : layer[i]);
    layer = next;
  }
  return layer[0];
}

/** Proof for leaf `index`: siblings from the bottom up; `left` = the sibling is on the left */
export type ProofStep = { hash: Hex; left: boolean };
export function batchProof(leaves: Hex[], index: number): ProofStep[] {
  const out: ProofStep[] = [];
  let layer = leaves;
  let i = index;
  while (layer.length > 1) {
    const sib = i % 2 === 0 ? i + 1 : i - 1;
    if (sib < layer.length) out.push({ hash: layer[sib], left: sib < i });
    const next: Hex[] = [];
    for (let k = 0; k < layer.length; k += 2) next.push(k + 1 < layer.length ? node(layer[k], layer[k + 1]) : layer[k]);
    layer = next;
    i = Math.floor(i / 2);
  }
  return out;
}

export function rootFromProof(leaf: Hex, proof: ProofStep[]): Hex {
  return proof.reduce((h, s) => (s.left ? node(s.hash, h) : node(h, s.hash)), leaf);
}

/** "SBN1": SinoBee notary, format 1 */
export const ANCHOR_MAGIC = "0x53424e31" as const;

/** Transaction data of a batch anchor: magic (4) ‖ seq (uint64) ‖ root (bytes32) ‖ count (uint32) = 48 bytes */
export function encodeAnchor(seq: number, root: Hex, count: number): Hex {
  return concat([ANCHOR_MAGIC, numberToHex(seq, { size: 8 }), root, numberToHex(count, { size: 4 })]);
}

export function decodeAnchor(data: Hex): { seq: number; root: Hex; count: number } | null {
  if (byteSize(data) !== 48 || slice(data, 0, 4).toLowerCase() !== ANCHOR_MAGIC) return null;
  return { seq: Number(hexToBigInt(slice(data, 4, 12))), root: slice(data, 12, 44), count: hexToNumber(slice(data, 44, 48)) };
}
