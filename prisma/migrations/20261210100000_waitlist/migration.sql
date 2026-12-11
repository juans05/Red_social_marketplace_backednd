-- Lista de espera de ventigo.live: correos con consentimiento para avisar del lanzamiento (aditiva).
CREATE TYPE "WaitlistRole" AS ENUM ('BUYER', 'SELLER');

CREATE TABLE "waitlist" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "role" "WaitlistRole" NOT NULL,
    "token" TEXT NOT NULL,
    "consentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmMailAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "unsubscribedAt" TIMESTAMP(3),
    "lastSent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "waitlist_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "waitlist_email_key" ON "waitlist"("email");
CREATE UNIQUE INDEX "waitlist_token_key" ON "waitlist"("token");
CREATE INDEX "waitlist_confirmedAt_unsubscribedAt_idx" ON "waitlist"("confirmedAt", "unsubscribedAt");
