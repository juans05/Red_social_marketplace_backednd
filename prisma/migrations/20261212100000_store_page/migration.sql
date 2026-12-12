-- Página de la tienda (aditiva): portada, color, destacados, perfil, pestaña de cada producto y contador de toques.
-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "coverUrl" TEXT,
ADD COLUMN     "featuredProductIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "profile" JSONB,
ADD COLUMN     "themeColor" VARCHAR(7);

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "collection" VARCHAR(30);

-- CreateTable
CREATE TABLE "store_taps" (
    "storeId" TEXT NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "store_taps_pkey" PRIMARY KEY ("storeId","kind","day")
);

-- AddForeignKey
ALTER TABLE "store_taps" ADD CONSTRAINT "store_taps_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

