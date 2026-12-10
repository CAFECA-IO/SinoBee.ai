import { randomBytes } from "node:crypto";
import { toHex, type Hex } from "viem";
import { config } from "../config";
import { db } from "../db";
import { type FileHash } from "../boltchain/certificates";
import { notaryPublicKeys, signReceiptText, verifyReceiptText } from "./keys";
import { batchProof, batchRoot, leafOf, makeReceipt, receiptText, type ProofStep, type Receipt } from "./receipt";
import { certPath } from "./paths";
import { anchorAddress, anchorBalance, anchorReceipt, sendAnchor, txUrl } from "./chain";

/**
 * Notary (replaces the Boltchain Certificates contract, following CAFECA's move to BorgChain):
 *  1. requestAnchor signs a receipt at once — the badge and the verify page work immediately;
 *  2. every notary.batchMinutes the new receipts become one batch whose Merkle root is written to BorgChain;
 *  3. the batch is confirmed once mined; a chain outage only delays step 2–3 ("上鏈延遲"), receipts stay valid.
 * Certificates issued on the Boltchain testnet keep their codes: they are re-signed with the old transaction as
 * history and anchored on BorgChain like any new receipt.
 */
const log = (...a: unknown[]) => console.log(new Date().toISOString(), "[notary]", ...a);
/** viem errors put the node's own message in `details` (the first line is only "Missing or invalid parameters.") */
const msg = (e: unknown) => {
  const x = e as { details?: string; shortMessage?: string; message?: string };
  return String((x && (x.details || x.shortMessage || x.message)) ?? e).split("\n")[0].slice(0, 500);
};
const backoff = (attempts: number) => new Date(Date.now() + Math.min(3600, 60 * 2 ** Math.min(attempts, 6)) * 1000);
/** batch leaves per transaction */
export const MAX_BATCH = 4096;
/** a sent anchor that is still unknown after this long is sent again */
const RESEND_AFTER_MS = 30 * 60_000;

export const newSalt = () => toHex(randomBytes(32));
/** Public verify page of a receipt (zh-TW by default; /en/verify/… for English) */
export const certUrl = (code: string) => `${config.origin}${certPath(code)}`;
export { certPath };

export type AnchorRow = NonNullable<Awaited<ReturnType<typeof db.anchor.findFirst>>>;

/**
 * Notarize content hashes for a target (idempotent per target). Signed at once when the notary key exists; otherwise
 * queued and signed by the worker once it does. `publicFiles`: the content itself is public (legal documents).
 */
export async function requestAnchor(targetType: string, targetId: string, files: FileHash[], opts: { publicFiles?: boolean } = {}) {
  const publicFiles = !!opts.publicFiles;
  let row = await db.anchor.upsert({
    where: { targetType_targetId: { targetType, targetId } },
    create: { targetType, targetId, salt: newSalt(), files: files as unknown as object, publicFiles },
    update: {},
  });
  if (publicFiles && !row.publicFiles && !row.signature) row = await db.anchor.update({ where: { id: row.id }, data: { publicFiles: true } });
  if (!row.signature && config.notary.enabled) row = await signAnchor(row);
  return row;
}

/** Signs one anchor's receipt and records the code on its target */
export async function signAnchor(a: AnchorRow, now = new Date()): Promise<AnchorRow> {
  const legacy = a.status === "issued" && a.code;
  const receipt = makeReceipt({
    issuer: config.origin,
    files: a.files as unknown as FileHash[],
    salt: a.salt as Hex,
    code: legacy ? a.code! : undefined,
    issuedAt: now,
    public: a.publicFiles,
    legacy: legacy ? { chain: "boltchain", chainId: 8018, txHash: a.txHash, issuedAt: a.issuedAt?.toISOString() ?? null } : undefined,
  });
  const text = receiptText(receipt);
  const { signature, keyId } = signReceiptText(text);
  const n = await db.anchor.updateMany({
    where: { id: a.id, signature: null },
    data: { code: receipt.code, root: receipt.root, receipt: text, signature, keyId, signedAt: now, status: "signed", error: null },
  });
  const row = await db.anchor.findUniqueOrThrow({ where: { id: a.id } });
  if (n.count) await onSigned(row.targetType, row.targetId, row.code!);
  return row;
}

async function onSigned(targetType: string, targetId: string, code: string) {
  if (targetType === "tool-version") await db.toolVersion.updateMany({ where: { id: targetId }, data: { anchorCode: code } });
  if (targetType === "share") await db.conversationShare.updateMany({ where: { id: targetId }, data: { anchorCode: code } });
  if (targetType === "skill-version") await db.skillVersion.updateMany({ where: { id: targetId }, data: { anchorCode: code } });
  if (targetType === "legal") await db.legalVersion.updateMany({ where: { id: targetId }, data: { anchorCode: code } });
}

