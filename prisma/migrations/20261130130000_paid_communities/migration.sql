-- CreateEnum
CREATE TYPE "CommunityPaymentStatus" AS ENUM ('UNDER_REVIEW', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "communities" ADD COLUMN     "plinNumber" TEXT,
ADD COLUMN     "price" DECIMAL(10,2),
ADD COLUMN     "yapeNumber" TEXT;

-- AlterTable
ALTER TABLE "community_members" ADD COLUMN     "paidUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "community_payments" (
    "id" TEXT NOT NULL,
    "communityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "method" "PaymentMethod" NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'MANUAL',
    "providerRef" TEXT,
    "evidenceUrl" TEXT,
    "status" "CommunityPaymentStatus" NOT NULL DEFAULT 'UNDER_REVIEW',
    "periodEnd" TIMESTAMP(3),
    "reason" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "community_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "community_payments_providerRef_key" ON "community_payments"("providerRef");

-- CreateIndex
CREATE INDEX "community_payments_communityId_status_idx" ON "community_payments"("communityId", "status");

-- CreateIndex
CREATE INDEX "community_payments_userId_communityId_idx" ON "community_payments"("userId", "communityId");

-- AddForeignKey
ALTER TABLE "community_payments" ADD CONSTRAINT "community_payments_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "communities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "community_payments" ADD CONSTRAINT "community_payments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

