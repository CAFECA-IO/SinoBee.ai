import { createHash } from "node:crypto";
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { rawCid, type Block } from "./cid";

/**
 * Content hashes and certificate codes (Boltchain ADR 0015/0016). The Boltchain Certificates contract is no longer
 * used: receipts are signed by SinoBee and anchored on BorgChain (src/lib/notary), with the same file tree and codes.
 */
export type FileHash = { keccak256: Hex; sha256: Hex; size: number };

export function hashFile(data: Uint8Array): FileHash {
  return { keccak256: keccak256(data), sha256: `0x${createHash("sha256").update(data).digest("hex")}`, size: data.length };
}

// prefixed-abi-v1 Merkle tree (ADR 0015): leaf = keccak(abi(0x00, keccak(abi(k, s, size)))), node = keccak(abi(0x01, l, r)), lone node carried up
export function leafOf(f: FileHash): Hex {
  const inner = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }], [f.keccak256, f.sha256, BigInt(f.size)]));
  return keccak256(encodeAbiParameters([{ type: "bytes1" }, { type: "bytes32" }], ["0x00", inner]));
}

export function rootOf(files: FileHash[]): Hex {
  if (files.length === 0 || files.length > 256) throw new Error("a certificate holds 1 to 256 files");
  let layer = files.map(leafOf);
  while (layer.length > 1) {
    const next: Hex[] = [];
    for (let a = 0; a < layer.length; a += 2)
      next.push(a + 1 < layer.length ? keccak256(encodeAbiParameters([{ type: "bytes1" }, { type: "bytes32" }, { type: "bytes32" }], ["0x01", layer[a], layer[a + 1]])) : layer[a]);
    layer = next;
  }
  return layer[0];
}

/** bytes10(keccak256(abi.encode(root, issuer, salt))) */
export const codeOf = (root: Hex, issuer: Hex, salt: Hex): Hex =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "bytes32" }], [root, issuer, salt])).slice(0, 22) as Hex;

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 10 bytes → 16 Crockford base-32 characters, shown as XXXX-XXXX-XXXX-XXXX */
export function encodeCode(hex: Hex): string {
  let v = BigInt(hex);
  let out = "";
  for (let i = 0; i < 16; i++) {
    out = CROCKFORD[Number(v & 31n)] + out;
    v >>= 5n;
  }
  return out;
}
export const formatCode = (c: string) => c.match(/.{4}/g)!.join("-");
export function decodeCode(s: string): Hex | null {
  let v = 0n, n = 0;
  for (const ch of s.toUpperCase()) {
    if (ch === "-" || ch === " ") continue;
    const c = ch === "I" || ch === "L" ? "1" : ch === "O" ? "0" : ch;
    const d = CROCKFORD.indexOf(c);
    if (d < 0) return null;
    v = (v << 5n) | BigInt(d);
    n++;
  }
  return n === 16 ? (`0x${v.toString(16).padStart(20, "0")}` as Hex) : null;
}

/** The explorer's canonical JSON: sorted keys */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/**
 * Manifest kept in the certificate's storage deal (hashes and sizes, no names; for a public certificate also the
 * CIDs of each file's 256 KiB blocks) — same bytes as verify.js certManifest
 */
export function certManifest(files: FileHash[], salt: Hex, chunks?: string[][]): Uint8Array {
  return new TextEncoder().encode(
    canonicalJson({ v: 1, type: "boltchain-certificate", salt, files: files.map((f, i) => ({ keccak256: f.keccak256, sha256: f.sha256, size: f.size, ...(chunks ? { chunks: chunks[i] } : {}) })) }),
  );
}

/** verify.js CHUNK_SIZE: public files are kept as raw blocks of this size */
export const CHUNK_SIZE = 256 * 1024;

/** Cuts a file into raw blocks (an empty file is one empty block), as the explorer does */
export function chunkFile(data: Uint8Array): Block[] {
  const out: Block[] = [];
  for (let o = 0; o < data.length || o === 0; o += CHUNK_SIZE) {
    const bytes = data.subarray(o, o + CHUNK_SIZE);
    out.push({ cid: rawCid(bytes), bytes });
    if (data.length === 0) break;
  }
  return out;
}
