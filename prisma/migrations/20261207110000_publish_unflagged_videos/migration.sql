-- Los videos ya no esperan aprobación: los que estaban en cola sin pistas, sin revisar y sin denuncias abiertas se publican.
UPDATE "videos" v SET "status" = 'READY'
WHERE v."status" = 'PENDING_REVIEW' AND v."reviewedAt" IS NULL AND v."deletedAt" IS NULL
  AND cardinality(v."reviewFlags") = 0
  AND NOT EXISTS (SELECT 1 FROM "reports" r WHERE r."targetType" = 'VIDEO' AND r."targetId" = v."id" AND r."status" IN ('OPEN', 'IN_REVIEW'));
