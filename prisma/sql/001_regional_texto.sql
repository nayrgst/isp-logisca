-- Converte a coluna `regional` de enum ("Regional": DF02/DF03) para texto,
-- PRESERVANDO os valores. Um `prisma db push` direto apagaria e recriaria a
-- coluna (perdendo dados), por isso esta conversão roda antes.
-- Pode rodar mais de uma vez: em coluna que já é texto o ALTER não muda nada.
ALTER TABLE "users"           ALTER COLUMN "regional" TYPE TEXT USING "regional"::text;
ALTER TABLE "cities"          ALTER COLUMN "regional" TYPE TEXT USING "regional"::text;
ALTER TABLE "technicians"     ALTER COLUMN "regional" TYPE TEXT USING "regional"::text;
ALTER TABLE "closure_records" ALTER COLUMN "regional" TYPE TEXT USING "regional"::text;
DROP TYPE IF EXISTS "Regional";
