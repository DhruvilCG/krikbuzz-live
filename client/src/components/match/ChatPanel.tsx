import { useEffect, useRef, useState } from 'react';
import { ArrowDown, MessagesSquare, Radio, Send } from 'lucide-react';
import { api, ApiError, errorText } from '../../services/api';
import { useAuth } from '../../store/auth';
import { useAnsweredIds, useMatch } from '../../store/match';
import { time } from '../../utils/format';
import { Button, Empty, Skeleton } from '../ui';
import { SignInPrompt } from './SignInPrompt';

const LIMIT = 5;
const WINDOW = 10_000;

export function ChatPanel({ matchId }: { matchId: string }) {
  const messages = useMatch((s) => s.chat);
  const connection = useMatch((s) => s.connection);
  const user = useAuth((s) => s.user);
  const answeredIds = useAnsweredIds();
  const answered = new Set(answeredIds.split(','));
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [wait, setWait] = useState(0);
  const [behind, setBehind] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef<number[]>([]);

  const toEnd = () => { box.current?.scrollTo({ top: box.current.scrollHeight }); setBehind(false); };
  // Follow new messages only when the reader is already at the end.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    if (near || messages.at(-1)?.userId === user?.id) toEnd(); else setBehind(true);
  }, [messages, user?.id]);
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait((w) => Math.max(0, w - 1)), 1000); return () => clearTimeout(t); }, [wait]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || sending || wait) return;
    setSending(true); setError('');
    try {
      const { message } = await api.sendChat(matchId, value);
      useMatch.getState().apply({ type: 'chat', matchId, message });
      setText('');
      sent.current = [...sent.current.filter((t) => t > Date.now() - WINDOW), Date.now()];
      if (sent.current.length >= LIMIT) setWait(Math.ceil((sent.current[0] + WINDOW - Date.now()) / 1000));
    } catch (err) {
      setError(errorText(err));
      if (err instanceof ApiError && err.status === 429) setWait(Math.ceil((err.details?.retryAfterMs ?? 5000) / 1000));
    } finally { setSending(false); input.current?.focus(); }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1">
        <div ref={box} role="log" aria-label="Fan chat" tabIndex={0} className="h-full space-y-3.5 overflow-y-auto p-4" onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) setBehind(false); }}>
          {!messages.length && (connection === 'connecting' ? <><Skeleton className="h-10 w-3/4" /><Skeleton className="h-10 w-1/2" /><Skeleton className="h-10 w-2/3" /></> : <Empty icon={<MessagesSquare />} title="No messages yet">Be the first to react to the match.</Empty>)}
          {messages.map((m) => <div key={m.id} className="text-sm"><p className="flex items-baseline gap-2"><span className={`font-semibold ${m.userId === user?.id ? 'text-lime' : 'text-fg'}`}>{m.name}</span><time dateTime={m.createdAt} className="num text-xs text-dim">{time(m.createdAt)}</time></p><p className="mt-0.5 break-words text-soft">{m.text}</p>{answered.has(m.id) && <p className="mt-1 flex items-center gap-1 text-xs font-semibold text-emerald"><Radio size={12} aria-hidden />Answered on air</p>}</div>)}
        </div>
        {behind && <button type="button" onClick={toEnd} className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-lime px-3 py-1.5 text-xs font-semibold text-ink"><ArrowDown size={14} aria-hidden />New messages</button>}
      </div>
      {user ? (
        <form onSubmit={submit} className="border-t border-line p-3">
          <div className="flex gap-2"><input ref={input} value={text} onChange={(e) => { setText(e.target.value); setError(''); }} maxLength={280} aria-label="Message" placeholder="Say something, or ask the commentators?" autoComplete="off" className="field" /><Button type="submit" busy={sending} disabled={!text.trim() || wait > 0} aria-label="Send message" className="!px-4">{!sending && <Send size={17} aria-hidden />}</Button></div>
          <p role="status" className={`mt-1.5 min-h-5 text-xs ${error ? 'text-[#ff8e92]' : 'text-dim'}`}>{error || (wait > 0 ? 'You have reached 5 messages in 10 seconds.' : 'End with ? and the commentators may answer it at the end of the over.')}{wait > 0 && ` You can post again in ${wait} s.`}</p>
        </form>
      ) : <SignInPrompt action="join the chat" />}
    </div>
  );
}
