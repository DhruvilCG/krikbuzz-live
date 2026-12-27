import { Sparkles } from 'lucide-react';
import { useAsync, useInterval } from '../hooks/useAsync';
import { api } from '../services/api';
import { time } from '../utils/format';
import { Skeleton } from './ui';

const LOOK = {
  ready: ['Ready', 'bg-emerald/15 text-emerald'], busy: ['Busy, back at', 'bg-warn/15 text-warn'],
  limit: ['Daily limit, retry at', 'bg-live/15 text-[#ff9a9d]'], failing: ['Not working, retry at', 'bg-live/15 text-[#ff9a9d]'],
} as const;

/** AI services in order of use, and how much of each has been used today. */
export function AiMeter() {
  const { data, error, reload } = useAsync(api.aiUsage, []);
  useInterval(() => void reload(), 15_000);
  return (
    <section className="card p-5" aria-labelledby="ai-meter">
      <h2 id="ai-meter" className="flex items-center gap-2 text-lg font-bold"><Sparkles size={18} className="text-emerald" aria-hidden />AI allowance</h2>
      {error && !data ? <p className="mt-3 text-sm text-soft">{error}</p> : !data ? <Skeleton className="mt-4 h-20" /> : !data.providers.length ? (
        <p className="mt-3 text-sm text-soft">No AI service is set up, so commentary uses the built-in lines. Add a key to <code>.env</code> to switch AI on.</p>
      ) : (
        <ol className="mt-4 space-y-3">
          {data.providers.map((p, i) => {
            const [label, tone] = LOOK[p.status];
            return (
              <li key={p.name} className="flex items-center gap-3 text-sm">
                <span className="num grid size-6 shrink-0 place-items-center rounded-full bg-raised text-xs text-dim" title={i ? 'Used when the ones above are resting' : 'Used first'}>{i + 1}</span>
                <span className="min-w-0 flex-1"><span className="block font-semibold capitalize">{p.name}</span><span className="block truncate text-xs text-dim">{p.model}</span></span>
                <span className="num text-right text-xs text-soft">{p.usedToday} today{p.failedToday ? `, ${p.failedToday} failed` : ''}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${tone}`}>{label}{p.availableAt ? ` ${time(p.availableAt)}` : ''}</span>
              </li>
            );
          })}
        </ol>
      )}
      {data && <p className="mt-4 text-xs text-dim">One request writes a whole over, and none are made for matches nobody is watching. {data.moderationUsesAi ? 'Chat moderation also uses this allowance.' : 'Chat is checked by the built-in filter only.'}</p>}
    </section>
  );
}