/** Receipts still to sign: requested before the key existed, or Boltchain-era certificates */
export async function signPending(limit = 100) {
  if (!config.notary.enabled) return 0;
  const rows = await db.anchor.findMany({ where: { signature: null, status: { in: ["pending", "issued"] } }, orderBy: { createdAt: "asc" }, take: limit });
  for (const a of rows) {
    try {
      await signAnchor(a);
    } catch (e) {
      await db.anchor.update({ where: { id: a.id }, data: { error: msg(e), attempts: { increment: 1 } } });
      log(`sign ${a.targetType}/${a.targetId} failed: ${msg(e)}`);
    }
  }
  if (rows.length) log(`signed ${rows.length} receipts`);
  return rows.length;
}

/** Leaves of a batch, in order */
async function leavesOf(seq: number): Promise<Hex[]> {
  const rows = await db.anchor.findMany({ where: { batchSeq: seq }, orderBy: { leafIndex: "asc" }, select: { receipt: true } });
  return rows.map((r) => leafOf(r.receipt!));
}

/** Closes a batch of the receipts not yet in one, at most every notary.batchMinutes (force: now) */
export async function makeBatch(now = new Date(), force = false) {
  const last = await db.notaryBatch.findFirst({ orderBy: { seq: "desc" } });
  if (!force && last && now.getTime() - last.createdAt.getTime() < config.notary.batchMinutes * 60_000) return null;
  const rows = await db.anchor.findMany({ where: { signature: { not: null }, batchSeq: null }, orderBy: [{ signedAt: "asc" }, { id: "asc" }], take: MAX_BATCH, select: { id: true, receipt: true } });
  if (!rows.length) return null;
  const seq = (last?.seq ?? 0) + 1;
  const root = batchRoot(rows.map((r) => leafOf(r.receipt!)));
  return db.$transaction(async (tx) => {
    const b = await tx.notaryBatch.create({ data: { seq, root, count: rows.length, chainId: config.notary.chainId, createdAt: now } });
    for (const [i, r] of rows.entries()) {
      const n = await tx.anchor.updateMany({ where: { id: r.id, batchSeq: null }, data: { batchSeq: seq, leafIndex: i } });
      if (n.count !== 1) throw new Error("a receipt was batched twice");
    }
    log(`batch #${seq}: ${rows.length} receipts, root ${root}`);
    return b;
  });
}

/** Writes due batches to BorgChain, oldest first */
export async function sendBatches(now = new Date(), limit = 3) {
  const due = await db.notaryBatch.findMany({ where: { status: "pending", nextTryAt: { lte: now } }, orderBy: { seq: "asc" }, take: limit });
  for (const b of due) {
    try {
      const hash = await sendAnchor(b.seq, b.root as Hex, b.count);
      await db.notaryBatch.update({ where: { id: b.id }, data: { status: "sent", txHash: hash, sentAt: now, error: null } });
      log(`batch #${b.seq} sent: ${hash}`);
    } catch (e) {
      await db.notaryBatch.update({ where: { id: b.id }, data: { attempts: { increment: 1 }, nextTryAt: backoff(b.attempts + 1), error: msg(e) } });
      log(`batch #${b.seq} not sent: ${msg(e)}`);
      break; // keep the order: later batches wait for this one
    }
  }
}

/** Marks mined batches (and their receipts) anchored; sends again what failed or got lost */
export async function confirmBatches(now = new Date()) {
  const sent = await db.notaryBatch.findMany({ where: { status: "sent" }, orderBy: { seq: "asc" } });
  for (const b of sent) {
    const r = await anchorReceipt(b.txHash as Hex);
    if (r?.ok) {
      await db.$transaction([
        db.notaryBatch.update({ where: { id: b.id }, data: { status: "anchored", blockNumber: r.blockNumber, anchoredAt: now, error: null } }),
        db.anchor.updateMany({ where: { batchSeq: b.seq }, data: { status: "anchored" } }),
      ]);
      log(`batch #${b.seq} anchored in block ${r.blockNumber}`);
    } else if (r && !r.ok) {
      await db.notaryBatch.update({ where: { id: b.id }, data: { status: "pending", txHash: null, attempts: { increment: 1 }, nextTryAt: backoff(b.attempts + 1), error: "transaction reverted" } });
    } else if (b.sentAt && now.getTime() - b.sentAt.getTime() > RESEND_AFTER_MS) {
      await db.notaryBatch.update({ where: { id: b.id }, data: { status: "pending", txHash: null, nextTryAt: now, error: `not mined after ${RESEND_AFTER_MS / 60_000} min; sending again` } });
    }
  }
}

/** Tells admins (once a day) that the anchoring wallet needs nanite */
export async function checkBalance() {
  const bal = await anchorBalance();
  if (bal >= BigInt(config.notary.lowBalanceWei)) return bal;
  const since = new Date(Date.now() - 86400_000);
  const admins = await db.user.findMany({ where: { isAdmin: true } });
  const { notify } = await import("../notify");
  for (const a of admins) {
    if (await db.notification.count({ where: { userId: a.id, type: "notary.low_balance", createdAt: { gt: since } } })) continue;
    await notify(a.id, {
      type: "notary.low_balance",
      title: "BorgChain notary wallet is running low",
      body: `${anchorAddress()} holds ${Number(bal / 10n ** 12n) / 1e6} nanite. Receipts stay valid; anchoring waits until it is topped up.`,
      link: "/admin?tab=storage",
    }).catch(() => undefined);
  }
  return bal;
}

