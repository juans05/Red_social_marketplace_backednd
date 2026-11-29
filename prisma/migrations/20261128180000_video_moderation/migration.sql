-- Moderación de videos: revisión previa, declaración de derechos, huella anti-resubida,
-- denuncias tipificadas (incluye derechos de autor) y strikes ligados al video.

CREATE TYPE "ReportReason" AS ENUM ('COPYRIGHT', 'SEXUAL_CONTENT', 'MINOR_SAFETY', 'VIOLENCE', 'HATE', 'HARASSMENT', 'SCAM', 'ILLEGAL_GOODS', 'SPAM', 'OTHER');

-- PostgreSQL 12+ admite varios ADD VALUE en una migración (el servidor es 14).
ALTER TYPE "VideoStatus" ADD VALUE 'PENDING_REVIEW';
ALTER TYPE "VideoStatus" ADD VALUE 'REJECTED';

ALTER TABLE "moderation_actions" ADD COLUMN "videoId" TEXT;
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "videos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Cambio de tipo en sitio (no DROP/ADD): si hubiera un motivo fuera de la lista, la migración falla en vez de perder datos.
ALTER TABLE "reports" ALTER COLUMN "reason" TYPE "ReportReason" USING "reason"::"ReportReason";
ALTER TABLE "reports" ADD COLUMN "copyrightClaim" JSONB;
CREATE UNIQUE INDEX "reports_reporterId_targetType_targetId_key" ON "reports"("reporterId", "targetType", "targetId");

ALTER TABLE "videos" ADD COLUMN "fingerprint" TEXT,
ADD COLUMN "reviewFlags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "reviewNote" TEXT,
ADD COLUMN "reviewedAt" TIMESTAMP(3),
ADD COLUMN "reviewedById" TEXT,
ADD COLUMN "rightsDeclaredAt" TIMESTAMP(3);
CREATE INDEX "videos_fingerprint_idx" ON "videos"("fingerprint");
