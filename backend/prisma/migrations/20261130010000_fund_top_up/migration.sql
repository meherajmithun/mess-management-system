CREATE TABLE "FundTopUp" (
  "id" TEXT NOT NULL,
  "messId" TEXT NOT NULL,
  "periodId" TEXT NOT NULL,
  "ownerMemberId" TEXT NOT NULL,
  "amountPaisa" BIGINT NOT NULL,
  "repaidPaisa" BIGINT NOT NULL DEFAULT 0,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FundTopUp_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "fund_top_up_amounts" CHECK ("amountPaisa" > 0 AND "repaidPaisa" >= 0 AND "repaidPaisa" <= "amountPaisa")
);
CREATE INDEX "FundTopUp_messId_createdAt_idx" ON "FundTopUp"("messId", "createdAt");
ALTER TABLE "FundTopUp" ADD CONSTRAINT "FundTopUp_messId_fkey"
  FOREIGN KEY ("messId") REFERENCES "Mess"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE FUNCTION messledger_check_top_up_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."messId" IS DISTINCT FROM (SELECT "messId" FROM "Period" WHERE id=NEW."periodId")
     OR NEW."messId" IS DISTINCT FROM (SELECT "messId" FROM "Membership" WHERE id=NEW."ownerMemberId") THEN
    RAISE EXCEPTION 'Top-up links belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fund_top_up_scope BEFORE INSERT OR UPDATE ON "FundTopUp"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_top_up_scope();
CREATE TRIGGER fund_top_up_open BEFORE INSERT ON "FundTopUp"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
