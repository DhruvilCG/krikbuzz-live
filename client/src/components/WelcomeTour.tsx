import { useEffect, useRef, useState } from 'react';
import { MessagesSquare, Radio, Settings2, Sparkles, Target, Trophy } from 'lucide-react';
import { useAuth } from '../store/auth';
import { Button, LinkButton } from './ui';

interface Step { icon: React.ReactNode; title: string; text: string }

/** Short, plain steps. Every match on Krikbuzz Live is simulated, so the first step says so. */
const STEPS: Step[] = [
  { icon: <Radio size={26} aria-hidden />, title: 'Welcome to Krikbuzz Live', text: 'Watch cricket matches ball by ball, as they happen. The matches are made up by the computer, so there is always something to watch.' },
  { icon: <Radio size={26} aria-hidden />, title: 'Watch a match', text: 'Open Matches and pick one marked Live. The score, every ball and the commentary update by themselves. No need to refresh.' },
  { icon: <Target size={26} aria-hidden />, title: 'Guess the next over', text: 'In the Predict tab, guess how many runs the next over will bring. A right guess gives you 10 points, a close one 3.' },
  { icon: <Trophy size={26} aria-hidden />, title: 'Climb the ranks', text: 'The Ranks tab shows how your points compare with other fans in the same match.' },
  { icon: <MessagesSquare size={26} aria-hidden />, title: 'Chat and ask', text: 'Talk with other fans in Chat. In Ask, type a question like "Who is bowling?" and get an answer from the match itself.' },
];
const ADMIN_STEP: Step = { icon: <Settings2 size={26} aria-hidden />, title: 'You are an admin', text: 'The Control room lets you create matches and start, pause or stop them. Find it in the top menu.' };

const key = (userId: string) => `krikbuzz.tour.${userId}`;
const seen = (userId: string) => { try { return localStorage.getItem(key(userId)) === 'done'; } catch { return true; } };

/** A few steps shown the first time someone signs in on this device. Skip, or Escape, ends it for good. */
export function WelcomeTour() {
  const user = useAuth((s) => s.user);
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { setI(0); setOpen(!!user && !seen(user.id)); }, [user]);
  const steps = user?.role === 'ADMIN' ? [...STEPS, ADMIN_STEP] : STEPS;
  const finish = () => { if (user) try { localStorage.setItem(key(user.id), 'done'); } catch { /* private mode: shown again next time */ } setOpen(false); };
  useEffect(() => {
    if (!open) return;
    dialog.current?.querySelector<HTMLElement>('button, a')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') finish(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  });
  if (!open || !user) return null;
  const step = steps[i];
  const last = i === steps.length - 1;
  return (
    <div className="fixed inset-0 z-[60] grid place-items-center bg-ink/70 p-4 backdrop-blur-sm">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text" className="card w-full max-w-md p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <span className="grid size-12 place-items-center rounded-2xl bg-lime/15 text-lime">{step.icon}</span>
          <p className="num text-sm text-dim" aria-live="polite">Step {i + 1} of {steps.length}</p>
        </div>
        <h2 id="tour-title" className="display mt-4 text-2xl">{step.title}</h2>
        <p id="tour-text" className="mt-2 text-soft leading-relaxed">{step.text}</p>
        <div className="mt-5 flex gap-1.5" aria-hidden>{steps.map((_, n) => <span key={n} className={`h-1.5 flex-1 rounded-full ${n <= i ? 'bg-lime' : 'bg-raised'}`} />)}</div>
        <div className="mt-6 flex items-center justify-between gap-3">
          <Button variant="ghost" size="sm" onClick={finish}>Skip</Button>
          <div className="flex gap-2">
            {i > 0 && <Button variant="secondary" size="sm" onClick={() => setI(i - 1)}>Back</Button>}
            {last
              ? <span onClickCapture={finish}><LinkButton to="/matches?show=live" size="sm"><Sparkles size={15} aria-hidden />Start watching</LinkButton></span>
              : <Button size="sm" onClick={() => setI(i + 1)}>Next</Button>}
          </div>
        </div>
      </div>
    </div>
  );
}
