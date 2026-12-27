import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell } from 'lucide-react';
import type { AppNotification } from '@krikbuzz/shared';
import { useInterval } from '../hooks/useAsync';
import { api } from '../services/api';
import { pushEnabled } from '../services/push';
import { ago } from '../utils/format';
import { IconButton } from './ui';

export function Notifications() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [push, setPush] = useState(false);

  const box = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => { try { const r = await api.notifications(); setItems(r.notifications); setUnread(r.unread); } catch { /* Next poll retries. */ } }, []);
  useEffect(() => { void load(); void pushEnabled().then(setPush); }, [load]);
  useInterval(() => void load(), 20_000);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return;
        setOpen(false);
        box.current?.querySelector<HTMLButtonElement>('button')?.focus(); // back to the bell, not lost with the closed panel
      } else if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const toggle = () => { const next = !open; setOpen(next); if (next) { void load().then(() => api.readNotifications()).then(() => setUnread(0)).catch(() => undefined); } };
  return (
    <div ref={box} className="relative">
      <IconButton label={unread ? `Notifications, ${unread} unread` : 'Notifications'} aria-expanded={open} onClick={toggle}><span className="relative"><Bell size={20} aria-hidden />{unread > 0 && <span className="num absolute -top-1.5 -right-2 min-w-4 rounded-full bg-live px-1 text-center text-[0.65rem] leading-4 font-bold text-white">{unread > 99 ? '99+' : unread}</span>}</span></IconButton>
      {open && (
        <div className="card fixed inset-x-3 top-16 z-50 overflow-hidden shadow-2xl sm:absolute sm:inset-x-auto sm:top-12 sm:right-0 sm:w-92">
          <div className="border-b border-line p-4">
            <div className="flex items-center justify-between gap-3"><h2 className="font-bold">Notifications</h2><Link to="/profile" onClick={() => setOpen(false)} className="text-sm font-medium text-emerald hover:underline">Settings</Link></div>
            <p className="mt-1.5 text-xs text-dim">{push ? 'Browser alerts are on for the matches and teams you follow.' : 'Alerts for the matches and teams you follow.'}</p>
          </div>
          <ul className="max-h-96 divide-y divide-line/70 overflow-y-auto">
            {items.map((n) => <li key={n.id}><Link to={n.matchId ? `/matches/${n.matchId}` : '/matches'} onClick={() => setOpen(false)} className="block px-4 py-3 hover:bg-raised"><p className="text-sm font-semibold">{n.title}</p><p className="num mt-0.5 flex justify-between gap-3 text-xs text-dim"><span>{n.body}</span><span className="shrink-0">{ago(n.createdAt)}</span></p></Link></li>)}
            {!items.length && <li className="p-6 text-center text-sm text-soft">Nothing yet. Follow a match with its bell, or star a favourite team, and its alerts will appear here.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
