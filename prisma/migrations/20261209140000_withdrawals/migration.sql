-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('REQUESTED', 'PAID', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "WalletEntryType" ADD VALUE 'WITHDRAWAL';
ALTER TYPE "WalletEntryType" ADD VALUE 'WITHDRAWAL_REFUND';

-- CreateTable
CREATE TABLE "payout_accounts" (
    "userId" TEXT NOT NULL,
    "fullName" VARCHAR(120) NOT NULL,
    "dni" VARCHAR(8) NOT NULL,
    "bank" VARCHAR(40) NOT NULL,
    "accountNumber" VARCHAR(20) NOT NULL,
    "selfieDocId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payout_accounts_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "withdrawals" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'REQUESTED',
    "final" BOOLEAN NOT NULL DEFAULT false,
    "payableFrom" TIMESTAMP(3) NOT NULL,
    "fullName" VARCHAR(120) NOT NULL,
    "dni" VARCHAR(8) NOT NULL,
    "bank" VARCHAR(40) NOT NULL,
    "accountNumber" VARCHAR(20) NOT NULL,
    "selfieDocId" TEXT NOT NULL,
    "operationNumber" VARCHAR(40),
    "note" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "withdrawals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "withdrawals_status_createdAt_idx" ON "withdrawals"("status", "createdAt");

-- CreateIndex
CREATE INDEX "withdrawals_userId_createdAt_idx" ON "withdrawals"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

