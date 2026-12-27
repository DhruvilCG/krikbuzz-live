import { useMemo, useState } from 'react';
import { MessageSquareText, MessagesSquare, Sparkles } from 'lucide-react';
import { ballChip, outcomeText } from '@krikbuzz/shared';
import { useAudio } from '../../services/audio';
import { useMatch, usePhase, type Line } from '../../store/match';
import { BallChip, Button, Empty } from '../ui';
import { Bars } from './Stage';

/** The joker's line, if there is one: fan questions and answers follow it but are not jokes. */
const jokeOf = (l: Line) => {
  const lines = l.text.split('\n');
  const fanLines = (l.extra?.fans?.length ?? 0) * 2;
  return lines.length - fanLines === 2 ? lines[1] : null;
};

export function Commentary() {
  const balls = useMatch((s) => s.balls);
  const revealed = useMatch((s) => s.revealed);
  const lines = useMatch((s) => s.lines);
  const phase = usePhase();
  const speaking = useAudio((s) => (s.status === 'speaking' ? s.speakingSeq : null));
  const [show, setShow] = useState(30);
  const [only, setOnly] = useState(false);
  const list = useMemo(() => balls.filter((b) => b.seq <= revealed && (!only || b.isWicket || b.batterRuns >= 4)).reverse(), [balls, revealed, only]);
  const intro = phase && phase.phase !== 'PLAY' && phase.data.lines?.length ? <div className="mx-5 mt-4 rounded-xl bg-raised p-4"><p className="label mb-1">{{ RESULT: 'Full time', INNINGS_BREAK: 'Innings break' }[phase.phase as string] ?? 'Pre-match'}</p><p className="font-medium">{phase.data.lines[0]}</p>{phase.data.lines[1] && <p className="mt-0.5 text-soft italic">{phase.data.lines[1]}</p>}</div> : null;
  if (!balls.length) return intro ?? <Empty icon={<MessageSquareText />} title="No commentary yet">Every ball will be described here as soon as it is bowled.</Empty>;
  return (
    <div>
      {intro}
      <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-1"><p className="text-sm text-dim">Latest first</p><label className="flex items-center gap-2 text-sm text-soft"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} className="size-4 accent-lime" />Key moments only</label></div>
      <ol className="divide-y divide-line/70" aria-label="Ball by ball commentary">
        {list.slice(0, show).map((b) => {
          const l = lines[b.seq];
          return (
            <li key={b.seq}>
              {b.state.overComplete && !only && <div className="num flex flex-wrap items-center justify-between gap-2 bg-raised/60 px-5 py-2.5 text-sm"><span className="font-semibold">End of over {b.over}</span><span className="text-soft">{b.state.runs}/{b.state.wickets}, run rate {b.state.runRate.toFixed(2)}</span></div>}
              <div className="flex gap-4 px-5 py-3.5">
                <span className="num w-9 pt-1.5 text-sm font-semibold text-dim">{b.overDisplay}</span>
                <BallChip ball={ballChip(b)} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-dim">{b.bowler.name} to {b.striker.name}, <span className="font-semibold text-soft">{outcomeText(b)}</span></p>
                  {l ? <p className={`mt-0.5 leading-relaxed ${b.isWicket || b.batterRuns >= 4 ? 'font-semibold' : ''}`}>{l.text.split('\n')[0]}{l.source === 'ai' && <Sparkles size={13} className="ml-1.5 inline text-emerald" aria-label="Written by AI" />}{speaking === b.seq && <span className="ml-2 inline-block"><Bars /></span>}{jokeOf(l) && <span className="mt-0.5 block font-normal text-soft italic">{jokeOf(l)}</span>}</p> : <div className="skeleton mt-1.5 h-4 w-3/4" aria-label="Commentary is being written" />}
                  {l?.extra?.fans?.map((f) => <div key={f.messageId} className="mt-2.5 rounded-xl border border-line bg-raised/60 p-3 text-sm"><p className="flex items-center gap-1.5 text-soft"><MessagesSquare size={14} className="text-emerald" aria-hidden /><b className="text-fg">{f.name.split(' ')[0]}</b> asked in chat: {f.question}</p><p className="mt-1 leading-relaxed">{f.answer}</p></div>)}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {list.length > show && <div className="p-4 text-center"><Button variant="secondary" size="sm" onClick={() => setShow(show + 60)}>Show earlier balls</Button></div>}
      {!list.length && <Empty title="No key moments yet" />}
    </div>
  );
}
