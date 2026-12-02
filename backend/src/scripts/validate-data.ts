import { db } from '../config/db.js';
import { paisa } from '../accounting/money.js';

const errors: string[] = [];
const fail = (message: string) => errors.push(message);

try {
  const [periods, members, payments, entries, fund, advances, purchases, bills, summaries, daily, assignments, bazar, statements, flatRents, topUps, statusEvents] = await Promise.all([
    db.period.findMany(),
    db.membership.findMany(),
    db.payment.findMany(),
    db.ledgerEntry.findMany(),
    db.fundEntry.findMany(),
    db.advance.findMany(),
    db.purchase.findMany(),
    db.utilityBill.findMany({ include: { allocations: true } }),
    db.mealSummary.findMany(),
    db.dailyMeal.findMany(),
    db.roomAssignment.findMany({ include: { room: true } }),
    db.bazarAssignment.findMany(),
    db.statement.findMany(),
    db.flatRent.findMany(),
    db.fundTopUp.findMany(),
    db.memberStatusEvent.findMany()
  ]);
  const periodById = new Map(periods.map(p => [p.id, p]));
  const memberById = new Map(members.map(m => [m.id, m]));
  const withinMonth = (value: Date, periodId: string) => {
    const period = periodById.get(periodId);
    return !!period && value.toISOString().slice(0, 7) === period.month.toISOString().slice(0, 7);
  };
  const scope = (kind: string, id: string, periodId: string, memberId: string) => {
    if (periodById.get(periodId)?.messId !== memberById.get(memberId)?.messId) fail(`${kind} ${id}: cross-mess period/member link`);
  };

  for (const p of payments) {
    scope('Payment', p.id, p.periodId, p.memberId);
    if (p.amountPaisa <= 0n) fail(`Payment ${p.id}: nonpositive amount`);
    const posted = entries.filter(e => e.sourceKey === `payment:${p.id}`);
    const reversed = entries.filter(e => e.sourceKey === `payment-reversal:${p.id}`);
    if (p.status === 'APPROVED' && (posted.length !== 1 || reversed.length !== 0)) fail(`Payment ${p.id}: approved posting mismatch`);
    if (p.status === 'REVERSED' && (posted.length !== 1 || reversed.length !== 1 || reversed[0].amountPaisa !== -posted[0].amountPaisa)) fail(`Payment ${p.id}: reversal mismatch`);
    if (['PENDING', 'REJECTED'].includes(p.status) && (posted.length || reversed.length)) fail(`Payment ${p.id}: unapproved posting`);
    if (p.category === 'MEAL' && posted.length !== fund.filter(f => f.sourceKey === `payment:${p.id}`).length) fail(`Payment ${p.id}: grocery deposit mismatch`);
  }
  for (const e of entries) scope('LedgerEntry', e.id, e.periodId, e.memberId);
  for (const f of fund) if (f.messId !== periodById.get(f.periodId)?.messId) fail(`FundEntry ${f.id}: cross-mess period link`);
  for (const t of topUps) {
    if (t.messId !== periodById.get(t.periodId)?.messId || t.messId !== memberById.get(t.ownerMemberId)?.messId) fail(`FundTopUp ${t.id}: cross-mess link`);
    if (t.amountPaisa <= 0n || t.repaidPaisa < 0n || t.repaidPaisa > t.amountPaisa) fail(`FundTopUp ${t.id}: invalid liability`);
    const receipt = fund.filter(f => f.sourceKey === `top-up:${t.id}`);
    if (receipt.length !== 1 || receipt[0].amountPaisa !== t.amountPaisa) fail(`FundTopUp ${t.id}: cash receipt mismatch`);
    const repaid = -fund.filter(f => f.sourceKey.startsWith(`top-up-repayment:${t.id}:`)).reduce((sum, f) => sum + f.amountPaisa, 0n);
    if (repaid !== t.repaidPaisa) fail(`FundTopUp ${t.id}: repayment mismatch`);
  }
  for (const e of statusEvents) {
    if (memberById.get(e.memberId)?.messId !== periodById.get(e.periodId)?.messId) fail(`MemberStatusEvent ${e.id}: cross-mess link`);
    if (!withinMonth(e.effectiveAt, e.periodId)) fail(`MemberStatusEvent ${e.id}: date outside period`);
  }
  for (const messId of new Set(periods.map(p => p.messId))) {
    if (fund.filter(f => f.messId === messId).reduce((sum, f) => sum + f.amountPaisa, 0n) < 0n) fail(`Mess ${messId}: negative grocery cash`);
  }
  for (const a of advances) {
    scope('Advance', a.id, a.periodId, a.memberId);
    if (!withinMonth(a.issuedAt, a.periodId)) fail(`Advance ${a.id}: date outside period`);
    if (a.issuedPaisa <= 0n || a.spentPaisa < 0n || a.returnedPaisa < 0n || a.spentPaisa + a.returnedPaisa > a.issuedPaisa) fail(`Advance ${a.id}: invalid balance`);
    const spent = purchases.filter(p => p.status === 'APPROVED' && p.advanceId === a.id).reduce((sum, p) => sum + p.totalPaisa, 0n);
    if (spent !== a.spentPaisa) fail(`Advance ${a.id}: approved purchases do not match spent amount`);
  }
  for (const p of purchases) {
    scope('Purchase', p.id, p.periodId, p.memberId);
    if (!withinMonth(p.date, p.periodId)) fail(`Purchase ${p.id}: date outside period`);
    if (p.funding === 'ADVANCE' ? !p.advanceId : !!p.advanceId) fail(`Purchase ${p.id}: funding/advance mismatch`);
    if (p.advanceId) {
      const a = advances.find(row => row.id === p.advanceId);
      if (!a || a.periodId !== p.periodId || a.memberId !== p.memberId) fail(`Purchase ${p.id}: invalid advance link`);
    }
    const directCash = fund.filter(f => f.sourceKey === `purchase:${p.id}`);
    if (p.status === 'APPROVED' && p.funding === 'DIRECT' && (directCash.length !== 1 || directCash[0].amountPaisa !== -p.totalPaisa)) fail(`Purchase ${p.id}: direct cash posting mismatch`);
    if ((p.status !== 'APPROVED' || p.funding !== 'DIRECT') && directCash.length) fail(`Purchase ${p.id}: unexpected direct cash posting`);
    try {
      const items = p.items;
      if (!Array.isArray(items) || items.length === 0) throw new Error('missing items');
      const total = items.reduce<bigint>((sum, item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.total !== 'string' || typeof item.quantity !== 'string' || !/^(0|[1-9]\d*)(\.\d{1,3})?$/.test(item.quantity)) throw new Error('invalid item');
        const [whole, fraction = ''] = item.quantity.split('.');
        const quantityMilli = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
        if (quantityMilli <= 0n) throw new Error('invalid quantity');
        if (typeof item.unitPrice === 'string' && (quantityMilli * paisa(item.unitPrice) + 500n) / 1000n !== paisa(item.total)) throw new Error('invalid line total');
        return sum + paisa(item.total);
      }, 0n);
      if (total !== p.totalPaisa || total <= 0n) fail(`Purchase ${p.id}: item totals do not match`);
    } catch { fail(`Purchase ${p.id}: invalid item data`); }
  }
  for (const bill of bills) {
    const total = bill.allocations.reduce((sum, a) => sum + a.amountPaisa, 0n);
    if (total !== bill.amountPaisa) fail(`UtilityBill ${bill.id}: allocation total mismatch`);
    for (const allocation of bill.allocations) {
      scope('UtilityAllocation', allocation.id, bill.periodId, allocation.memberId);
      const posted = entries.filter(e => e.sourceKey === `utility:${bill.id}:${allocation.memberId}`);
      if (allocation.amountPaisa === 0n ? posted.length > 0 : posted.length !== 1 || posted[0].amountPaisa !== -allocation.amountPaisa) fail(`UtilityAllocation ${allocation.id}: charge mismatch`);
    }
  }
  for (const row of summaries) scope('MealSummary', row.id, row.periodId, row.memberId);
  for (const row of daily) {
    scope('DailyMeal', row.id, row.periodId, row.memberId);
    if (!withinMonth(row.date, row.periodId)) fail(`DailyMeal ${row.id}: date outside period`);
  }
  for (const row of assignments) if (row.room.messId !== memberById.get(row.memberId)?.messId) fail(`RoomAssignment ${row.id}: cross-mess room/member link`);
  for (const row of bazar) {
    scope('BazarAssignment', row.id, row.periodId, row.memberId);
    if (!withinMonth(row.startAt, row.periodId) || !withinMonth(row.endAt, row.periodId) || row.endAt < row.startAt) fail(`BazarAssignment ${row.id}: dates outside period`);
  }
  for (const row of statements) {
    scope('Statement', row.id, row.periodId, row.memberId);
    if (row.openingPaisa + row.paymentsPaisa - row.chargesPaisa + row.adjustmentsPaisa !== row.closingPaisa) fail(`Statement ${row.id}: closing equation mismatch`);
  }
  for (const period of periods) {
    const rentEntries = entries.filter(e => e.periodId === period.id && (e.kind === 'RENT_CHARGE' || e.kind === 'VACANCY_CHARGE'));
    if (!rentEntries.length && period.status !== 'CLOSED') continue;
    const configured = flatRents.filter(r => r.messId === period.messId && r.effectiveMonth <= period.month).sort((a, b) => b.effectiveMonth.getTime() - a.effectiveMonth.getTime())[0];
    if (!configured || rentEntries.reduce((sum, e) => sum - e.amountPaisa, 0n) !== configured.amountPaisa) fail(`Period ${period.id}: rent charges do not match flat rent`);
  }
  console.log(`Checked ${periods.length} periods, ${payments.length} payments, ${entries.length} ledger entries, ${purchases.length} purchases, and ${bills.length} utility bills.`);
  if (errors.length) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log('No integrity violations found in the checked rules.');
  }
} finally {
  await db.$disconnect();
}
