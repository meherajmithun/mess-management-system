# MessLedger implementation status

The authoritative specification is `MessLedger_Proposal_v3.pdf`. This checklist records implemented work and the remaining release work. The app is still a development build.

## Implemented

- [x] TypeScript workspaces with React, Express, Prisma, PostgreSQL, session login, CSRF checks and a PWA shell.
- [x] Integer-paisa allocation and signed account and fund ledgers.
- [x] Payment claims, manager approval, audited reversal, and category-preserving refunds.
- [x] Rent preview and posting with equal/custom occupant shares, date-based moves and explicit member liability for vacant days.
- [x] Utility posting with equal, member-day, fixed-rate and custom allocations.
- [x] Summary and daily meal entry, confirmed mode transitions with archived drafts, breakfast weight settings and completeness checks before confirmation and closing.
- [x] Bazar assignment, advance issue and return, direct/advance/personal purchase approval, and personal purchase reimbursement.
- [x] Period close and latest-closed-period reopen with revisioned statement snapshots.
- [x] Private member reads for payments, ledger, room assignments, utility allocations and statements; CSV statement export.
- [x] Database triggers for immutable posted entries, open-period writes, cross-mess links and business-date checks.
- [x] Manager month workspace for rent, utilities, meal entry, calculation and closing.
- [x] Manager-created member accounts with one-time passwords and member password change.
- [x] Manager-assisted reset with session revocation, member terminal status history, profile editing, and open-period assignment ending.
- [x] Owned grocery top-ups, partial repayment, separate liability reporting, and cash reconciliation API.
- [x] Structured Bazar screen for assignments, advances, itemized purchases, approvals, returns and reimbursements.
- [x] Structured meal, member, room, utility, statement and audit read screens; exact decimal display formatting.
- [x] Member utility and room API reads limit private financial details; logout clears the client CSRF token.
- [x] Manager account screen supports audited approved-payment reversal and actual refunds with reasons.
- [x] Member list exposes audited status history with effective dates and reasons.

## Still required for the v3 release gate

- [ ] Invitation links and first-time password setup; richer member editing.
- [ ] Full room/member configuration screens and historical occupancy validation, including non-member vacant-cost obligations.
- [ ] Utility bill preview, recurring categories, category archive and documented per-person overrides.
- [ ] Payment proof uploads and full audited adjustment workflows beyond reversal and refund.
- [ ] Bulk meal grid, completeness progress, printable A3/A4 physical sheets and tested Bangla PDF fonts.
- [ ] Mixed purchase funding in one record, advance and reimbursement carry-forward notes, and reconciliation of physical cash count.
- [ ] Purchase and advance screens for both roles, receipt uploads, notifications and reimbursement controls.
- [ ] Detailed statement PDF and manager monthly report; richer account and grocery filtering and exports.
- [ ] Full English/Bangla copy, dark mode, accessibility review, offline/PWA update and logout checks.
- [ ] Concurrency and security coverage for every financial route, mobile/desktop end-to-end tests, OpenAPI contract and deployment/backup runbook.

Do not publish or settle real money until the remaining workflows are complete, migrations and tests pass on the release database, and the accounting/security review is finished.
