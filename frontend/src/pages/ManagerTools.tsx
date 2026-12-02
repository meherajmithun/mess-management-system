import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post } from '../services/api';
import { formatMoney } from '../services/money';
import './manager-tools.css';

type Period = { id: string; month: string; status: 'OPEN' | 'REVIEW' | 'CLOSED'; revision: number; mealMode: 'SUMMARY' | 'DETAILED'; breakfastHalf: boolean };
type Member = { id: string; status: string; role: string; user: { name: string; phone: string }; assignments: { id: string; endAt: string | null; room: { name: string } }[] };
type Category = { id: string; name: string };
type RentRoom = { roomId: string; roomName: string; monthlyRentPaisa: string; vacantCostPaisa: string; vacantDays: number[]; allocations: { memberId: string; amountPaisa: string }[] };
type RentPreview = { flatRentPaisa: string; rooms: RentRoom[]; posted: boolean };
type Meal = { summary: { memberId: string; breakfast: number; lunch: number; dinner: number }[]; daily: { memberId: string; date: string; breakfast: number | null; lunch: number | null; dinner: number | null }[] };
type Calculation = { revision: number; expense: string; weightedUnits: string; allocations: { memberId: string; charge: string }[] };
type Fund = { availableCashPaisa: string; outstandingAdvancesPaisa: string; outstandingTopUpLiabilityPaisa: string; topUps: { id: string; ownerMemberId: string; amountPaisa: string; repaidPaisa: string }[] };

