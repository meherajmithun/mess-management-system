import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, FileText, RefreshCw } from 'lucide-react';
import { api } from '../services/api';
import { formatMoney } from '../services/money';

type Actor = { name: string; role: 'MANAGER' | 'MEMBER' };
type Period = { id: string; month: string; status: string };
type Overview = { periods: Period[]; balances: Record<string, string>; pending: number; fund?: string; outstandingAdvances: string };

export default function Dashboard({ actor }: { actor: Actor }) {
  const { t, i18n } = useTranslation();
  const overview = useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/overview') });
  if (overview.isPending) return <div className="page-loading"><div className="skeleton wide"/><div className="skeleton"/><div className="skeleton short"/></div>;
  if (overview.isError) return <div className="empty" role="alert"><strong>{t('error')}</strong><button onClick={() => overview.refetch()}><RefreshCw size={16}/>{t('retry')}</button></div>;

  const data = overview.data;
  const active = data.periods.find(period => period.status === 'OPEN') || data.periods[0];
  const periodName = active ? new Intl.DateTimeFormat(i18n.language === 'bn' ? 'bn-BD' : 'en-BD', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(active.month)) : t('noPeriod');
  const cards = [
    { key: 'RENT', label: t('rent'), value: data.balances.RENT },
    { key: 'UTILITY', label: t('utility'), value: data.balances.UTILITY },
    { key: 'MEAL', label: t('meal'), value: data.balances.MEAL },
  ];
  return <div className="dashboard">
    <div className="page-heading dashboard-heading"><div><div className="eyebrow">{t('home')}</div><h1>{t('overviewHeading')}</h1><p className="page-intro">{t('overviewIntro')}</p></div></div>

    <section className="ledger-hero" aria-label={t('period')}>
      <div className="hero-index" aria-hidden="true">ML / {active?.month.slice(0, 7) || '—'}</div>
      <div className="hero-main"><span className="hero-kicker">{t('currentBook')}</span><h2>{periodName}</h2><p>{t('helloMember', { name: actor.name })}</p></div>
      <div className="hero-side"><span className={'hero-status ' + (active?.status.toLowerCase() || 'closed')}><span className="status-dot"/>{active ? t(active.status.toLowerCase()) : t('noPeriod')}</span><span className="hero-side-label">{t('threeAccounts')}</span></div>
    </section>

    <div className="section-heading"><div><span className="section-rule"/><h2>{t('accountBalances')}</h2></div><small>{t('balanceHint')}</small></div>
    <div className="metric-grid">
      {cards.map((card, index) => <div className={'metric metric-' + card.key.toLowerCase()} key={card.key}><div className="metric-top"><span className="metric-number">0{index + 1}</span><span className="metric-label">{card.label}</span></div><strong>{formatMoney(card.value)}</strong><small className={card.value?.startsWith('-') ? 'due' : 'credit'}>{card.value?.startsWith('-') ? t('due') : t('credit')}</small></div>)}
      {actor.role === 'MANAGER' && <><div className="metric metric-fund"><div className="metric-top"><span className="metric-number">04</span><span className="metric-label">{t('fund')}</span></div><strong>{formatMoney(data.fund)}</strong><small>{t('availableCash')}</small></div><div className="metric metric-advance"><div className="metric-top"><span className="metric-number">05</span><span className="metric-label">{t('advances')}</span></div><strong>{formatMoney(data.outstandingAdvances)}</strong><small>{t('awaitingSettlement')}</small></div></>}
    </div>

    <div className="content-grid">
      <section className="panel periods-panel"><div className="panel-head"><h2>{t('periods')}</h2><span className="subtle">{data.periods.length} {t('months')}</span></div>
        {data.periods.length ? data.periods.map(period => <div className="list-row" key={period.id}><span className="row-icon"><FileText size={18}/></span><div><strong>{new Intl.DateTimeFormat(i18n.language === 'bn' ? 'bn-BD' : 'en-BD', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(period.month))}</strong><small>{t('accountingPeriod')}</small></div><span className={'badge ' + period.status.toLowerCase()}>{t(period.status.toLowerCase())}</span></div>) : <p className="muted">{t('noPeriod')}</p>}
      </section>
      <section className="panel action-panel"><div className="panel-head"><h2>{actor.role === 'MANAGER' ? t('pendingApprovals') : t('pendingClaims')}</h2><span className="count">{data.pending}</span></div><p className="muted">{data.pending ? t('pendingCount', { count: data.pending }) : t('nothingPending')}</p><NavLink className="inline-link" to="/accounts">{t('viewAccounts')} <ArrowUpRight size={17}/></NavLink>{actor.role === 'MANAGER' && <NavLink className="inline-link secondary" to="/manage">{t('manageMonth')} <ChevronRight size={17}/></NavLink>}</section>
    </div>
  </div>;
}
