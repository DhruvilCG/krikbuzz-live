import { useState } from 'react';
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
  if (user) return <Navigate to={next} replace />;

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
        <p className="mt-6 text-sm text-soft">{signup ? 'Already have an account?' : 'New here?'} <Link className="font-semibold text-lime hover:underline" to={`${signup ? '/login' : '/signup'}${params.get('next') ? `?next=${encodeURIComponent(next)}` : ''}`}>{signup ? 'Sign in' : 'Create an account'}</Link></p>
      </div>
    </div>
  );
}
