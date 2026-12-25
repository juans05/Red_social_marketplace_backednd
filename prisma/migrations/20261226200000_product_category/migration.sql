-- Categoría del producto, para filtrar en la Tienda. Los productos actuales quedan sin categoría.
ALTER TABLE "products" ADD COLUMN "categoryId" TEXT;
CREATE INDEX "products_categoryId_idx" ON "products"("categoryId");
ALTER TABLE "products" ADD CONSTRAINT "products_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
