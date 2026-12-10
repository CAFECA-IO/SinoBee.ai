import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { useTestDb } from "./helpers/testdb";
import { StubEvm } from "./helpers/stub-evm";

useTestDb();
const chain = new StubEvm(28222);
const WALLET = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba";
const pkcs8 = () => generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const KEY1 = pkcs8();

let db: typeof import("../src/lib/db").db;
let notary: typeof import("../src/lib/notary");
let receipt: typeof import("../src/lib/notary/receipt");
let keys: typeof import("../src/lib/notary/keys");
let nchain: typeof import("../src/lib/notary/chain");
let certs: typeof import("../src/lib/boltchain/certificates");
let wallet = "";

before(async () => {
  await chain.start();
  Object.assign(process.env, { NOTARY_SIGNING_KEY: KEY1, NOTARY_WALLET_KEY: WALLET, NOTARY_RPC_URL: chain.url, NOTARY_CHAIN_ID: "28222", PUBLIC_ORIGIN: "https://sinobee.ai", NOTARY_LOW_BALANCE_WEI: "1000" });
  ({ db } = await import("../src/lib/db"));
  notary = await import("../src/lib/notary");
  receipt = await import("../src/lib/notary/receipt");
  keys = await import("../src/lib/notary/keys");
  nchain = await import("../src/lib/notary/chain");
  certs = await import("../src/lib/boltchain/certificates");
  wallet = nchain.anchorAccount().address.toLowerCase();
  chain.balances.set(wallet, 10n ** 18n);
});
after(() => chain.stop());

const files = (s: string) => [certs.hashFile(Buffer.from(s)), certs.hashFile(Buffer.from(`${s}-md`))];

test("Merkle batches: every leaf's proof leads to the root, for any batch size", () => {
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const leaves = Array.from({ length: n }, (_, i) => receipt.leafOf(`r${i}`));
    const root = receipt.batchRoot(leaves);
    leaves.forEach((l, i) => assert.equal(receipt.rootFromProof(l, receipt.batchProof(leaves, i)), root, `n=${n} i=${i}`));
    assert.notEqual(receipt.rootFromProof(receipt.leafOf("other"), receipt.batchProof(leaves, 0)), n > 0 ? root : "");
  }
  const data = receipt.encodeAnchor(7, `0x${"ab".repeat(32)}`, 42);
  assert.deepEqual(receipt.decodeAnchor(data), { seq: 7, root: `0x${"ab".repeat(32)}`, count: 42 });
  assert.equal(receipt.decodeAnchor("0x1234"), null);
});

test("a receipt is signed at once: the target gets its code, the signature verifies, tampering does not", async () => {
  const u = await db.user.create({ data: { account: "0x" + "1".repeat(40), publisher: "p" } });
  const sk = await db.skill.create({ data: { publisherId: u.id, name: "s", description: "d" } });
  const v = await db.skillVersion.create({ data: { skillId: sk.id, version: "1.0.0", contentHash: "sha256:x", bundleKey: "k", bundleSize: 1, manifest: {}, skillMd: "# md", files: {} } });
  const f = files("bundle");
  const a = await notary.requestAnchor("skill-version", v.id, f);
  assert.equal(a.status, "signed");
  assert.match(a.code!, /^[0-9A-HJKMNP-TV-Z]{16}$/);
  assert.equal((await db.skillVersion.findUniqueOrThrow({ where: { id: v.id } })).anchorCode, a.code);
  const r = JSON.parse(a.receipt!);
  assert.equal(r.type, "sinobee-notary-receipt");
  assert.equal(r.issuer, "https://sinobee.ai");
  assert.equal(r.root, certs.rootOf(f));
  assert.deepEqual(r.files, f);
  assert.equal(receipt.receiptText(r), a.receipt, "stored text is the canonical form");
  assert.ok(keys.verifyReceiptText(a.receipt!, a.signature!, a.keyId!));
  assert.ok(!keys.verifyReceiptText(a.receipt!.replace(r.files[0].sha256, `0x${"0".repeat(64)}`), a.signature!, a.keyId!));
  // idempotent per target: same code, not re-signed
  const again = await notary.requestAnchor("skill-version", v.id, files("other"));
  assert.equal(again.code, a.code);
  assert.equal(again.signature, a.signature);
});

test("Boltchain-era certificates keep their codes and are re-signed with the old transaction as history", async () => {
  const issuedAt = new Date("2026-10-20T00:00:00Z");
  const old = await db.anchor.create({
    data: { targetType: "tool-version", targetId: "tv-old", code: "0123456789ABCDEF", salt: `0x${"22".repeat(32)}`, files: files("tool") as object, status: "issued", txHash: `0x${"cd".repeat(32)}`, issuedAt },
  });
  const waiting = await db.anchor.create({ data: { targetType: "share", targetId: "sh-wait", salt: `0x${"33".repeat(32)}`, files: files("share") as object } });
  assert.equal(await notary.signPending(), 2);
  const o = await db.anchor.findUniqueOrThrow({ where: { id: old.id } });
  assert.equal(o.code, "0123456789ABCDEF");
  assert.equal(o.status, "signed");
  assert.deepEqual(JSON.parse(o.receipt!).legacy, { chain: "boltchain", chainId: 8018, txHash: `0x${"cd".repeat(32)}`, issuedAt: issuedAt.toISOString() });
  const w = await db.anchor.findUniqueOrThrow({ where: { id: waiting.id } });
  assert.equal(w.status, "signed");
  assert.equal(w.code, receipt.newCode(certs.rootOf(files("share")), w.salt as `0x${string}`));
});

