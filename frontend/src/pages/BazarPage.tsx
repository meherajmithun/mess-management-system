import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post } from '../services/api';
import { formatMoney } from '../services/money';
import './manager-tools.css';

type Actor = { role: 'MANAGER' | 'MEMBER'; memberId: string };
type Period = { id: string; month: string; status: string };
type Member = { id: string; user: { name: string } };
type Assignment = { id: string; memberId: string; startAt: string; endAt: string; note?: string };
type Advance = { id: string; periodId: string; memberId: string; issuedPaisa: string; spentPaisa: string; returnedPaisa: string };
type Purchase = { id: string; memberId: string; date: string; totalPaisa: string; status: string; funding: string; items: { name: string; quantity: string; unit: string; total: string }[] };
type Bazar = { assignments: Assignment[]; advances: Advance[]; purchases: Purchase[]; approvedGroceries: { id: string; periodId: string; date: string; totalPaisa: string; items: Item[] }[] };
type Reimbursement = { purchase: Purchase; paidPaisa: string; outstandingPaisa: string };
type Item = { name: string; quantity: string; unit: string; total: string };
const blankItem = (): Item => ({ name: '', quantity: '1', unit: 'piece', total: '' });
const totalMoney = (values: string[]) => { const cents = values.reduce((sum, value) => { const [whole, fraction = ''] = value.split('.'); return sum + BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')); }, 0n); return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`; };

export default function BazarPage({ actor }: { actor: Actor }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const periods = useQuery({ queryKey: ['periods'], queryFn: () => api<Period[]>('/periods') });
  const members = useQuery({ queryKey: ['members'], queryFn: () => api<Member[]>('/members'), enabled: actor.role === 'MANAGER' });
  const bazar = useQuery({ queryKey: ['bazar'], queryFn: () => api<Bazar>('/bazar') });
  const reimbursements = useQuery({ queryKey: ['bazar-reimbursements'], queryFn: () => api<Reimbursement[]>('/bazar/reimbursements'), enabled: actor.role === 'MANAGER' });
  const [periodId, setPeriodId] = useState('');
  const [items, setItems] = useState<Item[]>([blankItem()]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const selected = periodId || periods.data?.find(p => p.status === 'OPEN')?.id || periods.data?.[0]?.id || '';
  const period = periods.data?.find(p => p.id === selected);
  const editable = period?.status === 'OPEN';
  const monthStart = period?.month.slice(0, 10) || '';
  const monthEnd = period ? new Date(Date.UTC(Number(period.month.slice(0, 4)), Number(period.month.slice(5, 7)), 0)).toISOString().slice(0, 10) : '';
  const displayName = (id: string) => members.data?.find(m => m.id === id)?.user.name || (id === actor.memberId ? t('member') : id.slice(0, 8));
  async function save(path: string, body: unknown, success: string) {
    setError(''); setMessage(''); setBusy(true);
    try { await post(path, body); setMessage(success); await qc.invalidateQueries(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  if (periods.isPending || bazar.isPending || (actor.role === 'MANAGER' && members.isPending)) return <div className="panel">{t('loading')}</div>;
  if (periods.isError || bazar.isError || members.isError) return <div className="panel error">{t('error')}</div>;
  if (!period) return <div className="panel">{t('noPeriod')}</div>;
  const assignments = bazar.data.assignments.filter(row => row.startAt.slice(0, 7) === period.month.slice(0, 7));
  const advances = bazar.data.advances.filter(row => row.periodId === selected);
  const purchases = bazar.data.purchases.filter(row => row.date.slice(0, 7) === period.month.slice(0, 7));
  return <div className="month-board">
    <div className="page-heading"><div><div className="eyebrow">{t('bazar')}</div><h1>{t('groceryWork')}</h1></div><label className="month-picker">{t('period')}<select value={selected} onChange={event => setPeriodId(event.target.value)}>{periods.data.map(p => <option key={p.id} value={p.id}>{p.month.slice(0, 7)} · {p.status}</option>)}</select></label></div>
    {message && <p className="notice success" role="status">{message}</p>}{error && <p className="notice failure" role="alert">{error}</p>}
    <section className="panel"><div className="panel-head"><h2>{t('bazarAssignments')}</h2></div><div className="board-list">{assignments.length ? assignments.map(row => <div className="board-row" key={row.id}><div><strong>{displayName(row.memberId)}</strong><small>{row.startAt.slice(0, 10)} – {row.endAt.slice(0, 10)} · {row.note || ''}</small></div></div>) : <p className="muted">{t('empty')}</p>}</div>
      {actor.role === 'MANAGER' && editable && <form className="board-form" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); save('/bazar/assignments', { periodId: selected, memberId: String(data.get('memberId')), startAt: String(data.get('startAt')), endAt: String(data.get('endAt')), note: String(data.get('note')) }, t('assignmentSaved')); }}><div className="board-fields"><label>{t('member')}<select name="memberId">{members.data?.map(m => <option key={m.id} value={m.id}>{m.user.name}</option>)}</select></label><label>{t('date')}<input name="startAt" type="date" min={monthStart} max={monthEnd} defaultValue={monthStart} required /></label><label>{t('endDate')}<input name="endAt" type="date" min={monthStart} max={monthEnd} defaultValue={monthStart} required /></label><label>{t('note')}<input name="note" /></label></div><button className="primary" disabled={busy}>{t('assignBazar')}</button></form>}
    </section>
    <section className="panel"><div className="panel-head"><h2>{t('advances')}</h2></div><div className="board-list">{advances.length ? advances.map(row => <div className="board-row" key={row.id}><div><strong>{displayName(row.memberId)}</strong><small>{t('issued')}: {formatMoney(row.issuedPaisa)} · {t('spent')}: {formatMoney(row.spentPaisa)} · {t('returned')}: {formatMoney(row.returnedPaisa)}</small></div>{actor.role === 'MANAGER' && editable && <button disabled={busy} onClick={() => { const amount = window.prompt(t('returnAmount')); if (amount) save(`/bazar/advances/${row.id}/return`, { amount }, t('advanceReturned')); }}>{t('returnAdvance')}</button>}</div>) : <p className="muted">{t('empty')}</p>}</div>
      {actor.role === 'MANAGER' && editable && <form className="board-form" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); save('/bazar/advances', { periodId: selected, memberId: String(data.get('memberId')), amount: String(data.get('amount')), issuedAt: String(data.get('issuedAt')), note: String(data.get('note')) }, t('advanceIssued')); }}><div className="board-fields"><label>{t('member')}<select name="memberId">{members.data?.map(m => <option key={m.id} value={m.id}>{m.user.name}</option>)}</select></label><label>{t('amount')}<input name="amount" type="number" min="0.01" step="0.01" required /></label><label>{t('date')}<input name="issuedAt" type="date" min={monthStart} max={monthEnd} defaultValue={monthStart} required /></label><label>{t('note')}<input name="note" /></label></div><button className="primary" disabled={busy}>{t('issueAdvance')}</button></form>}
    </section>
    <section className="panel"><div className="panel-head"><h2>{t('purchase')}</h2><span className="badge">{formatMoney(totalMoney(bazar.data.approvedGroceries.filter(row => row.periodId === selected).map(row => row.totalPaisa)))}</span></div><div className="board-list">{purchases.length ? purchases.map(row => <div className="board-row" key={row.id}><div><strong>{displayName(row.memberId)} · {formatMoney(row.totalPaisa)}</strong><small>{row.date.slice(0, 10)} · {row.funding} · {row.status}</small><small>{row.items.map(item => `${item.name} ${item.quantity} ${item.unit} ${formatMoney(item.total)}`).join(' · ')}</small></div>{actor.role === 'MANAGER' && row.status === 'PENDING' && editable && <div className="board-actions"><button disabled={busy} onClick={() => { if (window.confirm(t('confirmApprove'))) save(`/bazar/purchases/${row.id}/review`, { approve: true }, t('purchaseApproved')); }}>{t('approve')}</button><button disabled={busy} onClick={() => { const reason = window.prompt(t('rejectReason')); if (reason?.trim()) save(`/bazar/purchases/${row.id}/review`, { approve: false, reason }, t('purchaseRejected')); }}>{t('reject')}</button></div>}</div>) : <p className="muted">{t('empty')}</p>}</div>
      {editable && <form className="board-form" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); save('/bazar/purchases', { periodId: selected, memberId: actor.role === 'MANAGER' ? String(data.get('memberId')) : undefined, date: String(data.get('date')), funding: String(data.get('funding')), advanceId: data.get('funding') === 'ADVANCE' ? String(data.get('advanceId')) : undefined, items, note: String(data.get('note')) }, t('purchaseSubmitted')); }}>
        <div className="board-fields">{actor.role === 'MANAGER' && <label>{t('member')}<select name="memberId">{members.data?.map(m => <option key={m.id} value={m.id}>{m.user.name}</option>)}</select></label>}<label>{t('date')}<input name="date" type="date" min={monthStart} max={monthEnd} defaultValue={monthStart} required /></label><label>{t('funding')}<select name="funding" defaultValue="PERSONAL" onChange={event => { const select = event.currentTarget.form?.querySelector<HTMLSelectElement>('[name=advanceId]'); if (select) select.disabled = event.target.value !== 'ADVANCE'; }}><option value="PERSONAL">{t('personalSpending')}</option><option value="ADVANCE">{t('advanceFunding')}</option><option value="DIRECT">{t('directFunding')}</option></select></label><label>{t('advances')}<select name="advanceId" disabled><option value="">—</option>{advances.map(row => <option key={row.id} value={row.id}>{displayName(row.memberId)} · {formatMoney(row.issuedPaisa)}</option>)}</select></label><label>{t('note')}<input name="note" /></label></div>
        {items.map((item, index) => <div className="board-fields" key={index}><label>{t('itemName')}<input value={item.name} onChange={event => setItems(current => current.map((row, i) => i === index ? { ...row, name: event.target.value } : row))} required /></label><label>{t('quantity')}<input value={item.quantity} inputMode="decimal" onChange={event => setItems(current => current.map((row, i) => i === index ? { ...row, quantity: event.target.value } : row))} required /></label><label>{t('unit')}<input value={item.unit} onChange={event => setItems(current => current.map((row, i) => i === index ? { ...row, unit: event.target.value } : row))} required /></label><label>{t('amount')}<input value={item.total} type="number" min="0.01" step="0.01" onChange={event => setItems(current => current.map((row, i) => i === index ? { ...row, total: event.target.value } : row))} required /></label>{items.length > 1 && <button type="button" onClick={() => setItems(current => current.filter((_, i) => i !== index))}>{t('removeItem')}</button>}</div>)}
        <div className="board-actions"><button type="button" onClick={() => setItems(current => [...current, blankItem()])}>{t('addItem')}</button><button className="primary" disabled={busy}>{t('submitPurchase')}</button></div>
      </form>}
    </section>
    {actor.role === 'MEMBER' && <section className="panel"><div className="panel-head"><h2>{t('approvedGroceries')}</h2></div><div className="board-list">{bazar.data.approvedGroceries.filter(row => row.periodId === selected).map(row => <div className="board-row" key={row.id}><div><strong>{row.date.slice(0, 10)} · {formatMoney(row.totalPaisa)}</strong><small>{row.items.map(item => `${item.name} ${item.quantity} ${item.unit} ${formatMoney(item.total)}`).join(' · ')}</small></div></div>)}</div></section>}
    {actor.role === 'MANAGER' && <section className="panel"><div className="panel-head"><h2>{t('reimbursements')}</h2></div>{reimbursements.isPending ? <p>{t('loading')}</p> : reimbursements.isError ? <p role="alert" className="error">{(reimbursements.error as Error).message}</p> : reimbursements.data.filter(row => Number(row.outstandingPaisa) > 0).map(row => <form className="board-form" key={row.purchase.id} onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); save(`/bazar/purchases/${row.purchase.id}/reimburse`, { periodId: selected, amount: String(data.get('amount')), paidAt: String(data.get('paidAt')), reference: String(data.get('reference')) }, t('reimbursementRecorded')); }}><p>{displayName(row.purchase.memberId)} · {t('outstanding')}: {formatMoney(row.outstandingPaisa)}</p>{editable && <div className="board-fields"><label>{t('amount')}<input name="amount" type="number" min="0.01" step="0.01" required /></label><label>{t('date')}<input name="paidAt" type="date" min={monthStart} max={monthEnd} defaultValue={monthStart} required /></label><label>{t('reference')}<input name="reference" /></label><button disabled={busy}>{t('recordReimbursement')}</button></div>}</form>)}</section>}
  </div>;
}
