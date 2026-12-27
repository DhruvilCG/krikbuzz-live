import { useCallback, useEffect, useState } from 'react';
import { Check, Lock, Timer } from 'lucide-react';
import { BUCKETS, type Bucket, type MatchDetail, type PredictionView } from '@krikbuzz/shared';
import { api, ApiError, errorText } from '../../services/api';
import { useAuth } from '../../store/auth';
import { useMatch } from '../../store/match';
import { Button, Empty } from '../ui';
import { SignInPrompt } from './SignInPrompt';

const text = (b: Bucket) => b.replace('-', ' to ').replace('+', ' or more');

export function PredictPanel({ match }: { match: MatchDetail }) {
  const user = useAuth((s) => s.user);
  // The newest delivery received, not the newest one revealed: the lock follows the server.
  const state = useMatch((s) => s.balls.at(-1)?.state ?? s.match?.state ?? null);
  const lastOver = useMatch((s) => s.lastOver);
  const board = useMatch((s) => s.leaderboard);
  const [mine, setMine] = useState<PredictionView[]>([]);
  const [choice, setChoice] = useState<Bucket | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Until the fan's own predictions are known, a submit could duplicate one: wait for them.
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');

  const next = match.status === 'COMPLETED' || match.status === 'ABANDONED' ? null : state ? state.nextOver : { innings: 1, over: 1 };
  const existing = next && mine.find((p) => p.innings === next.innings && p.over === next.over);
  const reload = useCallback(async () => {
    if (!user) return;
    try { setMine(await api.myPredictions(match.id)); setLoaded(true); setLoadError(''); }
    catch (e) { setLoadError(errorText(e)); }
  }, [user, match.id]);
  useEffect(() => { void reload(); }, [reload, lastOver, state?.currentOver]);
  useEffect(() => { setChoice(null); setError(''); }, [next?.innings, next?.over]);

  const ballsLeft = !state || state.overComplete || state.inningsComplete ? 0 : 6 - (state.legalBalls % 6);
  const submit = async () => {
    if (!next || !choice) return;
    setBusy(true); setError('');
    try { const p = await api.predict(match.id, { ...next, bucket: choice }); setMine((m) => [p, ...m]); }
    catch (e) { setError(errorText(e)); if (e instanceof ApiError && e.status === 409) void reload(); }
    finally { setBusy(false); }
  };
  const me = board.find((r) => r.userId === user?.id);

  return (
    <div className="h-full overflow-y-auto">
      {next ? (
        <div className="p-5">
          <p className="text-sm text-soft">{next.innings === 2 && state?.innings !== 2 ? 'Second innings, over' : 'Over'}</p>
          <div className="flex items-end justify-between gap-3"><p className="display text-5xl">{next.over}</p><p role="status" className="flex items-center gap-1.5 text-sm font-medium text-soft"><Timer size={16} className="text-lime" aria-hidden />{match.status === 'UPCOMING' ? 'Open until the first ball' : ballsLeft ? `Locks in ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}` : 'Locks when the next ball is bowled'}</p></div>
          <fieldset disabled={!!existing || busy || !user} className="mt-5">
            <legend className="mb-2.5 text-sm font-medium text-soft">How many runs will it bring?</legend>
            <div className="grid grid-cols-3 gap-2">
              {BUCKETS.map((b) => {
                const on = (existing?.bucket ?? choice) === b;
                return <label key={b} className={`relative rounded-xl border p-3 text-center transition-colors has-focus-visible:outline-2 has-focus-visible:outline-lime ${on ? 'border-lime bg-lime/10' : 'border-line'} ${existing || !user ? 'opacity-70' : 'cursor-pointer hover:border-dim'}`}><input type="radio" name="bucket" value={b} checked={on} onChange={() => setChoice(b)} className="sr-only" aria-label={`${text(b)} runs`} /><span className="display block text-2xl">{b.replace('-', '–')}</span><span className="text-xs text-dim">runs</span></label>;
              })}
            </div>
          </fieldset>
          {existing ? <p className="mt-4 flex items-center gap-2 text-sm font-medium text-emerald"><Check size={17} aria-hidden />You predicted {text(existing.bucket)} runs. Good luck!</p> : user && <Button className="mt-4 w-full" busy={busy || (!loaded && !loadError)} disabled={!choice || !loaded} onClick={() => void submit()}>Lock in prediction</Button>}
          {user && !loaded && !loadError && <p role="status" className="mt-2 text-xs text-dim">Loading your predictions…</p>}
          {loadError && !loaded && <p role="alert" className="mt-3 text-sm text-[#ff8e92]">{loadError} <button type="button" className="font-semibold underline" onClick={() => void reload()}>Try again</button></p>}
          {error && <p role="alert" className="mt-3 text-sm text-[#ff8e92]">{error}</p>}
          <p className="mt-4 text-xs text-dim">Exact range 10 points, next range 3. Extras count.</p>
        </div>
      ) : <Empty icon={<Lock />} title="Predictions are closed">{match.status === 'COMPLETED' || match.status === 'ABANDONED' ? 'This match has finished.' : 'No overs are left to predict.'}</Empty>}
      {!user && next && <SignInPrompt action="make a prediction" />}
      {user && (me || mine.length > 0) && (
        <div className="border-t border-line p-5">
          {me && <dl className="num mb-4 flex gap-8"><div><dt className="label">Your points</dt><dd className="text-2xl font-bold text-lime">{me.points}</dd></div><div><dt className="label">Position</dt><dd className="text-2xl font-bold">{me.rank}<span className="text-sm font-normal text-dim"> of {board.length}</span></dd></div></dl>}
          <h3 className="label mb-2">Your predictions</h3>
          <ul className="num space-y-2 text-sm">{mine.slice(0, 12).map((p) => <li key={p.id} className="prose-row"><span>Innings {p.innings}, over {p.over}: <b>{p.bucket}</b></span><span className="text-soft">{p.points !== null ? <>{p.actualRuns} runs, <b className={p.points === 10 ? 'text-lime' : p.points ? 'text-emerald' : 'text-dim'}>+{p.points}</b></> : p.locked ? (match.status === 'COMPLETED' ? 'Over not bowled' : 'Locked') : 'Open'}</span></li>)}</ul>
        </div>
      )}
    </div>
  );
}
