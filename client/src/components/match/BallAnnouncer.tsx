import { useEffect, useRef, useState } from 'react';
import { outcomeText } from '@krikbuzz/shared';
import { useMatch } from '../../store/match';

/**
 * Tells screen-reader users about each ball as it is shown live: over, bowler and batter,
 * what happened, and the score. History loaded on arrival or after a reconnect is not read out,
 * only balls revealed after the page has caught up.
 */
export function BallAnnouncer() {
  const revealed = useMatch((s) => s.revealed);
  const live = useMatch((s) => s.connection === 'live');
  const ball = useMatch((s) => s.balls.find((b) => b.seq === s.revealed));
  const caughtUp = useRef<number | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    // Until the stream is live, and after any jump of more than one ball (history, a catch-up), only move the starting point.
    if (!live || caughtUp.current === null || revealed !== caughtUp.current + 1 || !ball) { caughtUp.current = live ? revealed : null; return; }
    caughtUp.current = revealed;
    const s = ball.state;
    setText(`${ball.overDisplay}: ${ball.bowler.name} to ${ball.striker.name}, ${outcomeText(ball)}. ${s.runs} for ${s.wickets}${s.result ? `. ${s.result}` : ''}.`);
  }, [revealed, ball, live]);
  return <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{text}</p>;
}
