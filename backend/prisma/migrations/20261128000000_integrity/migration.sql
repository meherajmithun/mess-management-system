-- Keep posted accounting history append-only.
CREATE FUNCTION messledger_immutable_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% entries are immutable', TG_TABLE_NAME;
END $$;
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION messledger_immutable_entry();
CREATE TRIGGER fund_immutable BEFORE UPDATE OR DELETE ON "FundEntry"
  FOR EACH ROW EXECUTE FUNCTION messledger_immutable_entry();
CREATE TRIGGER statement_immutable BEFORE UPDATE OR DELETE ON "Statement"
  FOR EACH ROW EXECUTE FUNCTION messledger_immutable_entry();

-- A financial record cannot link a period and member from different messes.
CREATE FUNCTION messledger_check_period_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE period_mess text;
DECLARE member_mess text;
BEGIN
  SELECT "messId" INTO period_mess FROM "Period" WHERE id = NEW."periodId";
  SELECT "messId" INTO member_mess FROM "Membership" WHERE id = NEW."memberId";
  IF period_mess IS DISTINCT FROM member_mess THEN
    RAISE EXCEPTION 'Period and member belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_scope BEFORE INSERT OR UPDATE ON "Payment"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER ledger_scope BEFORE INSERT ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER summary_scope BEFORE INSERT OR UPDATE ON "MealSummary"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER daily_scope BEFORE INSERT OR UPDATE ON "DailyMeal"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER assignment_scope BEFORE INSERT OR UPDATE ON "BazarAssignment"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER advance_scope BEFORE INSERT OR UPDATE ON "Advance"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER purchase_scope BEFORE INSERT OR UPDATE ON "Purchase"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();
CREATE TRIGGER statement_scope BEFORE INSERT ON "Statement"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_period_member();

CREATE FUNCTION messledger_check_fund_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."messId" IS DISTINCT FROM (SELECT "messId" FROM "Period" WHERE id = NEW."periodId") THEN
    RAISE EXCEPTION 'Fund entry and period belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fund_scope BEFORE INSERT ON "FundEntry"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_fund_scope();

CREATE FUNCTION messledger_check_room_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "messId" FROM "Room" WHERE id = NEW."roomId")
     IS DISTINCT FROM (SELECT "messId" FROM "Membership" WHERE id = NEW."memberId") THEN
    RAISE EXCEPTION 'Room and member belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER room_assignment_scope BEFORE INSERT OR UPDATE ON "RoomAssignment"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_room_scope();

CREATE FUNCTION messledger_check_bill_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "messId" FROM "Period" WHERE id = NEW."periodId")
     IS DISTINCT FROM (SELECT "messId" FROM "UtilityCategory" WHERE id = NEW."categoryId") THEN
    RAISE EXCEPTION 'Utility category and period belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER utility_bill_scope BEFORE INSERT OR UPDATE ON "UtilityBill"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_bill_scope();

ALTER TABLE "Payment" ADD CONSTRAINT payment_positive CHECK ("amountPaisa" > 0);
ALTER TABLE "Purchase" ADD CONSTRAINT purchase_positive CHECK ("totalPaisa" > 0);
ALTER TABLE "Advance" ADD CONSTRAINT advance_valid_amounts CHECK (
  "issuedPaisa" > 0 AND "returnedPaisa" >= 0 AND "spentPaisa" >= 0
  AND "returnedPaisa" + "spentPaisa" <= "issuedPaisa"
);
ALTER TABLE "MealSummary" ADD CONSTRAINT summary_nonnegative CHECK (
  breakfast >= 0 AND lunch >= 0 AND dinner >= 0
);
ALTER TABLE "DailyMeal" ADD CONSTRAINT daily_nonnegative CHECK (
  (breakfast IS NULL OR breakfast >= 0) AND
  (lunch IS NULL OR lunch >= 0) AND
  (dinner IS NULL OR dinner >= 0)
);
ALTER TABLE "RoomAssignment" ADD CONSTRAINT room_assignment_dates CHECK (
  "endAt" IS NULL OR "endAt" >= "startAt"
);
ALTER TABLE "BazarAssignment" ADD CONSTRAINT bazar_assignment_dates CHECK (
  "endAt" >= "startAt"
);
ALTER TABLE "Membership" ADD CONSTRAINT membership_dates CHECK (
  "leftAt" IS NULL OR "leftAt" >= "joinedAt"
);
