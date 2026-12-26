CREATE TABLE "marks" (
    "userId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "kind" VARCHAR(7) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "marks_pkey" PRIMARY KEY ("userId","targetId","kind")
);
CREATE INDEX "marks_targetId_kind_idx" ON "marks"("targetId", "kind");
ALTER TABLE "marks" ADD CONSTRAINT "marks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
