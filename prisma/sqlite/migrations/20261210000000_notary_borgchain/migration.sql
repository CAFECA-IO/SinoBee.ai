-- AlterTable
ALTER TABLE "Anchor" ADD COLUMN "receipt" TEXT;
ALTER TABLE "Anchor" ADD COLUMN "signature" TEXT;
ALTER TABLE "Anchor" ADD COLUMN "keyId" TEXT;
ALTER TABLE "Anchor" ADD COLUMN "signedAt" DATETIME;
ALTER TABLE "Anchor" ADD COLUMN "batchSeq" INTEGER;
ALTER TABLE "Anchor" ADD COLUMN "leafIndex" INTEGER;

-- CreateTable
CREATE TABLE "NotaryBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seq" INTEGER NOT NULL,
    "root" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "chainId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "txHash" TEXT,
    "blockNumber" BIGINT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME,
    "anchoredAt" DATETIME
);

-- CreateIndex
CREATE INDEX "Anchor_batchSeq_idx" ON "Anchor"("batchSeq");

-- CreateIndex
CREATE UNIQUE INDEX "NotaryBatch_seq_key" ON "NotaryBatch"("seq");

-- CreateIndex
CREATE INDEX "NotaryBatch_status_nextTryAt_idx" ON "NotaryBatch"("status", "nextTryAt");