let lastChainError: string | null = null;

/** One pass (worker, every minute): sign, batch, anchor, confirm */
export async function notaryTick(now = new Date()) {
  if (!config.notary.enabled) return;
  await signPending().catch((e) => log(`sign: ${msg(e)}`));
  await makeBatch(now).catch((e) => log(`batch: ${msg(e)}`));
  if (!config.notary.anchoring) return;
  try {
    await sendBatches(now);
    await confirmBatches(now);
    await checkBalance();
    if (lastChainError) log("BorgChain reachable again");
    lastChainError = null;
  } catch (e) {
    if (msg(e) !== lastChainError) log(`BorgChain: ${msg(e)}`);
    lastChainError = msg(e);
  }
}

export type Verification = {
  receipt: Receipt;
  text: string;
  signature: string;
  keyId: string;
  signatureOk: boolean;
  publicKey: string | null;
  targetType: string;
  /** link to the content itself (public receipts only) */
  contentUrl: string | null;
  leaf: Hex | null;
  proof: ProofStep[];
  batch: { seq: number; root: string; count: number; status: string; txHash: string | null; txUrl: string | null; blockNumber: string | null; anchoredAt: string | null; chainId: number } | null;
  anchorAddress: string | null;
  /** hours since signing while not anchored yet beyond the usual interval */
  delayHours: number | null;
};

/** Everything the verify page and API show for a code (null: no such receipt) */
export async function verification(codeIn: string, now = new Date()): Promise<Verification | null> {
  const code = codeIn.replace(/[-\s]/g, "").toUpperCase();
  const a = await db.anchor.findUnique({ where: { code } });
  if (!a?.receipt || !a.signature || !a.keyId) return null;
  const batch = a.batchSeq != null ? await db.notaryBatch.findUnique({ where: { seq: a.batchSeq } }) : null;
  const leaf = leafOf(a.receipt);
  const proof = batch && a.leafIndex != null ? batchProof(await leavesOf(batch.seq), a.leafIndex) : [];
  const waited = a.signedAt ? (now.getTime() - a.signedAt.getTime()) / 3600_000 : 0;
  const late = batch?.status !== "anchored" && waited * 60 > config.notary.batchMinutes + 30;
  return {
    receipt: JSON.parse(a.receipt) as Receipt,
    text: a.receipt,
    signature: a.signature,
    keyId: a.keyId,
    signatureOk: verifyReceiptText(a.receipt, a.signature, a.keyId),
    publicKey: notaryPublicKeys().find((k) => k.keyId === a.keyId)?.key ?? null,
    targetType: a.targetType,
    contentUrl: a.publicFiles && a.targetType === "legal" ? `/api/legal/${a.targetId}` : null,
    leaf,
    proof,
    batch: batch
      ? {
          seq: batch.seq, root: batch.root, count: batch.count, status: batch.status, txHash: batch.txHash, txUrl: batch.txHash ? txUrl(batch.txHash) : null,
          blockNumber: batch.blockNumber?.toString() ?? null, anchoredAt: batch.anchoredAt?.toISOString() ?? null, chainId: batch.chainId,
        }
      : null,
    anchorAddress: config.notary.anchoring ? anchorAddress() : null,
    delayHours: late ? Math.floor(waited) : null,
  };
}

/** Admin status */
export async function notaryStatus() {
  const [anchors, batches, waiting, lastAnchored] = await Promise.all([
    db.anchor.groupBy({ by: ["status"], _count: { _all: true } }),
    db.notaryBatch.groupBy({ by: ["status"], _count: { _all: true } }),
    db.anchor.findFirst({ where: { signature: { not: null }, status: { not: "anchored" } }, orderBy: { signedAt: "asc" }, select: { signedAt: true } }),
    db.notaryBatch.findFirst({ where: { status: "anchored" }, orderBy: { seq: "desc" } }),
  ]);
  const failing = await db.notaryBatch.findFirst({ where: { status: "pending", error: { not: null } }, orderBy: { seq: "asc" } });
  const base = {
    enabled: config.notary.enabled,
    anchoring: config.notary.anchoring,
    chainId: config.notary.chainId,
    explorer: config.notary.explorer,
    keyId: notaryPublicKeys()[0]?.keyId ?? null,
    anchors: anchors.map((g) => ({ status: g.status, n: g._count._all })),
    batches: batches.map((g) => ({ status: g.status, n: g._count._all })),
    oldestWaiting: waiting?.signedAt?.toISOString() ?? null,
    lastAnchored: lastAnchored ? { seq: lastAnchored.seq, txHash: lastAnchored.txHash, at: lastAnchored.anchoredAt?.toISOString() ?? null } : null,
    error: failing?.error ?? null,
  };
  if (!config.notary.anchoring) return base;
  const wallet = anchorAddress()!;
  try {
    const balance = await anchorBalance();
    return { ...base, wallet, balance: balance.toString(), low: balance < BigInt(config.notary.lowBalanceWei) };
  } catch (e) {
    return { ...base, wallet, error: `BorgChain: ${msg(e)}` };
  }
}
