import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, post } from '../services/api';

type Period = { id: string; month: string; status: string };
type Member = { id: string; user: { name: string } };

export function ReversePaymentButton({ id }: { id: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const reverse = useMutation({ mutationFn: (reason: string) => post(`/payments/${id}/reverse`, { reason }), onSuccess: () => { setError(''); qc.invalidateQueries(); }, onError: (cause: Error) => setError(cause.message) });
  return <div className="review-actions"><button disabled={reverse.isPending} onClick={() => {
    const reason = window.prompt(t('reverseReason'))?.trim();
    if (!reason || reason.length < 3 || !window.confirm(t('confirmReverse'))) return;
    reverse.mutate(reason);
  }}>{t('reversePayment')}</button>{error && <small role="alert" className="error">{error}</small>}</div>;
}

export function RefundPanel() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const periods = useQuery({ queryKey: ['periods'], queryFn: () => api<Period[]>('/periods') });
  const members = useQuery({ queryKey: ['members'], queryFn: () => api<Member[]>('/members') });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const refund = useMutation({ mutationFn: (body: unknown) => post('/refunds', body), onSuccess: () => { setError(''); setMessage(t('refundRecorded')); qc.invalidateQueries(); }, onError: (cause: Error) => { setMessage(''); setError(cause.message); } });
  const openPeriods = periods.data?.filter(row => row.status === 'OPEN') || [];
  return <section className="panel"><div className="panel-head"><h2>{t('recordRefund')}</h2></div>
    {periods.isError || members.isError ? <p role="alert" className="error">{t('error')}</p> : null}
    {error && <p role="alert" className="error">{error}</p>}{message && <p role="status" className="notice success">{message}</p>}
    {openPeriods.length && members.data?.length ? <form className="board-form" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      if (!window.confirm(t('confirmRefund'))) return;
      refund.mutate({ periodId: String(data.get('periodId')), memberId: String(data.get('memberId')), category: String(data.get('category')), amount: String(data.get('amount')), reason: String(data.get('reason')) });
    }}><div className="board-fields">
      <label>{t('period')}<select name="periodId" required>{openPeriods.map(row => <option key={row.id} value={row.id}>{row.month.slice(0, 7)}</option>)}</select></label>
      <label>{t('member')}<select name="memberId" required>{members.data.map(row => <option key={row.id} value={row.id}>{row.user.name}</option>)}</select></label>
      <label>{t('category')}<select name="category" required><option value="RENT">{t('rent')}</option><option value="UTILITY">{t('utility')}</option><option value="MEAL">{t('meal')}</option></select></label>
      <label>{t('amount')}<input name="amount" type="number" min="0.01" step="0.01" required /></label>
      <label>{t('reason')}<input name="reason" minLength={3} maxLength={500} required /></label>
    </div><button className="primary" disabled={refund.isPending}>{t('recordRefund')}</button></form> : <p className="muted">{periods.isPending || members.isPending ? t('loading') : t('noPeriod')}</p>}
  </section>;
}
