-- Opciones del autor al publicar un short y conteo de veces compartido (aditiva).
ALTER TABLE "videos"
  ADD COLUMN "commentsOff" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hideLikes" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "hideShares" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "shareCount" INTEGER NOT NULL DEFAULT 0;
