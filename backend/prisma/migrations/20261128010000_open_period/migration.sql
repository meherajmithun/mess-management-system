-- Financial input and postings are allowed only while their accounting period is open.
CREATE FUNCTION messledger_require_open_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE period_status "PeriodStatus";
BEGIN
  SELECT status INTO period_status FROM "Period" WHERE id = NEW."periodId";
  IF period_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Financial write requires an open period';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER payment_open BEFORE INSERT OR UPDATE ON "Payment"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER ledger_open BEFORE INSERT ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER fund_open BEFORE INSERT ON "FundEntry"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER utility_open BEFORE INSERT OR UPDATE ON "UtilityBill"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER summary_open BEFORE INSERT OR UPDATE ON "MealSummary"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER daily_open BEFORE INSERT OR UPDATE ON "DailyMeal"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER bazar_assignment_open BEFORE INSERT OR UPDATE ON "BazarAssignment"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER advance_open BEFORE INSERT OR UPDATE ON "Advance"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER purchase_open BEFORE INSERT OR UPDATE ON "Purchase"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE TRIGGER statement_open BEFORE INSERT ON "Statement"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
