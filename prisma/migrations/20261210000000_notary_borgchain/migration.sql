-- AlterTable
ALTER TABLE "Anchor" ADD COLUMN     "batchSeq" INTEGER,
ADD COLUMN     "keyId" TEXT,
ADD COLUMN     "leafIndex" INTEGER,
ADD COLUMN     "receipt" TEXT,
ADD COLUMN     "signature" TEXT,
ADD COLUMN     "signedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NotaryBatch" (
    "id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "root" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "chainId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "txHash" TEXT,
    "blockNumber" BIGINT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextTryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "anchoredAt" TIMESTAMP(3),

    CONSTRAINT "NotaryBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Anchor_batchSeq_idx" ON "Anchor"("batchSeq");

-- CreateIndex
CREATE UNIQUE INDEX "NotaryBatch_seq_key" ON "NotaryBatch"("seq");

-- CreateIndex
CREATE INDEX "NotaryBatch_status_nextTryAt_idx" ON "NotaryBatch"("status", "nextTryAt");
