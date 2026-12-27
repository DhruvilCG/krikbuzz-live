import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertSettings } from '../components/AlertSettings';
import { Button, Field, Skeleton } from '../components/ui';
import { useAsync, useTitle } from '../hooks/useAsync';
import { Page } from '../layouts/AppLayout';
import { api, errorText } from '../services/api';
import { useAuth } from '../store/auth';

type Form = 'name' | 'password' | 'everywhere';

export default function ProfilePage() {
  useTitle('Profile');
  const { user, accept, logout } = useAuth();
  const navigate = useNavigate();
  const { data, error } = useAsync(api.me, []);
  const [name, setName] = useState(user!.name);
  const [pw, setPw] = useState({ current: '', next: '' });
  const [note, setNote] = useState<{ form: Form; ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<Form | null>(null);
  const save = (form: Form, body: Parameters<typeof api.updateMe>[0], done: string) => async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(form); setNote(null);
    try {
      accept(await api.updateMe(body));
      setNote({ form, ok: true, text: done });
      if (form === 'password') setPw({ current: '', next: '' });
    } catch (err) { setNote({ form, ok: false, text: errorText(err) }); } finally { setBusy(null); }
  };
  const everywhere = async () => {
    setBusy('everywhere'); setNote(null);
    try { accept(await api.signOutEverywhere()); setNote({ form: 'everywhere', ok: true, text: 'Every other device has been signed out.' }); }
    catch (err) { setNote({ form: 'everywhere', ok: false, text: errorText(err) }); } finally { setBusy(null); }
  };
  const message = (form: Form) => note?.form === form && <p role="status" className={`text-sm ${note.ok ? 'text-emerald' : 'text-[#ff8e92]'}`}>{note.text}</p>;
  const s = data?.stats;
  return (
    <Page className="!max-w-4xl">
      <header className="flex flex-wrap items-center gap-5">
        <span className="grid size-18 place-items-center rounded-2xl bg-emerald text-3xl font-bold text-ink">{user!.name[0].toUpperCase()}</span>
        <div className="min-w-0 flex-1"><h1 className="display truncate text-4xl">{user!.name}</h1><p className="truncate text-soft">{user!.email}{user!.role === 'ADMIN' && ', administrator'}</p></div>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" busy={busy === 'everywhere'} onClick={() => void everywhere()} title="Signs out your other browsers and devices; this one stays signed in">Sign out other devices</Button>
          <Button variant="secondary" onClick={() => { navigate('/'); logout(); }}>Sign out</Button>
        </div>
      </header>
      <div className="mt-3 min-h-5">{message('everywhere')}</div>
      <dl className="card mt-5 grid grid-cols-2 gap-6 p-6 sm:grid-cols-4">{([['Points', s?.points], ['Predictions', s?.predictions], ['Exact calls', s?.exact], ['Messages', s?.messages]] as const).map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="mt-1 text-3xl font-bold">{v ?? (error ? <span className="text-base text-dim">Unavailable</span> : <Skeleton className="h-9 w-14" />)}</dd></div>)}</dl>
      <div className="mt-5 grid gap-5 md:grid-cols-2">
        <form onSubmit={save('name', { name }, 'Name saved.')} className="card space-y-4 p-6">
          <h2 className="text-lg font-bold">Display name</h2>
          <Field id="p-name" label="Name" autoComplete="name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} hint="Shown in chat and on leaderboards." />
          <Button type="submit" busy={busy === 'name'} disabled={name.trim().length < 2 || name.trim() === user!.name}>Save name</Button>{message('name')}
        </form>
        <form onSubmit={save('password', { currentPassword: pw.current, newPassword: pw.next }, 'Password changed. Other devices were signed out.')} className="card space-y-4 p-6">
          <h2 className="text-lg font-bold">Password</h2>
          <Field id="p-cur" label="Current password" type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          <Field id="p-new" label="New password" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} hint="At least 8 characters, with a letter and a number." />
          <Button type="submit" busy={busy === 'password'} disabled={!pw.current || pw.next.length < 8}>Change password</Button>{message('password')}
        </form>
      </div>
      <div className="mt-5"><AlertSettings /></div>
    </Page>
  );
}
