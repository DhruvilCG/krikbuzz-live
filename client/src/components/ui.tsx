import { useEffect, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion';
import { Link } from 'react-router-dom';
import { CircleAlert, LoaderCircle, RotateCw } from 'lucide-react';
import type { MatchStatus, OverBall, TeamInfo } from '@krikbuzz/shared';

const variants = {
  primary: 'bg-lime text-ink hover:bg-[#d4ff45] font-semibold',
  secondary: 'bg-raised text-fg border border-line hover:border-dim font-medium',
  ghost: 'text-soft hover:text-fg hover:bg-raised font-medium',
  danger: 'bg-live/15 text-[#ff9a9d] border border-live/40 hover:bg-live/25 font-medium',
};
const sizes = { sm: 'h-9 px-3 text-sm', md: 'h-11 px-5 text-[0.95rem]', lg: 'h-13 px-7 text-base' };
type Look = { variant?: keyof typeof variants; size?: keyof typeof sizes };
export const buttonClass = ({ variant = 'primary', size = 'md' }: Look = {}, extra = '') =>
  `inline-flex items-center justify-center gap-2 rounded-xl whitespace-nowrap transition-colors disabled:opacity-50 ${variants[variant]} ${sizes[size]} ${extra}`;

export function Button({ variant, size, busy, className, children, ...rest }: Look & { busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} disabled={rest.disabled || busy} aria-busy={busy || undefined} className={buttonClass({ variant, size }, className)}>{busy && <LoaderCircle size={16} className="animate-spin" aria-hidden />}{children}</button>;
}
export function LinkButton({ to, variant, size, className, children }: Look & { to: string; className?: string; children: ReactNode }) {
  return <Link to={to} className={buttonClass({ variant, size }, className)}>{children}</Link>;
}
export function IconButton({ label, active, children, className = '', ...rest }: { label: string; active?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" aria-label={label} title={label} {...rest} className={`grid size-10 shrink-0 place-items-center rounded-xl transition-colors disabled:opacity-40 ${active ? 'bg-lime text-ink' : 'text-soft hover:bg-white/10 hover:text-fg'} ${className}`}>{children}</button>;
}

export function Logo({ compact }: { compact?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/icon.svg" alt="" width={34} height={34} />
      {!compact && <span className="display text-[1.15rem]">Krikbuzz <span className="text-lime">Live</span></span>}
    </span>
  );
}

/** Generated crest: every team's identity comes from its own colours and initials. */
export function Crest({ team, size = 44 }: { team: TeamInfo; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" role="img" aria-label={`${team.name} crest`} className="shrink-0">
      <path d="M24 2 43 8v16c0 11-8 18-19 22C13 42 5 35 5 24V8z" fill={team.primary} />
      <path d="M24 2 43 8v16c0 11-8 18-19 22z" fill="#000" opacity=".16" />
      <path d="M5.500 29h37c-2 7.800-9 13.600-18.500 17C14.500 42.600 7.500 36.800 5.500 29z" fill={team.secondary} opacity=".9" />
      <text x="24" y="23.500" textAnchor="middle" fontFamily="Archivo Variable, sans-serif" fontWeight="800" fontSize="13" fill="#fff" stroke="#000" strokeOpacity=".35" strokeWidth="1.500" paintOrder="stroke">{team.short}</text>
    </svg>
  );
}

export function StatusBadge({ status }: { status: MatchStatus }) {
  const look = {
    LIVE: ['Live', 'bg-live text-white'], PAUSED: ['Paused', 'bg-warn text-ink'], UPCOMING: ['Upcoming', 'bg-raised text-soft'], COMPLETED: ['Result', 'bg-raised text-soft'], ABANDONED: ['Abandoned', 'bg-raised text-soft'],
  }[status];
  return <span className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold ${look[1]}`}>{status === 'LIVE' && <span className="size-1.5 animate-pulse-dot rounded-full bg-white" />}{look[0]}</span>;
}

const chip: Record<OverBall['kind'], string> = {
  dot: 'bg-raised text-dim', run: 'bg-[#22314b] text-fg', four: 'bg-emerald text-ink', six: 'bg-lime text-ink', wicket: 'bg-live text-white', extra: 'bg-transparent text-warn ring-1 ring-warn/60 ring-inset',
};
const spoken = (b: OverBall) => ({ dot: 'dot ball', run: `${b.label} run`, four: 'four', six: 'six', wicket: 'wicket', extra: `extra ${b.label}` })[b.kind];
export function BallChip({ ball, small }: { ball: OverBall; small?: boolean }) {
  return <span aria-label={spoken(ball)} role="img" className={`num inline-grid place-items-center rounded-full font-bold ${small ? 'h-6 min-w-6 px-1 text-[0.68rem]' : 'h-8 min-w-8 px-1.5 text-xs'} ${chip[ball.kind]}`}>{ball.label}</span>;
}

/** Counts to its new value instead of jumping. */
export function Counter({ value, className }: { value: number; className?: string }) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(value);
  const text = useTransform(mv, (v) => String(Math.round(v)));
  useEffect(() => {
    if (reduce) { mv.set(value); return; }
    const a = animate(mv, value, { duration: 0.5, ease: 'easeOut' });
    return () => a.stop();
  }, [value, mv, reduce]);
  return <><motion.span aria-hidden className={className}>{text}</motion.span><span className="sr-only">{value}</span></>;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 px-6 py-10 text-center text-soft">{icon && <span className="text-dim">{icon}</span>}<p className="font-semibold text-fg">{title}</p>{children && <div className="max-w-sm text-sm">{children}</div>}</div>;
}
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <div role="alert" className="flex flex-col items-center gap-3 px-6 py-10 text-center"><CircleAlert className="text-live" aria-hidden /><p className="max-w-sm text-soft">{message}</p>{onRetry && <Button variant="secondary" size="sm" onClick={onRetry}><RotateCw size={15} aria-hidden />Try again</Button>}</div>;
}
export function Skeleton({ className = '' }: { className?: string }) { return <div className={`skeleton ${className}`} aria-hidden />; }

export function Field({ label, error, hint, id, ...rest }: { label: string; error?: string; hint?: string; id: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-soft">{label}</label>
      <input id={id} {...rest} className="field" aria-invalid={!!error} aria-describedby={error || hint ? `${id}-note` : undefined} />
      {(error || hint) && <p id={`${id}-note`} className={`mt-1.5 text-sm ${error ? 'text-[#ff8e92]' : 'text-dim'}`}>{error ?? hint}</p>}
    </div>
  );
}

export interface Tab<T extends string> { id: T; label: string; icon?: ReactNode }
/** Roving-focus tab list (arrow keys, Home, End). */
export function Tabs<T extends string>({ tabs, value, onChange, label, idBase, className = '' }: { tabs: Tab<T>[]; value: T; onChange: (t: T) => void; label: string; idBase: string; className?: string }) {
  const move = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === value);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = tabs[(to + tabs.length) % tabs.length].id;
    onChange(next);
    document.getElementById(`${idBase}-tab-${next}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={label} onKeyDown={move} className={`flex gap-1 overflow-x-auto ${className}`}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" id={`${idBase}-tab-${t.id}`} aria-selected={t.id === value} aria-controls={`${idBase}-panel`} tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}
          className={`relative flex h-11 flex-1 items-center justify-center gap-2 px-3 text-sm font-semibold whitespace-nowrap transition-colors ${t.id === value ? 'text-fg' : 'text-dim hover:text-soft'}`}>
          {t.icon}{t.label}
          {t.id === value && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-lime" />}
        </button>
      ))}
    </div>
  );
}
