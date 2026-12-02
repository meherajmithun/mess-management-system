CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION messledger_immutable_entry();

CREATE FUNCTION messledger_check_allocation_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT p."messId" FROM "UtilityBill" b JOIN "Period" p ON p.id=b."periodId" WHERE b.id=NEW."billId")
     IS DISTINCT FROM (SELECT "messId" FROM "Membership" WHERE id=NEW."memberId") THEN
    RAISE EXCEPTION 'Utility allocation and member belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER utility_allocation_scope BEFORE INSERT OR UPDATE ON "UtilityAllocation"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_allocation_scope();

CREATE FUNCTION messledger_check_purchase_advance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.funding = 'ADVANCE' AND NEW."advanceId" IS NULL)
     OR (NEW.funding <> 'ADVANCE' AND NEW."advanceId" IS NOT NULL) THEN
    RAISE EXCEPTION 'Purchase funding and advance link disagree';
  END IF;
  IF NEW."advanceId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "Advance" a
    WHERE a.id=NEW."advanceId" AND a."periodId"=NEW."periodId" AND a."memberId"=NEW."memberId"
  ) THEN
    RAISE EXCEPTION 'Purchase advance belongs to another period or member';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_advance_scope BEFORE INSERT OR UPDATE ON "Purchase"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_purchase_advance();

CREATE FUNCTION messledger_check_business_date() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE business_date date;
DECLARE month_start date;
DECLARE final_date date;
BEGIN
  month_start := (SELECT month FROM "Period" WHERE id=NEW."periodId");
  IF TG_TABLE_NAME = 'Purchase' OR TG_TABLE_NAME = 'DailyMeal' THEN
    business_date := (to_jsonb(NEW)->>'date')::date;
  ELSIF TG_TABLE_NAME = 'Advance' THEN
    business_date := NEW."issuedAt";
  ELSE
    business_date := NEW."startAt";
    final_date := NEW."endAt";
  END IF;
  IF business_date < month_start OR business_date >= month_start + INTERVAL '1 month'
     OR (final_date IS NOT NULL AND (final_date < business_date OR final_date >= month_start + INTERVAL '1 month')) THEN
    RAISE EXCEPTION 'Business date is outside accounting period';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_business_date BEFORE INSERT OR UPDATE ON "Purchase"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_business_date();
CREATE TRIGGER daily_business_date BEFORE INSERT OR UPDATE ON "DailyMeal"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_business_date();
CREATE TRIGGER advance_business_date BEFORE INSERT OR UPDATE ON "Advance"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_business_date();
CREATE TRIGGER bazar_business_date BEFORE INSERT OR UPDATE ON "BazarAssignment"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_business_date();