export default function ManagerTools() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const periods = useQuery({ queryKey: ['periods'], queryFn: () => api<Period[]>('/periods') });
  const members = useQuery({ queryKey: ['members'], queryFn: () => api<Member[]>('/members') });
  const categories = useQuery({ queryKey: ['utility-categories'], queryFn: () => api<Category[]>('/utility-categories') });
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [issued, setIssued] = useState<{ name: string; phone: string; initialPassword: string } | null>(null);
  const [mealMember, setMealMember] = useState('');
  const [mealDate, setMealDate] = useState('');
  const periodId = chosen || periods.data?.find(p => p.status === 'OPEN')?.id || periods.data?.[0]?.id || '';
  const period = periods.data?.find(p => p.id === periodId);
  const editable = period?.status === 'OPEN';
  const rent = useQuery({ queryKey: ['rent-preview', periodId], queryFn: () => api<RentPreview>(`/rent/preview?periodId=${periodId}`), enabled: !!periodId });
  const meals = useQuery({ queryKey: ['meal', periodId], queryFn: () => api<Meal>(`/meal?periodId=${periodId}`), enabled: !!periodId });
  const calculation = useQuery({ queryKey: ['meal-calculation', periodId], queryFn: () => api<Calculation>(`/meal/calculation?periodId=${periodId}`), enabled: !!periodId && editable, retry: false });
  const fund = useQuery({ queryKey: ['fund-reconciliation'], queryFn: () => api<Fund>('/fund/reconciliation') });

  async function save(path: string, body: unknown, success: string) {
    setError(''); setMessage(''); setBusy(true);
    try {
      await post(path, body);
      setMessage(success);
      await qc.invalidateQueries();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (periods.isPending || members.isPending || categories.isPending) return <div className="panel">{t('loading')}</div>;
  if (periods.isError || members.isError || categories.isError) return <div className="panel error">{t('error')}</div>;
  if (!period) return <div className="panel">{t('noPeriod')}</div>;
  const detailMember = mealMember || members.data[0]?.id || '';
  const detailDate = mealDate || period.month.slice(0, 10);
  const currentDaily = meals.data?.daily.find(row => row.memberId === detailMember && row.date.slice(0, 10) === detailDate);
  const monthEnd = new Date(Date.UTC(Number(period.month.slice(0, 4)), Number(period.month.slice(5, 7)), 0)).toISOString().slice(0, 10);

  return <div className="month-board">
    <div className="page-heading">
      <div><div className="eyebrow">{t('manageMonth')}</div><h1>{t('monthlyWork')}</h1></div>
      <label className="month-picker">{t('period')}
        <select value={periodId} onChange={e => { setChosen(e.target.value); setMealMember(''); setMealDate(''); setIssued(null); setError(''); setMessage(''); }}>
          {periods.data.map(p => <option key={p.id} value={p.id}>{p.month.slice(0, 7)} · {p.status}</option>)}
        </select>
      </label>
    </div>
    {message && <p role="status" className="notice success">{message}</p>}
    {error && <p role="alert" className="notice failure">{error}</p>}
    {!editable && <p className="notice">{t('monthReadOnly')}</p>}

    <section className="panel">
      <div className="panel-head"><h2>{t('addMember')}</h2><span className="subtle">{members.data.length} {t('members')}</span></div>
      {issued && <p className="notice success" role="status">{t('initialPasswordFor')} {issued.name} ({issued.phone}): <code>{issued.initialPassword}</code><br />{t('sharePasswordSecurely')}</p>}
      {editable && <form className="board-form" onSubmit={async e => {
        e.preventDefault(); const data = new FormData(e.currentTarget);
        setError(''); setMessage(''); setIssued(null); setBusy(true);
        try {
          const created = await post<{ name: string; phone: string; initialPassword: string }>('/members', {
            periodId, name: String(data.get('name')), phone: String(data.get('phone')), joinedAt: String(data.get('joinedAt'))
          });
          setIssued(created); setMessage(t('memberCreated')); await qc.invalidateQueries();
        } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
      }}>
        <div className="board-fields">
          <label>{t('name')}<input name="name" minLength={2} required /></label>
          <label>{t('phone')}<input name="phone" inputMode="tel" placeholder="01XXXXXXXXX" required /></label>
          <label>{t('joiningDate')}<input name="joinedAt" type="date" min={period.month.slice(0, 10)} max={new Date(Date.UTC(Number(period.month.slice(0, 4)), Number(period.month.slice(5, 7)), 0)).toISOString().slice(0, 10)} defaultValue={period.month.slice(0, 10)} required /></label>
        </div>
        <button className="primary" disabled={busy}>{t('createMember')}</button>
      </form>}
    </section>

    {editable && <section className="panel">
      <div className="panel-head"><h2>{t('memberAccess')}</h2></div>
      <div className="board-list">{members.data.filter(m => m.role !== 'MANAGER').map(member => <div className="board-row" key={member.id}>
        <div><strong>{member.user.name}</strong><small>{member.user.phone} · {member.status}</small></div>
        {member.status === 'ACTIVE' && <div className="board-actions">
          {member.assignments.filter(row => !row.endAt).map(row => <button key={row.id} disabled={busy} onClick={() => {
            const endAt = window.prompt(t('assignmentEndDate')); if (!endAt) return;
            const reason = window.prompt(t('assignmentEndReason')); if (!reason?.trim()) return;
            save(`/rooms/assignments/${row.id}/end`, { periodId, endAt, reason }, t('assignmentEnded'));
          }}>{t('endRoom')} · {row.room.name}</button>)}
          <button disabled={busy} onClick={async () => {
            const reason = window.prompt(t('resetReason')); if (!reason?.trim()) return;
            setBusy(true); setError(''); setMessage('');
            try { const result = await post<{ temporaryPassword: string }>(`/members/${member.id}/reset-password`, { periodId, reason }); setIssued({ name: member.user.name, phone: member.user.phone, initialPassword: result.temporaryPassword }); setMessage(t('passwordReset')); }
            catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
          }}>{t('resetPassword')}</button>
          <button disabled={busy} onClick={() => {
            const effectiveAt = window.prompt(t('statusEffectiveDate')); if (!effectiveAt) return;
            const reason = window.prompt(t('statusReason')); if (!reason?.trim()) return;
            save(`/members/${member.id}/status`, { periodId, status: 'FORMER', effectiveAt, reason }, t('memberEnded'));
          }}>{t('markFormer')}</button>
        </div>}
      </div>)}</div>
    </section>}

    <section className="panel">
      <div className="panel-head"><h2>{t('fundReconciliation')}</h2><span className="badge">{fund.data ? formatMoney(fund.data.availableCashPaisa) : '—'}</span></div>
      {fund.isError && <p role="alert" className="error">{(fund.error as Error).message}</p>}
      {fund.data && <p className="muted">{t('topUpLiability')}: {formatMoney(fund.data.outstandingTopUpLiabilityPaisa)} · {t('advances')}: {formatMoney(fund.data.outstandingAdvancesPaisa)}</p>}
      {editable && <form className="board-form" onSubmit={e => {
        e.preventDefault(); const data = new FormData(e.currentTarget);
        save('/fund/top-ups', { periodId, ownerMemberId: String(data.get('ownerMemberId')), amount: String(data.get('amount')), reason: String(data.get('reason')) }, t('topUpRecorded'));
      }}>
        <div className="board-fields">
          <label>{t('topUpOwner')}<select name="ownerMemberId">{members.data.map(m => <option key={m.id} value={m.id}>{m.user.name}</option>)}</select></label>
          <label>{t('amount')}<input name="amount" type="number" min="0.01" step="0.01" required /></label>
          <label>{t('reason')}<input name="reason" minLength={3} required /></label>
        </div>
        <button className="primary" disabled={busy}>{t('recordTopUp')}</button>
      </form>}
      {editable && fund.data?.topUps.filter(row => Number(row.amountPaisa) > Number(row.repaidPaisa)).map(row => <form className="board-form" key={row.id} onSubmit={e => {
        e.preventDefault(); const data = new FormData(e.currentTarget);
        save(`/fund/top-ups/${row.id}/repay`, { periodId, amount: String(data.get('amount')), reason: String(data.get('reason')) }, t('topUpRepaid'));
      }}>
        <p>{members.data.find(m => m.id === row.ownerMemberId)?.user.name} · {formatMoney(row.amountPaisa)} / {formatMoney(row.repaidPaisa)}</p>
        <div className="board-fields"><label>{t('amount')}<input name="amount" type="number" min="0.01" step="0.01" required /></label><label>{t('reason')}<input name="reason" minLength={3} required /></label></div>
        <button disabled={busy}>{t('repayTopUp')}</button>
      </form>)}
    </section>

    <section className="panel">
      <div className="panel-head"><h2>{t('rentAllocation')}</h2><span className="badge">{rent.data ? formatMoney(rent.data.flatRentPaisa) : '—'}</span></div>
      {rent.isPending ? <p className="muted">{t('loading')}</p> : rent.isError ? <p className="error">{(rent.error as Error).message}</p> : <>
        <div className="board-list">{rent.data.rooms.map(room => <div className="board-row" key={room.roomId}>
          <div><strong>{room.roomName}</strong><small>{room.vacantDays.length ? `${room.vacantDays.length} ${t('vacantDays')}` : t('fullyAssigned')}</small></div>
          <strong>{formatMoney(room.monthlyRentPaisa)}</strong>
        </div>)}</div>
        {rent.data.posted && <p className="notice success">{t('rentPosted')}</p>}
        {editable && !rent.data.posted && <form className="board-form" onSubmit={e => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const vacancyAllocations = rent.data!.rooms.filter(room => room.vacantDays.length).map(room => ({
            roomId: room.roomId, memberId: String(data.get(`member-${room.roomId}`)),
            amount: room.vacantCostPaisa, reason: String(data.get(`reason-${room.roomId}`))
          }));
          save('/rent/post', { periodId, vacancyAllocations }, t('rentPosted'));
        }}>
          {rent.data.rooms.filter(room => room.vacantDays.length).map(room => <div className="vacancy-fields" key={room.roomId}>
            <p><strong>{room.roomName}</strong> · {t('vacantCost')} {formatMoney(room.vacantCostPaisa)}</p>
            <label>{t('responsibleMember')}<select name={`member-${room.roomId}`} required>{members.data.map(m => <option key={m.id} value={m.id}>{m.user.name}</option>)}</select></label>
            <label>{t('reason')}<input name={`reason-${room.roomId}`} minLength={3} required /></label>
          </div>)}
          <button className="primary" disabled={busy}>{t('postRent')}</button>
        </form>}
      </>}
    </section>

    <section className="panel">
      <div className="panel-head"><h2>{t('utilityBill')}</h2><span className="subtle">{categories.data.length} {t('categories')}</span></div>
      {editable && <form className="board-form" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const method = String(data.get('method'));
        save('/utilities', {
          periodId, categoryId: String(data.get('categoryId')), method,
          amount: method === 'fixed' ? undefined : String(data.get('amount')),
          rate: method === 'fixed' ? String(data.get('rate')) : undefined,
          memberIds: data.getAll('memberIds').map(String)
        }, t('utilityPosted'));
      }}>
        <div className="board-fields">
          <label>{t('category')}<select name="categoryId" required>{categories.data.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>{t('method')}<select name="method" defaultValue="memberDays" onChange={e => { const form = e.currentTarget.form; if (!form) return; const amount = form.querySelector<HTMLInputElement>('[name=amount]')!; const rate = form.querySelector<HTMLInputElement>('[name=rate]')!; amount.disabled = e.target.value === 'fixed'; amount.required = !amount.disabled; rate.disabled = e.target.value !== 'fixed'; rate.required = !rate.disabled; }}>
            <option value="memberDays">{t('memberDays')}</option><option value="equal">{t('equalShares')}</option><option value="fixed">{t('fixedRate')}</option>
          </select></label>
          <label>{t('amount')}<input name="amount" type="number" min="0.01" step="0.01" required /></label>
          <label>{t('ratePerMember')}<input name="rate" type="number" min="0.01" step="0.01" disabled /></label>
        </div>
        <fieldset className="member-checks"><legend>{t('eligibleMembers')}</legend>{members.data.map(m => <label key={m.id}><input type="checkbox" name="memberIds" value={m.id} defaultChecked />{m.user.name}</label>)}</fieldset>
        <button className="primary" disabled={busy}>{t('postUtility')}</button>
      </form>}
    </section>

    <section className="panel">
      <div className="panel-head"><h2>{t('mealTotals')}</h2><span className="subtle">{period.mealMode === 'SUMMARY' ? t('saveEachMember') : t('saveEachDay')}</span></div>
      {editable && <form className="board-form meal-settings" key={`${periodId}-${period.mealMode}-${period.breakfastHalf}`} onSubmit={e => {
        e.preventDefault(); const data = new FormData(e.currentTarget);
        const mode = String(data.get('mode'));
        if (mode !== period.mealMode && !window.confirm(t('confirmModeSwitch'))) return;
        save('/meal/settings', { periodId, mode, breakfastHalf: data.get('breakfastHalf') === 'half', confirmTransition: mode !== period.mealMode }, t('mealSettingsSaved'));
      }}>
        <label>{t('entryMode')}<select name="mode" defaultValue={period.mealMode}><option value="SUMMARY">{t('summaryMode')}</option><option value="DETAILED">{t('dailyMode')}</option></select></label>
        <label>{t('breakfastWeight')}<select name="breakfastHalf" defaultValue={period.breakfastHalf ? 'half' : 'whole'}><option value="half">0.5</option><option value="whole">1.0</option></select></label>
        <button className="primary" disabled={busy}>{t('saveSettings')}</button>
      </form>}
      {meals.isPending ? <p className="muted">{t('loading')}</p> : meals.isError ? <p className="error">{(meals.error as Error).message}</p> : period.mealMode === 'SUMMARY' ? <div className="meal-entry-list">{members.data.map(member => {
        const current = meals.data.summary.find(row => row.memberId === member.id);
        return <form className="meal-entry" key={`${periodId}-${member.id}-${current?.breakfast}-${current?.lunch}-${current?.dinner}`} onSubmit={e => {
          e.preventDefault(); const data = new FormData(e.currentTarget);
          save('/meal/summary', { periodId, memberId: member.id, breakfast: Number(data.get('breakfast')), lunch: Number(data.get('lunch')), dinner: Number(data.get('dinner')) }, t('mealsSaved'));
        }}>
          <strong>{member.user.name}</strong>
          <label>{t('breakfast')}<input name="breakfast" type="number" min="0" step="1" defaultValue={current?.breakfast ?? ''} required disabled={!editable} /></label>
          <label>{t('lunch')}<input name="lunch" type="number" min="0" step="1" defaultValue={current?.lunch ?? ''} required disabled={!editable} /></label>
          <label>{t('dinner')}<input name="dinner" type="number" min="0" step="1" defaultValue={current?.dinner ?? ''} required disabled={!editable} /></label>
          {editable && <button disabled={busy}>{t('save')}</button>}
        </form>;
      })}</div> : <form className="board-form daily-entry" key={`${periodId}-${detailMember}-${detailDate}-${currentDaily?.breakfast}-${currentDaily?.lunch}-${currentDaily?.dinner}`} onSubmit={e => {
        e.preventDefault(); const data = new FormData(e.currentTarget);
        save('/meal/daily', { periodId, memberId: detailMember, date: detailDate, breakfast: Number(data.get('breakfast')), lunch: Number(data.get('lunch')), dinner: Number(data.get('dinner')) }, t('mealsSaved'));
      }}>
        <div className="board-fields">
          <label>{t('member')}<select value={detailMember} onChange={e => setMealMember(e.target.value)}>{members.data.map(m => <option key={m.id} value={m.id}>{m.user.name}</option>)}</select></label>
          <label>{t('date')}<input type="date" min={period.month.slice(0, 10)} max={monthEnd} value={detailDate} onChange={e => setMealDate(e.target.value)} /></label>
          <label>{t('breakfast')}<input name="breakfast" type="number" min="0" step="1" defaultValue={currentDaily?.breakfast ?? ''} required disabled={!editable} /></label>
          <label>{t('lunch')}<input name="lunch" type="number" min="0" step="1" defaultValue={currentDaily?.lunch ?? ''} required disabled={!editable} /></label>
          <label>{t('dinner')}<input name="dinner" type="number" min="0" step="1" defaultValue={currentDaily?.dinner ?? ''} required disabled={!editable} /></label>
        </div>
        {editable && <button className="primary" disabled={busy}>{t('saveDay')}</button>}
      </form>}
    </section>

    <section className="panel">
      <div className="panel-head"><h2>{t('closeMonth')}</h2><span className="badge">{period.status}</span></div>
      {calculation.data ? <p className="muted">{t('approvedGroceries')}: {formatMoney(calculation.data.expense)} · {t('mealUnits')}: {calculation.data.weightedUnits}</p> : <p className="muted">{t('calculationUnavailable')}</p>}
      {editable && <div className="board-actions">
        <button disabled={busy || !calculation.data} onClick={() => save(`/periods/${periodId}/confirm-calculation`, { revision: calculation.data!.revision }, t('calculationConfirmed'))}>{t('confirmCalculation')}</button>
        <button className="primary" disabled={busy} onClick={() => { if (window.confirm(t('confirmClose'))) save(`/periods/${periodId}/close`, {}, t('monthClosed')); }}>{t('closeMonth')}</button>
      </div>}
      {period.status === 'CLOSED' && <button onClick={() => { const reason = window.prompt(t('reopenReason')); if (reason?.trim()) save(`/periods/${periodId}/reopen`, { reason }, t('monthReopened')); }}>{t('reopenMonth')}</button>}
    </section>
  </div>;
}
