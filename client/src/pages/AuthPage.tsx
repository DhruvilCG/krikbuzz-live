import { useEffect, useState } from 'react';
import { DEMO_ACCOUNTS } from '@krikbuzz/shared';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Field } from '../components/ui';
import { useTitle } from '../hooks/useAsync';
import { api, ApiError, errorText } from '../services/api';
import { useAuth } from '../store/auth';
import { safeNext } from '../utils/redirect';


export default function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const signup = mode === 'signup';
  useTitle(signup ? 'Sign up' : 'Sign in');
  const { user, accept } = useAuth();
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Demo logins are listed only when the server says it runs in demo mode (and so has created them).
  const [demo, setDemo] = useState(false);
  useEffect(() => { api.config().then((c) => setDemo(c.demo)).catch(() => setDemo(false)); }, []);
  if (user) return <Navigate to={next} replace />;

  const signInAs = async (account: (typeof DEMO_ACCOUNTS)[number]) => {
    setForm({ name: '', email: account.email, password: account.password });
    setErrors({}); setBusy(true);
    try {
      accept(await api.login({ email: account.email, password: account.password }), `Signed in as ${account.name}.`);
      navigate(next, { replace: true });
    } catch (err) { setErrors({ form: errorText(err) }); } finally { setBusy(false); }
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => { setForm({ ...form, [k]: e.target.value }); setErrors((x) => ({ ...x, [k]: '', form: '' })); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (signup && form.name.trim().length < 2) found.name = 'Enter your name.';
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) found.email = 'Enter a valid email address.';
    if (!form.password) found.password = 'Enter your password.'; else if (signup && form.password.length < 8) found.password = 'Use at least 8 characters.';
    else if (signup && !(/[A-Za-z]/.test(form.password) && /\d/.test(form.password))) found.password = 'Include at least one letter and one number.';
    setErrors(found);
    if (Object.keys(found).length) return document.getElementById(`auth-${Object.keys(found)[0]}`)?.focus();
    setBusy(true);
    try {
      const session = signup ? await api.signup(form) : await api.login({ email: form.email, password: form.password });
      const first = session.user.name.split(' ')[0];
      accept(session, signup ? `Welcome to Krikbuzz Live, ${first}! Your account is ready.` : `Welcome back, ${first}. You're signed in.`);
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') setErrors({ email: err.message });
      else if (err instanceof ApiError && Array.isArray(err.details)) setErrors(Object.fromEntries(err.details.map((d) => [d.field, d.message])));
      else setErrors({ form: errorText(err) });
    } finally { setBusy(false); }
  };
  return (
    <div className="mx-auto grid max-w-[1100px] gap-10 px-4 pt-10 sm:px-6 lg:grid-cols-2 lg:pt-16">
      <div className="relative hidden overflow-hidden rounded-card lg:block"><img src="/stadium-night.jpg" alt="" className="absolute inset-0 h-full w-full object-cover" /><div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/30 to-transparent" /><p className="display absolute inset-x-8 bottom-8 text-4xl">Your seat is ready.</p></div>
      <div className="mx-auto w-full max-w-md lg:py-10">
        <h1 className="display text-4xl">{signup ? 'Create your account' : 'Welcome back'}</h1>
        <p className="mt-2 text-soft">{signup ? 'Predict overs, chat with fans and question the match.' : 'Sign in to predict, chat and ask.'}</p>
        <form noValidate onSubmit={submit} className="mt-8 space-y-5">
          {errors.form && <p role="alert" className="rounded-xl border border-live/40 bg-live/10 px-4 py-3 text-sm">{errors.form}</p>}
          {signup && <Field id="auth-name" label="Name" autoComplete="name" value={form.name} onChange={set('name')} error={errors.name} maxLength={60} />}
          <Field id="auth-email" label="Email" type="email" autoComplete="email" value={form.email} onChange={set('email')} error={errors.email} />
          <Field id="auth-password" label="Password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} value={form.password} onChange={set('password')} error={errors.password} hint={signup ? 'At least 8 characters, with a letter and a number.' : undefined} />
          <Button type="submit" size="lg" busy={busy} className="w-full">{signup ? 'Create account' : 'Sign in'}</Button>
        </form>
        {demo && (
          <section aria-labelledby="demo-title" className="mt-8 rounded-xl border border-lime/40 bg-lime/5 p-4">
            <h2 id="demo-title" className="font-semibold">Demo accounts for testing</h2>
            <p className="mt-1 text-sm text-soft">Shared logins: anyone can use them, so their name and password cannot be changed.</p>
            <ul className="mt-3 space-y-3">
              {DEMO_ACCOUNTS.map((a) => (
                <li key={a.email} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-raised/60 p-3 text-sm">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                    <dt className="text-dim">{a.role === 'ADMIN' ? 'Admin' : 'Fan'}</dt><dd className="font-semibold">{a.name}</dd>
                    <dt className="text-dim">Email</dt><dd className="num select-all">{a.email}</dd>
                    <dt className="text-dim">Password</dt><dd className="num select-all">{a.password}</dd>
                  </dl>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void signInAs(a)}>Sign in as {a.role === 'ADMIN' ? 'admin' : 'fan'}</Button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="mt-6 text-sm text-soft">{signup ? 'Already have an account?' : 'New here?'} <Link className="font-semibold text-lime hover:underline" to={`${signup ? '/login' : '/signup'}${params.get('next') ? `?next=${encodeURIComponent(next)}` : ''}`}>{signup ? 'Sign in' : 'Create an account'}</Link></p>
      </div>
    </div>
  );
}
