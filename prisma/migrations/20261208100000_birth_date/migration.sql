-- Tapza es solo para mayores de 18: fecha de nacimiento (nula en cuentas previas).
ALTER TABLE "users" ADD COLUMN "birthDate" DATE;
