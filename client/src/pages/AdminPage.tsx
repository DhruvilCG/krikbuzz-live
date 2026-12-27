import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Pause, Play, RotateCcw, Settings2, Square } from 'lucide-react';
import type { MatchSummary } from '@krikbuzz/shared';
import { AiMeter } from '../components/AiMeter';
import { matchLine, sideScore } from '../components/MatchCard';
import { Button, Empty, ErrorState, Skeleton, StatusBadge } from '../components/ui';
import { useAsync, useInterval, useTitle } from '../hooks/useAsync';
import { Page } from '../layouts/AppLayout';
import { api, errorText, type MatchSettings, type TeamWithPlayers } from '../services/api';
import { when } from '../utils/format';
import { defaultStart, startTimeError, toLocalInput, venueError } from '../utils/schedule';

const PRESETS = [['BALANCED', 'Balanced'], ['BATTING', 'Batting friendly'], ['BOWLING', 'Bowling friendly']] as const;
const finished = (m: MatchSummary) => m.status === 'COMPLETED' || m.status === 'ABANDONED';
/** Only what the admin changed is sent, so an untouched field is never rewritten (or re-checked). */
function changes(m: MatchSummary, s: MatchSettings): Partial<MatchSettings> {
  const was: Record<string, unknown> = { homeTeamId: m.home.id, awayTeamId: m.away.id, oversLimit: m.oversLimit, intervalMs: m.intervalMs, preset: m.preset, venue: m.venue, scheduledAt: toLocalInput(new Date(m.scheduledAt)) };
  const now: Record<string, unknown> = { ...s, scheduledAt: s.scheduledAt && toLocalInput(new Date(s.scheduledAt)) };
  const keys = (Object.keys(now) as (keyof MatchSettings)[]).filter((k) => now[k] !== undefined && now[k] !== was[k] && (m.status === 'UPCOMING' || !['homeTeamId', 'awayTeamId', 'oversLimit', 'scheduledAt'].includes(k)));
  return Object.fromEntries(keys.map((k) => [k, s[k]]));
}

