-- CreateEnum
CREATE TYPE "AdOfferStatus" AS ENUM ('PENDING', 'COUNTERED', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'DELIVERED', 'DISPUTED', 'PAID');

-- CreateEnum
CREATE TYPE "AdKind" AS ENUM ('LIVE', 'SHORT', 'MENTION');

-- CreateEnum
CREATE TYPE "AdDepositStatus" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED');

-- AlterEnum
ALTER TYPE "WalletEntryType" ADD VALUE 'AD_PAYMENT';

-- CreateTable
CREATE TABLE "ad_campaigns" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "kind" "AdKind" NOT NULL DEFAULT 'LIVE',
    "productName" VARCHAR(80) NOT NULL,
    "say" VARCHAR(500) NOT NULL,
    "show" VARCHAR(300),
    "noSay" VARCHAR(300),
    "sendsProduct" BOOLEAN NOT NULL,
    "photos" TEXT[],
    "liveHours" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_offers" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "creatorId" TEXT NOT NULL,
    "status" "AdOfferStatus" NOT NULL DEFAULT 'PENDING',
    "price" INTEGER NOT NULL,
    "counterPrice" INTEGER,
    "liveAt" TIMESTAMP(3),
    "reserve" INTEGER NOT NULL,
    "paidCents" INTEGER,
    "liveSessionId" TEXT,
    "videoId" TEXT,
    "reviewUntil" TIMESTAMP(3),
    "disputeReason" VARCHAR(300),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ad_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_mentions" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "liveSessionId" TEXT NOT NULL,
    "viewers" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_deposits" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "receiptUrl" TEXT NOT NULL,
    "status" "AdDepositStatus" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ad_campaigns_storeId_createdAt_idx" ON "ad_campaigns"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "ad_offers_creatorId_status_idx" ON "ad_offers"("creatorId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ad_offers_campaignId_creatorId_key" ON "ad_offers"("campaignId", "creatorId");

-- CreateIndex
CREATE INDEX "ad_mentions_offerId_idx" ON "ad_mentions"("offerId");

-- CreateIndex
CREATE INDEX "ad_deposits_storeId_status_idx" ON "ad_deposits"("storeId", "status");

-- CreateIndex
CREATE INDEX "ad_deposits_status_createdAt_idx" ON "ad_deposits"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "ad_offers" ADD CONSTRAINT "ad_offers_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "ad_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ad_mentions" ADD CONSTRAINT "ad_mentions_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "ad_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

