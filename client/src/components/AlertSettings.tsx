import { useEffect, useRef, useState } from 'react';
import type { NotificationKind, NotifyPrefs } from '@krikbuzz/shared';
import { api, errorText } from '../services/api';
import { disablePush, enablePush, pushEnabled, pushSupported } from '../services/push';
import { Button, Skeleton } from './ui';

const KINDS: [NotificationKind, string, string][] = [
  ['TOSS', 'Toss', 'Who won and what they chose'], ['START', 'First ball', 'When play begins'], ['WICKET', 'Wickets', 'Followed matches only, at most one a minute'],
  ['MILESTONE', 'Milestones', 'Fifties, hundreds and three-wicket spells'], ['INNINGS', 'Innings break', 'The total and the target'],
  ['CLOSE', 'Close finish', 'Once, when the last two overs get tight'], ['RESULT', 'Result', 'Who won'],
];

export function AlertSettings() {
  const [prefs, setPrefs] = useState<NotifyPrefs | null>(null);
  const [push, setPush] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.notifications().then((r) => setPrefs(r.prefs)).catch((e) => setNote(errorText(e))); void pushEnabled().then(setPush); }, []);
  // Only the newest change may write its answer: an older one arriving late would undo it.
  const latest = useRef(0);
  const toggle = async (k: NotificationKind, v: boolean) => {
    const mine = ++latest.current;
    setPrefs((p) => p && { ...p, [k]: v });
    try { const saved = await api.savePrefs({ [k]: v }); if (mine === latest.current) { setPrefs(saved); setNote(''); } }
    catch (e) { if (mine === latest.current) { setPrefs((p) => p && { ...p, [k]: !v }); setNote(errorText(e)); } }
  };
  return (
    <section className="card p-6" aria-labelledby="alerts-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 id="alerts-title" className="text-lg font-bold">Alerts</h2><p className="mt-1 max-w-md text-sm text-soft">Follow a match with its bell for everything below. A favourite team, starred on the Teams page, brings only its big moments. You are never alerted about a match you are watching.</p></div>
        {pushSupported && <Button size="sm" variant="secondary" busy={busy} onClick={async () => { setBusy(true); try { if (push) await disablePush(); else await enablePush(); setPush(!push); setNote(''); } catch (e) { setNote(errorText(e)); } finally { setBusy(false); } }}>{push ? 'Stop browser alerts' : 'Allow browser alerts'}</Button>}
      </div>
      {!prefs ? <Skeleton className="mt-5 h-40" /> : (
        <fieldset className="mt-5 grid gap-3 sm:grid-cols-2"><legend className="sr-only">Alert kinds</legend>
          {KINDS.map(([k, label, hint]) => <label key={k} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-checked:border-emerald/60"><input type="checkbox" className="mt-1 size-4 accent-lime" checked={prefs[k]} onChange={(e) => void toggle(k, e.target.checked)} /><span><span className="block text-sm font-semibold">{label}</span><span className="block text-xs text-dim">{hint}</span></span></label>)}
        </fieldset>
      )}
      {note && <p role="status" className="mt-3 text-sm text-[#ff8e92]">{note}</p>}
    </section>
  );
}