export default function AdminPage() {
  useTitle('Control room');
  const { data, error, reload } = useAsync(api.matches, []);
  const teams = useAsync(api.teams, []);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  useInterval(() => void reload(), 3000);
  const run = async (key: string, work: () => Promise<unknown>, text: string) => {
    setBusy(key); setNote(null);
    try { await work(); setNote({ ok: true, text }); setEditing(null); setConfirming(null); await reload(); }
    catch (e) { setNote({ ok: false, text: errorText(e) }); }
    finally { setBusy(null); }
  };
  const create = (s: MatchSettings) => void run('create', () => api.createMatch(s), `Match created for ${when(s.scheduledAt!)}. It goes live by itself then, or press Start in the list.`);

  return (
    <Page>
      <h1 className="display text-4xl sm:text-5xl">Control room</h1>
      <p role="status" className={`mt-3 min-h-6 text-sm ${note ? (note.ok ? 'text-emerald' : 'text-[#ff8e92]') : 'text-soft'}`}>{note?.text ?? 'Start, pause and configure simulated matches.'}</p>
      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[1fr_380px]">
        <section aria-label="Matches" className="space-y-3">
          {error && !data && <ErrorState message={error} onRetry={() => void reload()} />}
          {!data && !error && [0, 1, 2].map((i) => <Skeleton key={i} className="h-28 !rounded-card" />)}
          {data && !data.matches.length && <div className="card"><Empty title="No matches">Create one to begin.</Empty></div>}
          {data?.matches.map((m) => {
            const act = (action: string, text: string) => void run(`${m.id}:${action}`, () => api.simulate(m.id, action), text);
            const is = (a: string) => busy === `${m.id}:${a}`;
            const scores = [m.home, m.away].map((t) => { const s = sideScore(m, t); return s && `${t.short} ${s.score} (${s.overs})`; }).filter(Boolean).join(', ');
            return (
              <article key={m.id} aria-label={m.title} className="card p-5">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                  <StatusBadge status={m.status} />
                  <div className="min-w-48 flex-1">
                    <Link to={`/matches/${m.id}`} className="font-bold hover:text-lime">{m.home.name} v {m.away.name}</Link>
                    <p className="num text-sm text-soft">{scores || matchLine(m)}</p>
                    <p className="num text-xs text-dim">{m.venue}. {m.oversLimit} overs, a ball every {m.intervalMs / 1000} s, {m.lastSeq} bowled</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {m.status === 'UPCOMING' && <Button size="sm" busy={is('start')} onClick={() => act('start', `${m.title} is live.`)}><Play size={15} aria-hidden />Start</Button>}
                    {m.status === 'LIVE' && <Button size="sm" variant="secondary" busy={is('pause')} onClick={() => act('pause', `${m.title} is paused.`)}><Pause size={15} aria-hidden />Pause</Button>}
                    {m.status === 'PAUSED' && <Button size="sm" busy={is('resume')} onClick={() => act('resume', `${m.title} has resumed.`)}><Play size={15} aria-hidden />Resume</Button>}
                    {!finished(m) && <Button size="sm" variant="ghost" aria-expanded={editing === m.id} onClick={() => setEditing(editing === m.id ? null : m.id)}><Settings2 size={15} aria-hidden />Settings</Button>}
                    {!finished(m) && (confirming === m.id
                      ? <><Button size="sm" variant="danger" busy={is('stop')} onClick={() => act('stop', `${m.title} was abandoned.`)}>Abandon match</Button><Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>Keep</Button></>
                      : <Button size="sm" variant="ghost" onClick={() => setConfirming(m.id)}><Square size={14} aria-hidden />Stop</Button>)}
                    {finished(m) && <Button size="sm" variant="secondary" busy={is('restart')} onClick={() => act('restart', `A rematch of ${m.title} is live.`)}><RotateCcw size={15} aria-hidden />Play a rematch</Button>}
                  </div>
                </div>
                {editing === m.id && teams.data && <SettingsForm teams={teams.data} initial={m} started={m.status !== 'UPCOMING'} busy={busy === 'save'} submit="Save settings" onSubmit={(s) => void run('save', () => api.updateMatch(m.id, changes(m, s)), 'Settings saved.')} />}
              </article>
            );
          })}
        </section>
        <div className="space-y-6 xl:sticky xl:top-20">
        <AiMeter />
        <section className="card p-5">
          <h2 className="text-lg font-bold">New match</h2>
          {teams.data && teams.data.length < 2 ? <Empty title="Two teams are needed">Add teams first: run <code>npm run db:seed</code>, then reload this page.</Empty> : teams.data ? <SettingsForm teams={teams.data} busy={busy === 'create'} submit="Create match" onSubmit={create} /> : teams.error ? <ErrorState message={teams.error} onRetry={() => void teams.reload()} /> : <Skeleton className="mt-4 h-64" />}
        </section>
        </div>
      </div>
    </Page>
  );
}