test("receipts are batched, anchored on BorgChain as a self-transaction, confirmed once mined, and verifiable from the chain", async () => {
  const b = await notary.makeBatch(new Date(), true);
  assert.ok(b);
  assert.equal(b!.seq, 1);
  assert.equal(b!.count, 3);
  assert.equal(await notary.makeBatch(new Date()), null, "at most one batch per interval");

  await notary.notaryTick();
  const sent = await db.notaryBatch.findUniqueOrThrow({ where: { seq: 1 } });
  assert.equal(sent.status, "sent");
  const tx = chain.txs.get(sent.txHash as `0x${string}`)!;
  assert.equal(tx.from, wallet);
  assert.equal(tx.to, wallet, "a transaction to itself, value 0");

  chain.mine();
  await notary.notaryTick();
  const done = await db.notaryBatch.findUniqueOrThrow({ where: { seq: 1 } });
  assert.equal(done.status, "anchored");
  assert.equal(done.blockNumber, chain.height);
  assert.equal(await db.anchor.count({ where: { batchSeq: 1, status: "anchored" } }), 3);

  // independent check, as a third party would: read the transaction, decode the batch, follow the proof
  const any = await db.anchor.findFirstOrThrow({ where: { batchSeq: 1 } });
  const v = (await notary.verification(certs.formatCode(any.code!).toLowerCase()))!;
  assert.ok(v.signatureOk);
  assert.equal(v.batch!.status, "anchored");
  const onChain = (await nchain.readAnchor(v.batch!.txHash as `0x${string}`))!;
  assert.equal(onChain.seq, 1);
  assert.equal(onChain.count, 3);
  assert.equal(onChain.from.toLowerCase(), v.anchorAddress!.toLowerCase());
  assert.equal(receipt.rootFromProof(receipt.leafOf(v.text), v.proof), onChain.root);
  assert.equal(v.delayHours, null);
});

test("a chain outage only delays anchoring: receipts stay valid, the batch is retried and sent once the chain is back", async () => {
  const later = new Date(Date.now() + 2 * 3600_000);
  await notary.requestAnchor("tool-version", "tv-new", files("new tool"));
  chain.failSend = "insufficient funds for gas * price + value";
  await notary.notaryTick(later);
  const b = await db.notaryBatch.findUniqueOrThrow({ where: { seq: 2 } });
  assert.equal(b.status, "pending");
  assert.match(b.error ?? "", /insufficient funds/);
  const a = await db.anchor.findUniqueOrThrow({ where: { targetType_targetId: { targetType: "tool-version", targetId: "tv-new" } } });
  const v = (await notary.verification(a.code!, new Date(Date.now() + 5 * 3600_000)))!;
  assert.ok(v.signatureOk, "still valid");
  assert.ok(v.delayHours! >= 4, "shown as late");

  chain.failSend = null;
  await db.notaryBatch.update({ where: { id: b.id }, data: { nextTryAt: new Date() } });
  await notary.notaryTick(later);
  chain.mine();
  await notary.notaryTick(later);
  assert.equal((await db.notaryBatch.findUniqueOrThrow({ where: { seq: 2 } })).status, "anchored");
});

test("a transaction that is never mined is sent again; one on the wrong chain is refused", async () => {
  await notary.requestAnchor("tool-version", "tv-lost", files("lost"));
  const t0 = new Date(Date.now() + 4 * 3600_000);
  await notary.notaryTick(t0);
  const b = await db.notaryBatch.findUniqueOrThrow({ where: { seq: 3 } });
  assert.equal(b.status, "sent", b.error ?? "");
  chain.pool = []; // dropped from the pool
  chain.txs.delete(b.txHash as `0x${string}`);
  await notary.confirmBatches(new Date(b.sentAt!.getTime() + 31 * 60_000));
  const again = await db.notaryBatch.findUniqueOrThrow({ where: { seq: 3 } });
  assert.equal(again.status, "pending");
  assert.equal(again.txHash, null);

  process.env.NOTARY_CHAIN_ID = "8018";
  try {
    await assert.rejects(nchain.sendAnchor(3, again.root as `0x${string}`, again.count), /chain 28222, expected 8018/);
  } finally {
    process.env.NOTARY_CHAIN_ID = "28222";
  }
});

test("rotating the key: receipts signed with a previous key still verify once it is listed", async () => {
  const a = await db.anchor.findFirstOrThrow({ where: { targetType: "skill-version" } });
  const oldPub = keys.notaryPublicKey()!;
  process.env.NOTARY_SIGNING_KEY = pkcs8();
  try {
    assert.equal(keys.verifyReceiptText(a.receipt!, a.signature!, a.keyId!), false, "unknown key id");
    process.env.NOTARY_PREVIOUS_KEYS = oldPub;
    assert.equal(keys.verifyReceiptText(a.receipt!, a.signature!, a.keyId!), true);
    assert.equal(keys.notaryPublicKeys().length, 2);
  } finally {
    process.env.NOTARY_SIGNING_KEY = KEY1;
    delete process.env.NOTARY_PREVIOUS_KEYS;
  }
});

test("a low anchoring balance notifies admins once a day", async () => {
  const admin = await db.user.create({ data: { account: "0x" + "a".repeat(40), isAdmin: true } });
  chain.balances.set(wallet, 10n);
  await notary.checkBalance();
  await notary.checkBalance();
  assert.equal(await db.notification.count({ where: { userId: admin.id, type: "notary.low_balance" } }), 1);
});
