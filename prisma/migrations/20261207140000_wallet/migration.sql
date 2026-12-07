-- Monedas y regalos: libro de monedas (quien mira) y puntos (quien transmite), y los regalos de cada LIVE.
CREATE TYPE "WalletEntryType" AS ENUM ('PURCHASE', 'ADJUSTMENT', 'GIFT');

CREATE TABLE "wallet_entries" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "WalletEntryType" NOT NULL,
    "coins" INTEGER NOT NULL DEFAULT 0,
    "points" INTEGER NOT NULL DEFAULT 0,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "wallet_entries_idempotencyKey_key" ON "wallet_entries"("idempotencyKey");
CREATE INDEX "wallet_entries_userId_createdAt_idx" ON "wallet_entries"("userId", "createdAt");
CREATE INDEX "wallet_entries_referenceType_referenceId_idx" ON "wallet_entries"("referenceType", "referenceId");
ALTER TABLE "wallet_entries" ADD CONSTRAINT "wallet_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "live_gifts" (
    "id" TEXT NOT NULL,
    "liveSessionId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "hostId" TEXT NOT NULL,
    "giftId" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "coins" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "live_gifts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "live_gifts_positive" CHECK ("count" > 0 AND "coins" > 0),
    CONSTRAINT "live_gifts_not_self" CHECK ("senderId" <> "hostId")
);
CREATE INDEX "live_gifts_liveSessionId_createdAt_idx" ON "live_gifts"("liveSessionId", "createdAt");
CREATE INDEX "live_gifts_hostId_createdAt_idx" ON "live_gifts"("hostId", "createdAt");
ALTER TABLE "live_gifts" ADD CONSTRAINT "live_gifts_liveSessionId_fkey" FOREIGN KEY ("liveSessionId") REFERENCES "live_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "live_gifts" ADD CONSTRAINT "live_gifts_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "live_gifts" ADD CONSTRAINT "live_gifts_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Como credit_ledger: las correcciones son un ADJUSTMENT nuevo, nunca editar filas.
CREATE FUNCTION wallet_entries_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'wallet_entries es inmutable: registra un ADJUSTMENT en lugar de % ', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER wallet_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON "wallet_entries"
  FOR EACH ROW EXECUTE FUNCTION wallet_entries_immutable();
