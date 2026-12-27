import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bell, BellRing, Star } from 'lucide-react';
import { errorText } from '../services/api';
import { enablePush, pushSupported } from '../services/push';
import { useAuth } from '../store/auth';
import { useFollows } from '../store/follows';
import { Button } from './ui';

/** Offered once, right after the fan has shown interest. Never on page load. */
function PushOffer({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div role="status" className="card absolute top-12 right-0 z-30 w-72 p-4 text-sm shadow-2xl">
      <p className="font-semibold">Get these alerts when Krikbuzz is closed?</p>
      <p className="mt-1 text-soft">Your browser will ask for permission.</p>
      {error && <p className="mt-2 text-[#ff8e92]">{error}</p>}
      <div className="mt-3 flex gap-2"><Button size="sm" busy={busy} onClick={async () => { setBusy(true); try { await enablePush(); onDone(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }}>Turn on</Button><Button size="sm" variant="ghost" onClick={onDone}>Not now</Button></div>
    </div>
  );
}

export function FollowMatchButton({ matchId }: { matchId: string }) {
  const user = useAuth((s) => s.user);
  const on = useFollows((s) => s.matches.includes(matchId));
  const [offer, setOffer] = useState(false);
  const [error, setError] = useState('');
  const { pathname } = useLocation();
  if (!user) return <Link to={`/login?next=${encodeURIComponent(pathname)}`} className="inline-flex h-9 items-center gap-2 rounded-xl border border-line px-3 text-sm font-medium text-soft hover:text-fg"><Bell size={16} aria-hidden />Follow</Link>;
  const click = async () => {
    setError('');
    try {
      const now = await useFollows.getState().toggle('MATCH', matchId);
      if (now && pushSupported && Notification.permission === 'default') setOffer(true);
    } catch (e) { setError(errorText(e)); }
  };
  return (
    <span className="relative">
      <button type="button" aria-pressed={on} onClick={() => void click()} title={on ? 'You get toss, wickets, milestones and the result' : 'Get alerts for the toss, wickets, milestones and the result'}
        className={`inline-flex h-9 items-center gap-2 rounded-xl border px-3 text-sm font-semibold transition-colors ${on ? 'border-lime bg-lime/10 text-lime' : 'border-line text-soft hover:text-fg'}`}>
        {on ? <BellRing size={16} aria-hidden /> : <Bell size={16} aria-hidden />}{on ? 'Following' : 'Follow'}
      </button>
      {error && <span role="alert" className="absolute top-11 right-0 w-56 text-xs text-[#ff8e92]">{error}</span>}
      {offer && <PushOffer onDone={() => setOffer(false)} />}
    </span>
  );
}

export function FavouriteTeamButton({ teamId, name }: { teamId: string; name: string }) {
  const user = useAuth((s) => s.user);
  const on = useFollows((s) => s.teams.includes(teamId));
  if (!user) return null;
  return (
    <button type="button" aria-pressed={on} aria-label={on ? `Remove ${name} from favourites` : `Make ${name} a favourite team`} title={on ? 'Favourite: you get its toss, start, innings break, close finishes and results' : 'Favourite team: get its big moments'}
      onClick={() => void useFollows.getState().toggle('TEAM', teamId).catch(() => undefined)} className={`ml-auto grid size-10 place-items-center rounded-xl transition-colors ${on ? 'text-lime' : 'text-dim hover:bg-raised hover:text-fg'}`}>
      <Star size={20} fill={on ? 'currentColor' : 'none'} aria-hidden />
    </button>
  );
}
