import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Camera, Expand, Eye, LoaderCircle, Monitor, RotateCcw, Shrink, Square, Volume2, VolumeX } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { outcomeText, type BallEvent, type MatchDetail } from '@krikbuzz/shared';
import { setEnabled, setMuted, setVolume, useAudio } from '../../services/audio';
import { CAMERAS, CAMERA_LABELS, useBroadcast, type CameraMode } from '../../store/broadcast';
import { useLastBall, useLive, useMatch } from '../../store/match';
import { compact, surname } from '../../utils/format';
import { Button, IconButton, StatusBadge } from '../ui';
import { CeremonyOverlay } from './Ceremony';
import { FlatField } from './FlatField';

const Scene = lazy(() => import('../../three/BroadcastScene'));

const hasWebGL = (() => {
  let known: boolean | null = null;
  return () => {
    if (known === null) try { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); known = !!gl; gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch { known = false; }
    return known;
  };
})();

class SceneBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}

type View = '3d' | '2d';
const VIEW_KEY = 'krikbuzz.view';

export function Stage({ match }: { match: MatchDetail }) {
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(() => (hasWebGL() && localStorage.getItem(VIEW_KEY) !== '2d' ? '3d' : '2d'));
  const [notice, setNotice] = useState(hasWebGL() ? '' : 'This device cannot run the 3D view, so the 2D field is shown.');
  const [full, setFull] = useState(false);
  const connection = useMatch((s) => s.connection);
  const replaying = useBroadcast((s) => s.current?.replay ?? false);

  useEffect(() => {
    const f = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);
  const choose = (v: View) => { setView(v); localStorage.setItem(VIEW_KEY, v); };
  const lost = () => { setView('2d'); setNotice('The 3D view stopped working, so the 2D field is shown.'); };

  return (
    <section ref={box} aria-label="Match broadcast" className={`relative isolate overflow-hidden bg-[#070d1a] ${full ? 'h-screen' : 'aspect-[4/3] rounded-card border border-line sm:aspect-video'}`}>
      <div className="absolute inset-0">
        {view === '3d' ? (
          <SceneBoundary onError={lost}>
            <Suspense fallback={<div className="grid h-full place-items-center text-soft"><span className="flex items-center gap-2"><LoaderCircle className="animate-spin" size={20} aria-hidden />Opening the stadium</span></div>}>
              <Scene match={match} onLost={lost} />
            </Suspense>
          </SceneBoundary>
        ) : <FlatField match={match} />}
      </div>

      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={match.status} />
          <span className="glass rounded-full px-2.5 py-1 text-xs font-medium text-soft">Simulated match</span>
          {connection !== 'live' && (match.status === 'LIVE' || match.status === 'PAUSED' || match.status === 'UPCOMING') && <span role="status" className="rounded-full bg-warn px-2.5 py-1 text-xs font-semibold text-ink">{{ connecting: 'Connecting', reconnecting: 'Reconnecting', offline: 'Offline', live: '' }[connection]}</span>}
        </div>
        <div className="flex items-center gap-2">
          {replaying && <span className="display rounded-lg bg-lime px-3 py-1.5 text-sm text-ink">REPLAY</span>}
          {(match.status === 'LIVE' || match.status === 'PAUSED') && <ViewerBadge count={match.viewers} />}
        </div>
      </div>

      <CeremonyOverlay match={match} />
      <ResultFlash />
      <LowerThird />

      <div className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-ink/90 to-transparent p-2 pt-8 sm:px-3">
        <AudioControls />
        <span className="flex-1" />
        {view === '3d' && <CameraPicker />}
        <ReplayMenu disabled={view !== '3d'} />
        {hasWebGL() && <IconButton label={view === '3d' ? 'Switch to 2D view' : 'Switch to 3D view'} onClick={() => { setNotice(''); choose(view === '3d' ? '2d' : '3d'); }}><Monitor size={19} aria-hidden /></IconButton>}
        <IconButton label={full ? 'Exit full screen' : 'Full screen'} onClick={() => void (full ? document.exitFullscreen() : box.current?.requestFullscreen?.())?.catch(() => undefined)}>{full ? <Shrink size={19} aria-hidden /> : <Expand size={19} aria-hidden />}</IconButton>
      </div>
      {notice && <p role="status" className="glass absolute inset-x-4 top-14 mx-auto w-fit rounded-lg px-3 py-2 text-sm">{notice}</p>}
    </section>
  );
}


/** People watching right now, across every server. */
function ViewerBadge({ count }: { count: number }) {
  return (
    <span className="glass num flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold" aria-live="off" aria-label={`${count} ${count === 1 ? 'person' : 'people'} watching`} title={`${count.toLocaleString()} watching now`}>
      <Eye size={14} className="text-live" aria-hidden />{compact(count)}
    </span>
  );
}

function CameraPicker() {
  const { camera, setCamera } = useBroadcast();
  return (
    <label className="flex items-center gap-1.5 rounded-xl px-2 text-soft hover:bg-white/10">
      <Camera size={18} aria-hidden /><span className="sr-only">Camera</span>
      <select value={camera} onChange={(e) => setCamera(e.target.value as CameraMode)} className="h-10 max-w-32 bg-transparent text-sm font-medium text-fg sm:max-w-none">
        {CAMERAS.map((c) => <option key={c} value={c} className="bg-panel">{CAMERA_LABELS[c]}</option>)}
      </select>
    </label>
  );
}

function AudioControls() {
  const { enabled, muted, volume, status, error } = useAudio();
  if (!enabled) return <Button size="sm" variant="secondary" className="glass" onClick={() => setEnabled(true)}><VolumeX size={17} aria-hidden /><span className="max-sm:sr-only">Turn on commentary</span></Button>;
  return (
    <div className="flex items-center gap-1">
      <IconButton label={muted ? 'Unmute commentary' : 'Mute commentary'} onClick={() => setMuted(!muted)}>{muted ? <VolumeX size={19} aria-hidden /> : <Volume2 size={19} aria-hidden />}</IconButton>
      <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={(e) => setVolume(Number(e.target.value))} aria-label="Commentary volume" className="w-16 accent-lime sm:w-24" />
      <IconButton label="Turn off commentary" onClick={() => setEnabled(false)}><Square size={15} aria-hidden /></IconButton>
      <span role="status" className="text-xs text-soft">{status === 'loading' && 'Loading audio'}{status === 'speaking' && !muted && <span className="flex items-center gap-1.5 text-lime"><Bars />Speaking</span>}{status === 'error' && <span className="text-warn">{error}</span>}</span>
    </div>
  );
}
export const Bars = () => <span className="flex h-3 items-end gap-0.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="w-0.5 animate-pulse-dot bg-lime" style={{ height: `${60 + i * 20}%`, animationDelay: `${i * 0.18}s` }} />)}</span>;

const isKey = (b: BallEvent) => b.isWicket || b.batterRuns >= 4;
function ReplayMenu({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'ALL' | 'SIX' | 'FOUR' | 'WICKET' | 'RUN_OUT'>('ALL');
  const menu = useRef<HTMLDivElement>(null);
  const balls = useMatch((s) => s.balls);
  const revealed = useMatch((s) => s.revealed);
  const { replay, stopReplay, current } = useBroadcast();
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== 'Escape') return;
        setOpen(false);
        menu.current?.querySelector<HTMLButtonElement>('button')?.focus(); // back to the Replays button
      } else if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  const match = (b: BallEvent) => ({ ALL: true, SIX: b.batterRuns === 6, FOUR: b.batterRuns === 4, WICKET: b.isWicket, RUN_OUT: b.wicketType === 'RUN_OUT' })[filter];
  const list = open ? balls.filter((b) => b.seq <= revealed && isKey(b) && match(b)).reverse() : [];
  if (current?.replay) return <Button size="sm" onClick={stopReplay}>Back to live</Button>;
  return (
    <div ref={menu} className="relative">
      <IconButton label="Replays" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}><RotateCcw size={18} aria-hidden /></IconButton>
      {open && (
        <div className="glass absolute right-0 bottom-12 w-72 rounded-2xl p-3 shadow-2xl">
          <div className="mb-2 flex flex-wrap gap-1">{(['ALL', 'SIX', 'FOUR', 'WICKET', 'RUN_OUT'] as const).map((f) => <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${filter === f ? 'bg-lime text-ink' : 'text-soft hover:bg-white/10'}`}>{{ ALL: 'All', SIX: 'Sixes', FOUR: 'Fours', WICKET: 'Wickets', RUN_OUT: 'Run-outs' }[f]}</button>)}</div>
          <ul className="max-h-52 space-y-0.5 overflow-y-auto">
            {list.map((b) => <li key={b.seq}><button type="button" onClick={() => { replay(b); setOpen(false); }} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-white/10"><span className="num w-9 text-dim">{b.overDisplay}</span><span className="min-w-0 flex-1 truncate">{outcomeText(b)}</span><span className="text-xs text-soft">{surname((b.dismissed ?? b.striker).name)}</span></button></li>)}
            {!list.length && <li className="px-2 py-4 text-center text-sm text-soft">Nothing to replay yet.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** FOUR / SIX / WICKET graphic, shown when the result is revealed. */
function ResultFlash() {
  const ball = useLastBall();
  const active = useBroadcast((s) => s.current && !s.current.replay ? s.current.ball.seq : null);
  const text = ball && active === ball.seq ? (ball.isWicket ? 'WICKET' : ball.batterRuns === 6 ? 'SIX' : ball.batterRuns === 4 ? 'FOUR' : null) : null;
  return (
    <AnimatePresence>
      {text && (
        <motion.div key={ball!.seq} aria-hidden initial={{ opacity: 0, x: -60 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 40 }} transition={{ type: 'spring', stiffness: 260, damping: 24 }} className="pointer-events-none absolute top-1/4 left-4 sm:left-8">
          <span className={`display inline-block px-5 py-2 text-5xl sm:text-7xl ${text === 'WICKET' ? 'bg-live text-white' : text === 'SIX' ? 'bg-lime text-ink' : 'bg-emerald text-ink'}`} style={{ clipPath: 'polygon(0 0,100% 0,94% 100%,0 100%)', paddingRight: '2.6rem' }}>{text}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Commentary caption over the picture. */
function LowerThird() {
  const replaySeq = useBroadcast((s) => (s.current?.replay ? s.current.ball.seq : null));
  const line = useMatch((s) => { if (replaySeq) return s.lines[replaySeq] ?? null; for (let q = s.revealed; q > s.revealed - 2 && q > 0; q--) if (s.lines[q]) return s.lines[q]; return null; });
  const live = useLive();
  if (!line || !live) return null;
  return <p aria-hidden className="pointer-events-none absolute inset-x-4 bottom-14 mx-auto w-fit max-w-2xl rounded-lg bg-ink/75 px-4 py-2 text-center text-sm text-balance max-sm:hidden">{line.text.split('\n')[0]}</p>;
}