interface FormProps { teams: TeamWithPlayers[]; initial?: MatchSummary; started?: boolean; busy: boolean; submit: string; onSubmit: (s: MatchSettings) => void }
function SettingsForm({ teams, initial, started, busy, submit, onSubmit }: FormProps) {
  const [f, set] = useState({
    homeTeamId: initial?.home.id ?? teams[0].id, awayTeamId: initial?.away.id ?? teams[1].id,
    oversLimit: String(initial?.oversLimit ?? 20), seconds: String((initial?.intervalMs ?? 10_000) / 1000), preset: initial?.preset ?? 'BALANCED',
    venue: initial?.venue ?? '', start: initial ? toLocalInput(new Date(initial.scheduledAt)) : defaultStart(),
  });
  const [touched, setTouched] = useState(false);
  const id = initial?.id ?? 'new';
  const overs = Number(f.oversLimit);
  const seconds = Number(f.seconds);
  const same = f.homeTeamId === f.awayTeamId;
  // The start time is only checked when it can still change (a new or upcoming match) and was edited or is new.
  const startChanged = !initial || f.start !== toLocalInput(new Date(initial.scheduledAt));
  const errors = { venue: venueError(f.venue, Boolean(initial)), start: !started && startChanged ? startTimeError(f.start) : null };
  const valid = !same && Number.isInteger(overs) && overs >= 1 && overs <= 50 && seconds >= 1 && seconds <= 30 && !errors.venue && !errors.start;
  const select = (key: 'homeTeamId' | 'awayTeamId' | 'preset', label: string, options: (readonly [string, string])[], disabled?: boolean) => (
    <label className="block text-sm font-medium text-soft">{label}
      <select className="field mt-1.5" disabled={disabled} value={f[key]} onChange={(e) => set({ ...f, [key]: e.target.value })}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    </label>
  );
  const number = (key: 'oversLimit' | 'seconds', label: string, min: number, max: number, step: number, disabled?: boolean) => (
    <label htmlFor={`${id}-${key}`} className="block text-sm font-medium text-soft">{label}
      <input id={`${id}-${key}`} type="number" inputMode="decimal" min={min} max={max} step={step} disabled={disabled} className="field mt-1.5" value={f[key]} onChange={(e) => set({ ...f, [key]: e.target.value })} />
    </label>
  );
  const text = (key: 'venue' | 'start', label: string, type: string, extra: { placeholder?: string; disabled?: boolean; hint?: string }) => (
    <label htmlFor={`${id}-${key}`} className="block text-sm font-medium text-soft">{label}
      <input id={`${id}-${key}`} type={type} disabled={extra.disabled} placeholder={extra.placeholder} maxLength={key === 'venue' ? 80 : undefined} aria-invalid={touched && Boolean(errors[key])} aria-describedby={`${id}-${key}-note`} className="field mt-1.5" value={f[key]} onChange={(e) => set({ ...f, [key]: e.target.value })} onBlur={() => setTouched(true)} />
      <span id={`${id}-${key}-note`} className={`mt-1 block text-xs ${touched && errors[key] ? 'text-[#ff8e92]' : 'text-dim'}`}>{(touched && errors[key]) || extra.hint}</span>
    </label>
  );
  const list = teams.map((t) => [t.id, t.name] as const);
  return (
    <form noValidate className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); setTouched(true); if (valid) onSubmit({ homeTeamId: f.homeTeamId, awayTeamId: f.awayTeamId, oversLimit: overs, intervalMs: Math.round(seconds * 1000), preset: f.preset, ...(f.venue.trim() && { venue: f.venue.trim() }), ...(!started && { scheduledAt: new Date(f.start).toISOString() }) }); }}>
      {select('homeTeamId', 'Home team', list, started)}{select('awayTeamId', 'Away team', list, started)}
      {number('oversLimit', 'Overs per side', 1, 50, 1, started)}{number('seconds', 'Seconds between balls', 1, 30, 0.5)}
      {text('venue', 'Venue', 'text', { placeholder: initial ? undefined : `${teams.find((t) => t.id === f.homeTeamId)?.city ?? 'Home'} Arena`, hint: initial ? undefined : 'Leave empty to use the home city\'s ground.' })}
      {text('start', 'Start time', 'datetime-local', { disabled: started, hint: started ? 'The match has started.' : 'It goes live by itself at this time.' })}
      {select('preset', 'Conditions', [...PRESETS])}
      <div className="flex items-end"><Button type="submit" busy={busy} disabled={!valid} className="w-full">{submit}</Button></div>
      <p className="text-xs text-dim sm:col-span-2">{same ? <span className="text-warn">Choose two different teams.</span> : started ? 'Teams and overs are fixed once a match starts. Other changes apply from the next ball.' : 'Outcomes use configurable simulation weights, not real statistics.'}</p>
    </form>
  );
}
