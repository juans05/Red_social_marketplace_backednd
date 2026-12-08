-- Documentos para verificar una tienda (RUC opcional, selfie con DNI, fotos del negocio) y motivo de rechazo.
ALTER TABLE "stores" ADD COLUMN "ruc" VARCHAR(11),
ADD COLUMN "selfieDocId" TEXT,
ADD COLUMN "businessPhotoIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "verificationNote" VARCHAR(300);
