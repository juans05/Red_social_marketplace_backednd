-- Libro de Reclamaciones virtual de Tapza (Ley 29571 arts. 150-151 modificados por la Ley 32495; DS 011-2011-PCM).
-- El id serial es el número correlativo de la hoja. Se conserva al menos 2 años.
CREATE TYPE "ComplaintKind" AS ENUM ('RECLAMO', 'QUEJA');

CREATE TABLE "complaints" (
    "id" SERIAL NOT NULL,
    "kind" "ComplaintKind" NOT NULL,
    "fullName" TEXT NOT NULL,
    "docNumber" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT NOT NULL,
    "guardianName" TEXT,
    "itemType" TEXT NOT NULL,
    "amount" DECIMAL(12,2),
    "itemDescription" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "request" TEXT NOT NULL,
    "userId" TEXT,
    "response" TEXT,
    "respondedAt" TIMESTAMP(3),
    "respondedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "complaints_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "complaints_respondedAt_createdAt_idx" ON "complaints"("respondedAt", "createdAt");
