import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FileText, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import { formatMoney } from '../services/money';

type Member = { id: string; status: string; joinedAt: string; leftAt?: string | null; user: { name: string; phone: string } };
type Room = { id: string; name: string; active: boolean; rents?: { effectiveMonth: string; amountPaisa: string }[]; assignments: { id: string; startAt: string; endAt?: string | null; member: { user: { name: string } } }[] };
type Utility = { id: string; amountPaisa?: string; method: string; category: { name: string }; allocations: { id: string; amountPaisa: string; eligibleDays: number; reason?: string }[] };
type Statement = { id: string; category: string; openingPaisa: string; paymentsPaisa: string; chargesPaisa: string; adjustmentsPaisa: string; closingPaisa: string; revision: number; period: { month: string }; member: { user: { name: string } } };
type Audit = { id: string; action: string; entity: string; createdAt: string; reason?: string | null };
type StatusEvent = { id: string; previousStatus: string; status: string; effectiveAt: string; reason: string };
type Kind = 'members' | 'rooms' | 'utilities' | 'statements' | 'audit';

function MemberHistory({ id }: { id: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const history = useQuery({ queryKey: ['member-history', id], queryFn: () => api<StatusEvent[]>(`/members/${id}/history`), enabled: open });
  return <details onToggle={event => setOpen(event.currentTarget.open)}><summary>{t('statusHistory')}</summary>
    {history.isPending ? <p className="muted">{t('loading')}</p> : history.isError ? <p role="alert" className="error">{t('error')}</p> : history.data?.length ? history.data.map(event => <p className="muted" key={event.id}>{event.effectiveAt.slice(0, 10)} · {event.previousStatus} → {event.status} · {event.reason}</p>) : <p className="muted">{t('empty')}</p>}
  </details>;
}

export default function RecordsPage({ kind, manager }: { kind: Kind; manager: boolean }) {
  const { t } = useTranslation();
  const query = useQuery({ queryKey: [kind], queryFn: () => api<Member[] | Room[] | Utility[] | Statement[] | Audit[]>(`/${kind}`) });
  const rows = query.data;
  const title = t(kind);
  return <div className="month-board">
    <div className="page-heading"><div><div className="eyebrow">MESSLEDGER</div><h1>{title}</h1></div>
      {kind === 'statements' && <a className="primary compact" href="/api/v1/statements.csv">{t('downloadCsv')}</a>}
    </div>
    <section className="panel">
      {query.isPending ? <p className="muted">{t('loading')}</p> : query.isError ? <div role="alert" className="empty"><strong>{t('error')}</strong><button onClick={() => query.refetch()}><RefreshCw size={16}/>{t('retry')}</button></div> : !rows?.length ? <div className="empty"><FileText size={24}/><strong>{t('empty')}</strong></div> : <div className="board-list">
        {kind === 'members' && (rows as Member[]).map(row => <div className="board-row" key={row.id}><div><strong>{row.user.name}</strong><small>{row.user.phone} · {row.status} · {t('joiningDate')}: {row.joinedAt.slice(0, 10)}{row.leftAt ? ` · ${t('endDate')}: ${row.leftAt.slice(0, 10)}` : ''}</small><MemberHistory id={row.id}/></div></div>)}
        {kind === 'rooms' && (rows as Room[]).map(row => <div className="board-row" key={row.id}><div><strong>{row.name}</strong><small>{row.assignments.length ? row.assignments.map(assignment => `${assignment.member.user.name} (${assignment.startAt.slice(0, 10)}–${assignment.endAt?.slice(0, 10) || t('active')})`).join(' · ') : t('empty')}</small></div><div className="transaction-end">{manager && row.rents?.length ? <strong>{formatMoney([...row.rents].sort((a, b) => b.effectiveMonth.localeCompare(a.effectiveMonth))[0].amountPaisa)}</strong> : null}<span className={'badge ' + (row.active ? 'approved' : 'closed')}>{row.active ? t('active') : t('closed')}</span></div></div>)}
        {kind === 'utilities' && (rows as Utility[]).map(row => <div className="board-row" key={row.id}><div><strong>{row.category.name}</strong><small>{row.method} · {row.allocations.length} {t('members')}</small>{row.allocations.map(allocation => <small key={allocation.id}>{formatMoney(allocation.amountPaisa)} · {allocation.eligibleDays} {t('eligibleDays')}{allocation.reason ? ` · ${allocation.reason}` : ''}</small>)}</div>{manager && row.amountPaisa ? <strong>{formatMoney(row.amountPaisa)}</strong> : null}</div>)}
        {kind === 'statements' && (rows as Statement[]).map(row => <div className="board-row" key={row.id}><div><strong>{row.period.month.slice(0, 7)} · {t(row.category.toLowerCase())}{manager ? ` · ${row.member.user.name}` : ''}</strong><small>{t('opening')}: {formatMoney(row.openingPaisa)} → {t('closingBalance')}: {formatMoney(row.closingPaisa)}</small><small>{t('statementPayments')}: {formatMoney(row.paymentsPaisa)} · {t('charges')}: {formatMoney(row.chargesPaisa)} · {t('adjustments')}: {formatMoney(row.adjustmentsPaisa)}</small></div><span className="badge">v{row.revision}</span></div>)}
        {kind === 'audit' && (rows as Audit[]).map(row => <div className="board-row" key={row.id}><div><strong>{row.action}</strong><small>{row.entity} · {new Date(row.createdAt).toLocaleString()}{row.reason ? ` · ${row.reason}` : ''}</small></div></div>)}
      </div>}
    </section>
  </div>;
}
