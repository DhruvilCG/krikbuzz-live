import { useEffect, useRef, useState } from 'react';
import { Mic, Send, Sparkles, Volume2 } from 'lucide-react';
import { api, errorText } from '../../services/api';
import { sayLine, stopAudio } from '../../services/audio';
import { useAuth } from '../../store/auth';
import { Button, IconButton } from '../ui';
import { SignInPrompt } from './SignInPrompt';

export interface Entry { id: number; question: string; answer?: string; error?: string }
const IDEAS = ['Who scored the most runs?', 'What is the current run rate?', 'What happened in the previous over?', 'What is the current partnership?', 'Who is bowling?', 'How many runs are needed?'];

interface Recognition { lang: string; interimResults: boolean; start(): void; abort(): void; onresult: (e: { results: { 0: { transcript: string } }[] }) => void; onerror: (e: { error: string }) => void; onend: () => void }
const Speech = (window as unknown as Record<string, new () => Recognition>).SpeechRecognition ?? (window as unknown as Record<string, new () => Recognition>).webkitSpeechRecognition;

export function AskPanel({ matchId }: { matchId: string }) {
  const user = useAuth((s) => s.user);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const recognition = useRef<Recognition | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [entries]);
  useEffect(() => () => recognition.current?.abort(), []);

  const ask = async (question: string, spoken = false) => {
    const q = question.trim();
    if (q.length < 2 || busy) return;
    const id = Date.now();
    setText(''); setBusy(true);
    setEntries((e) => [...e, { id, question: q }]);
    const done = (patch: Partial<Entry>) => setEntries((e) => e.map((x) => (x.id === id ? { ...x, ...patch } : x)));
    try {
      const { answer } = await api.ask(matchId, q);
      done({ answer });
      if (spoken) { stopAudio(); void sayLine(answer).catch(() => undefined); }
    } catch (e) { done({ error: errorText(e) }); } finally { setBusy(false); }
  };
  const listen = () => {
    if (listening) { recognition.current?.abort(); return; }
    const r = (recognition.current = new Speech());
    r.lang = 'en-IN'; r.interimResults = false;
    r.onresult = (e) => void ask(e.results[0][0].transcript, true);
    r.onerror = (e) => { if (e.error !== 'aborted') setVoiceError(e.error === 'not-allowed' ? 'Microphone access is blocked. Allow it in your browser settings.' : 'I could not hear that. Try again.'); };
    r.onend = () => setListening(false);
    setVoiceError(''); setListening(true); stopAudio(); r.start();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5" aria-live="polite">
        {!entries.length && <div><p className="flex items-center gap-2 font-semibold"><Sparkles size={17} className="text-emerald" aria-hidden />Ask about this match</p><p className="mt-1 mb-4 text-sm text-soft">Answers come from the recorded deliveries. If something is not in the data, you will be told.</p><div className="flex flex-wrap gap-2">{IDEAS.map((q) => <button key={q} type="button" disabled={!user} onClick={() => void ask(q)} className="rounded-full border border-line px-3 py-1.5 text-left text-sm text-soft enabled:hover:border-emerald enabled:hover:text-fg disabled:opacity-60">{q}</button>)}</div></div>}
        {entries.map((e) => (
          <AskEntry key={e.id} entry={e} busy={busy} onRetry={() => { setEntries((list) => list.filter((x) => x.id !== e.id)); void ask(e.question); }} />
        ))}
        <div ref={end} />
      </div>
      {user ? (
        <form onSubmit={(e) => { e.preventDefault(); void ask(text); }} className="border-t border-line p-3">
          <div className="flex gap-2">{Speech && <IconButton label={listening ? 'Stop listening' : 'Ask with your voice'} active={listening} aria-pressed={listening} onClick={listen}><Mic size={18} aria-hidden /></IconButton>}<input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} aria-label="Question" placeholder={listening ? 'Listening' : 'Ask a question'} autoComplete="off" className="field" /><Button type="submit" aria-label="Ask" busy={busy} disabled={text.trim().length < 2} className="!px-4">{!busy && <Send size={17} aria-hidden />}</Button></div>
          {voiceError && <p role="alert" className="mt-1.5 text-xs text-[#ff8e92]">{voiceError}</p>}
        </form>
      ) : <SignInPrompt action="ask a question" />}
    </div>
  );
}

/** One question and its answer, the failure with a way to ask again, or a placeholder while it is answered. */
export function AskEntry({ entry: e, busy, onRetry }: { entry: Entry; busy: boolean; onRetry: () => void }) {
  return (
    <div className="space-y-2 text-sm">
      <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-raised px-3.5 py-2">{e.question}</p>
      {e.answer ? <div className="flex items-start gap-1"><p className="leading-relaxed">{e.answer}</p><IconButton label="Read answer aloud" className="!size-8" onClick={() => { stopAudio(); void sayLine(e.answer!).catch(() => undefined); }}><Volume2 size={15} aria-hidden /></IconButton></div>
        : e.error ? <div role="alert" className="flex flex-wrap items-center gap-2"><p className="text-[#ff8e92]">{e.error}</p><Button variant="secondary" size="sm" disabled={busy} onClick={onRetry}>Try again</Button></div>
          : <div className="skeleton h-4 w-2/3" role="status" aria-label="Looking through the match data" />}
    </div>
  );
}
