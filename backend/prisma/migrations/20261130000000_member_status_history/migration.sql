CREATE TABLE "MemberStatusEvent" (
  "id" TEXT NOT NULL,
  "memberId" TEXT NOT NULL,
  "periodId" TEXT NOT NULL,
  "previousStatus" "MemberStatus" NOT NULL,
  "status" "MemberStatus" NOT NULL,
  "effectiveAt" DATE NOT NULL,
  "reason" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MemberStatusEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MemberStatusEvent_memberId_effectiveAt_idx" ON "MemberStatusEvent"("memberId", "effectiveAt");
ALTER TABLE "MemberStatusEvent" ADD CONSTRAINT "MemberStatusEvent_memberId_fkey"
  FOREIGN KEY ("memberId") REFERENCES "Membership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER member_status_event_immutable BEFORE UPDATE OR DELETE ON "MemberStatusEvent"
  FOR EACH ROW EXECUTE FUNCTION messledger_immutable_entry();
CREATE TRIGGER member_status_event_open BEFORE INSERT ON "MemberStatusEvent"
  FOR EACH ROW EXECUTE FUNCTION messledger_require_open_period();
CREATE FUNCTION messledger_check_status_event_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "messId" FROM "Membership" WHERE id=NEW."memberId")
     IS DISTINCT FROM (SELECT "messId" FROM "Period" WHERE id=NEW."periodId") THEN
    RAISE EXCEPTION 'Status event and period belong to different messes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER member_status_event_scope BEFORE INSERT ON "MemberStatusEvent"
  FOR EACH ROW EXECUTE FUNCTION messledger_check_status_event_scope();
