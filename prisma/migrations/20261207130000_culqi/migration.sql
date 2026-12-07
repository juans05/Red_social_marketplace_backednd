-- Membresías cobradas con Culqi en la cuenta de cada dueño; Tapza registra su comisión por pago.
ALTER TYPE "PaymentMethod" ADD VALUE 'CULQI';
ALTER TABLE "communities" ADD COLUMN "culqiPublicKey" TEXT, ADD COLUMN "culqiSecretEnc" TEXT;
ALTER TABLE "community_payments" ADD COLUMN "commission" DECIMAL(10,2);
