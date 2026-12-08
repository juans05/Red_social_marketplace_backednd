-- Productos etiquetados en un short (hasta 3, de la tienda del autor). Aditiva.
CREATE TABLE "video_products" (
    "videoId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "video_products_pkey" PRIMARY KEY ("videoId","productId")
);

CREATE INDEX "video_products_productId_idx" ON "video_products"("productId");

ALTER TABLE "video_products" ADD CONSTRAINT "video_products_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "videos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "video_products" ADD CONSTRAINT "video_products_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
