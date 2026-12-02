import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post } from '../services/api';
import './manager-tools.css';

export default function ProfilePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const account = useQuery({ queryKey: ['me'], queryFn: () => api<{ actor: { name: string } }>('/auth/me') });
  const periods = useQuery({ queryKey: ['periods'], queryFn: () => api<{ id: string; status: string }[]>('/periods') });
  const openPeriod = periods.data?.find(p => p.status === 'OPEN');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  return <div className="month-board">
    <div className="page-heading"><div><div className="eyebrow">{t('profile')}</div><h1>{t('changePassword')}</h1></div></div>
    {openPeriod && <section className="panel"><h2>{t('profile')}</h2><form className="board-form" onSubmit={async event => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      setBusy(true); setError(''); setMessage('');
      try { await api('/auth/profile', { method: 'PATCH', body: JSON.stringify({ periodId: openPeriod.id, name: String(data.get('name')), locale: String(data.get('locale')) }) }); await qc.invalidateQueries({ queryKey: ['me'] }); setMessage(t('profileSaved')); }
      catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
    }}><label>{t('name')}<input name="name" key={account.data?.actor.name} defaultValue={account.data?.actor.name || ''} minLength={2} required /></label><label>{t('language')}<select name="locale" defaultValue={localStorage.getItem('locale') || 'en'}><option value="en">English</option><option value="bn">বাংলা</option></select></label><button disabled={busy}>{t('save')}</button></form></section>}
    <section className="panel">
      <form className="board-form" onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        setError(''); setMessage('');
        const currentPassword = String(data.get('currentPassword'));
        const newPassword = String(data.get('newPassword'));
        if (newPassword !== String(data.get('confirmPassword'))) { setError(t('passwordMismatch')); return; }
        setBusy(true);
        try {
          await post('/auth/password', { currentPassword, newPassword });
          form.reset(); setMessage(t('passwordChanged'));
        } catch (cause) { setError((cause as Error).message); }
        finally { setBusy(false); }
      }}>
        <label>{t('currentPassword')}<input type="password" name="currentPassword" autoComplete="current-password" required /></label>
        <label>{t('newPassword')}<input type="password" name="newPassword" autoComplete="new-password" minLength={12} required /></label>
        <label>{t('confirmPassword')}<input type="password" name="confirmPassword" autoComplete="new-password" minLength={12} required /></label>
        {error && <p role="alert" className="error">{error}</p>}
        {message && <p role="status" className="notice success">{message}</p>}
        <button className="primary" disabled={busy}>{t('changePassword')}</button>
      </form>
    </section>
  </div>;
}
