-- Sucursales con cobro y stock propios, LIVE con varias tiendas, retos y compra de monedas en la web (aditiva).
-- CreateEnum
CREATE TYPE "CoinPurchaseStatus" AS ENUM ('PENDING', 'PAID');

-- CreateEnum
CREATE TYPE "ChallengeStatus" AS ENUM ('PENDING', 'TAKEN', 'ACCEPTED', 'DONE', 'GAVE_UP', 'REJECTED', 'EXPIRED', 'VOIDED');

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'TRANSFER';

-- AlterEnum
ALTER TYPE "ReportTargetType" ADD VALUE 'CHALLENGE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "WalletEntryType" ADD VALUE 'CHALLENGE_STAKE';
ALTER TYPE "WalletEntryType" ADD VALUE 'CHALLENGE_REFUND';
ALTER TYPE "WalletEntryType" ADD VALUE 'CHALLENGE_PRIZE';

-- AlterTable
ALTER TABLE "holds" ADD COLUMN     "branchId" TEXT;

-- AlterTable
ALTER TABLE "live_games" ADD COLUMN     "storeId" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "branchId" TEXT;

-- AlterTable
ALTER TABLE "store_members" ADD COLUMN     "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "bankAccount" VARCHAR(30),
ADD COLUMN     "bankHolder" VARCHAR(80),
ADD COLUMN     "bankName" VARCHAR(40),
ADD COLUMN     "branchPayments" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "plinName" VARCHAR(80),
ADD COLUMN     "yapeName" VARCHAR(80);

-- CreateTable
CREATE TABLE "live_sellers" (
    "liveSessionId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "branchId" TEXT,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "live_sellers_pkey" PRIMARY KEY ("liveSessionId","key")
);

-- CreateTable
CREATE TABLE "store_branches" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "yapeNumber" TEXT,
    "yapeName" VARCHAR(80),
    "plinNumber" TEXT,
    "plinName" VARCHAR(80),
    "bankName" VARCHAR(40),
    "bankAccount" VARCHAR(30),
    "bankHolder" VARCHAR(80),
    "whatsappNumber" TEXT,
    "pickupAddress" VARCHAR(200),
    "deliveryFee" DECIMAL(10,2),
    "deliveryArea" VARCHAR(120),
    "shippingFee" DECIMAL(10,2),
    "hours" VARCHAR(80),
    "discountPercent" INTEGER NOT NULL DEFAULT 0,
    "discountDays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "couponCode" VARCHAR(20),
    "couponAmount" DECIMAL(10,2),
    "couponMin" DECIMAL(10,2),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "store_branches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "branch_stock" (
    "branchId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "label" VARCHAR(70) NOT NULL DEFAULT '',
    "stock" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "branch_stock_pkey" PRIMARY KEY ("productId","branchId","label")
);

-- CreateTable
CREATE TABLE "coin_purchases" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "CoinPurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "chargeId" TEXT,
    "chargingAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "coin_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "challenges" (
    "id" TEXT NOT NULL,
    "liveSessionId" TEXT,
    "hostId" TEXT NOT NULL,
    "launcherId" TEXT,
    "platformId" TEXT,
    "text" VARCHAR(120) NOT NULL,
    "status" "ChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "pot" INTEGER NOT NULL DEFAULT 0,
    "prizePoints" INTEGER NOT NULL DEFAULT 0,
    "viewers" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "challenge_stakes" (
    "id" TEXT NOT NULL,
    "challengeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "challenge_stakes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "challenge_views" (
    "challengeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "seconds" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "challenge_views_pkey" PRIMARY KEY ("challengeId","userId")
);

-- CreateTable
CREATE TABLE "platform_challenges" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 1,
    "tiers" JSONB NOT NULL,
    "slots" INTEGER NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_sellers_storeId_idx" ON "live_sellers"("storeId");

-- CreateIndex
CREATE INDEX "store_branches_storeId_createdAt_idx" ON "store_branches"("storeId", "createdAt");

-- CreateIndex
CREATE INDEX "branch_stock_branchId_idx" ON "branch_stock"("branchId");

-- CreateIndex
CREATE UNIQUE INDEX "coin_purchases_chargeId_key" ON "coin_purchases"("chargeId");

-- CreateIndex
CREATE INDEX "coin_purchases_userId_createdAt_idx" ON "coin_purchases"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "challenges_liveSessionId_createdAt_idx" ON "challenges"("liveSessionId", "createdAt");

-- CreateIndex
CREATE INDEX "challenges_hostId_status_idx" ON "challenges"("hostId", "status");

-- CreateIndex
CREATE INDEX "challenges_status_expiresAt_idx" ON "challenges"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "challenges_platformId_hostId_key" ON "challenges"("platformId", "hostId");

-- CreateIndex
CREATE INDEX "challenge_stakes_challengeId_idx" ON "challenge_stakes"("challengeId");

-- CreateIndex
CREATE INDEX "platform_challenges_endsAt_idx" ON "platform_challenges"("endsAt");

-- AddForeignKey
ALTER TABLE "live_sellers" ADD CONSTRAINT "live_sellers_liveSessionId_fkey" FOREIGN KEY ("liveSessionId") REFERENCES "live_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_sellers" ADD CONSTRAINT "live_sellers_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_sellers" ADD CONSTRAINT "live_sellers_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "store_branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_branches" ADD CONSTRAINT "store_branches_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_stock" ADD CONSTRAINT "branch_stock_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "store_branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_stock" ADD CONSTRAINT "branch_stock_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "store_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coin_purchases" ADD CONSTRAINT "coin_purchases_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_liveSessionId_fkey" FOREIGN KEY ("liveSessionId") REFERENCES "live_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_launcherId_fkey" FOREIGN KEY ("launcherId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "platform_challenges"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenge_stakes" ADD CONSTRAINT "challenge_stakes_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "challenges"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenge_stakes" ADD CONSTRAINT "challenge_stakes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenge_views" ADD CONSTRAINT "challenge_views_challengeId_fkey" FOREIGN KEY ("challengeId") REFERENCES "challenges"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "holds" ADD CONSTRAINT "holds_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "store_branches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Reglas que Prisma no modela.
ALTER TABLE "branch_stock" ADD CONSTRAINT "branch_stock_nonnegative" CHECK ("stock" >= 0);
ALTER TABLE "store_branches" ADD CONSTRAINT "store_branches_discount_valid" CHECK ("discountPercent" BETWEEN 0 AND 70);
ALTER TABLE "challenge_stakes" ADD CONSTRAINT "challenge_stakes_positive" CHECK ("coins" > 0);
ALTER TABLE "coin_purchases" ADD CONSTRAINT "coin_purchases_positive" CHECK ("coins" > 0 AND "amountCents" > 0);
-- Un reto a la vez por LIVE: dos personas que lanzan en el mismo instante no pueden crear dos.
CREATE UNIQUE INDEX "challenges_one_open_per_live" ON "challenges"("liveSessionId") WHERE "status" IN ('PENDING', 'ACCEPTED');
