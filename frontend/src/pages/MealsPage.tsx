import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';

type Period = { id: string; month: string; status: string; mealMode: 'SUMMARY' | 'DETAILED' };
type MealCount = { memberId: string; breakfast: number | null; lunch: number | null; dinner: number | null; date?: string };
type MealResponse = { summary: MealCount[]; daily: MealCount[] };

export default function MealsPage({ manager }: { manager: boolean }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState('');
  const periods = useQuery({ queryKey: ['periods'], queryFn: () => api<Period[]>('/periods') });
  const members = useQuery({ queryKey: ['members'], queryFn: () => api<{ id: string; user: { name: string } }[]>('/members'), enabled: manager });
  const selected = chosen || periods.data?.find(period => period.status === 'OPEN')?.id || periods.data?.[0]?.id || '';
  const period = periods.data?.find(row => row.id === selected);
  const meals = useQuery({ queryKey: ['meal', selected], queryFn: () => api<MealResponse>(`/meal?periodId=${selected}`), enabled: !!selected });
  const rows = period?.mealMode === 'DETAILED' ? meals.data?.daily : meals.data?.summary;
  return <div className="month-board">
    <div className="page-heading"><div><div className="eyebrow">{t('meals')}</div><h1>{t('mealTotals')}</h1></div>
      <label className="month-picker">{t('period')}<select value={selected} onChange={event => setChosen(event.target.value)}>{periods.data?.map(row => <option key={row.id} value={row.id}>{row.month.slice(0, 7)} · {row.status}</option>)}</select></label>
    </div>
    {periods.isPending || meals.isPending ? <section className="panel">{t('loading')}</section> : periods.isError || meals.isError ? <section className="panel error" role="alert">{t('error')}</section> : !period ? <section className="panel">{t('noPeriod')}</section> : <section className="panel">
      <div className="panel-head"><h2>{period.mealMode === 'DETAILED' ? t('dailyMode') : t('summaryMode')}</h2><span className="subtle">{rows?.length || 0} {t('history')}</span></div>
      {rows?.length ? <div className="board-list">{rows.map((row, index) => <div className="board-row" key={`${row.memberId}-${row.date || index}`}>
        <div><strong>{[manager ? members.data?.find(member => member.id === row.memberId)?.user.name : undefined, row.date?.slice(0, 10)].filter(Boolean).join(' · ') || t('period')}</strong><small>{t('breakfast')}: {row.breakfast ?? '—'} · {t('lunch')}: {row.lunch ?? '—'} · {t('dinner')}: {row.dinner ?? '—'}</small></div>
      </div>)}</div> : <p className="muted">{t('empty')}</p>}
    </section>}
  </div>;
}
