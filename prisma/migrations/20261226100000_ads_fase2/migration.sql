-- CreateEnum
CREATE TYPE "AdRefundStatus" AS ENUM ('PENDING', 'PAID', 'REJECTED');

-- AlterEnum
ALTER TYPE "AdOfferStatus" ADD VALUE 'RUNNING';

-- AlterTable
ALTER TABLE "videos" ADD COLUMN     "adLabel" TEXT;

-- AlterTable
ALTER TABLE "ad_campaigns" ADD COLUMN     "niche" TEXT,
ADD COLUMN     "objective" VARCHAR(20),
ADD COLUMN     "perView" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "productId" TEXT;

-- AlterTable
ALTER TABLE "ad_offers" ADD COLUMN     "changeNote" VARCHAR(300),
ADD COLUMN     "runningSince" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ad_refunds" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "bank" VARCHAR(40) NOT NULL,
    "account" VARCHAR(30) NOT NULL,
    "holder" VARCHAR(80) NOT NULL,
    "status" "AdRefundStatus" NOT NULL DEFAULT 'PENDING',
    "operation" VARCHAR(80),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_creator_settings" (
    "userId" TEXT NOT NULL,
    "maxActive" INTEGER NOT NULL DEFAULT 3,
    "receiving" BOOLEAN NOT NULL DEFAULT true,
    "autoAds" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ad_creator_settings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "ad_promos" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "videoId" TEXT,
    "budget" INTEGER NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "inShorts" BOOLEAN NOT NULL,
    "inSearch" BOOLEAN NOT NULL,
    "inLive" BOOLEAN NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_promos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ad_promo_views" (
    "promoId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "liveId" TEXT,
    "hostId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ad_promo_views_pkey" PRIMARY KEY ("promoId","userId","day")
);

-- CreateIndex
CREATE INDEX "ad_refunds_storeId_status_idx" ON "ad_refunds"("storeId", "status");

-- CreateIndex
CREATE INDEX "ad_refunds_status_createdAt_idx" ON "ad_refunds"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ad_promos_storeId_idx" ON "ad_promos"("storeId");

-- CreateIndex
CREATE INDEX "ad_promos_active_idx" ON "ad_promos"("active");

-- CreateIndex
CREATE INDEX "ad_promo_views_liveId_hostId_idx" ON "ad_promo_views"("liveId", "hostId");

