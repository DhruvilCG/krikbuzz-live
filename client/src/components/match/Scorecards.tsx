import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import type { InningsCard } from '@krikbuzz/shared';
import { useMatch } from '../../store/match';
import { Empty, Skeleton } from '../ui';

const th = 'px-2 py-2 text-right text-xs font-semibold text-dim first:pl-5 first:text-left last:pr-5';
const td = 'num px-2 py-2.5 text-right text-sm first:pl-5 first:text-left last:pr-5';

export function InningsPicker({ cards, value, onChange }: { cards: InningsCard[]; value: number; onChange: (n: number) => void }) {
  if (cards.length < 2) return <h3 className="px-5 pt-5 text-lg font-bold">{cards[0].teamName} <span className="num font-normal text-soft">{cards[0].runs}/{cards[0].wickets} ({cards[0].overs})</span></h3>;
  return <div className="flex flex-wrap gap-2 px-5 pt-5">{cards.map((c, i) => <button key={c.innings} type="button" aria-pressed={i === value} onClick={() => onChange(i)} className={`num rounded-xl border px-4 py-2 text-left text-sm ${i === value ? 'border-lime bg-raised' : 'border-line text-soft hover:border-dim'}`}><span className="font-semibold">{c.teamName}</span> {c.runs}/{c.wickets} <span className="text-dim">({c.overs})</span></button>)}</div>;
}

export function Scorecards() {
  const card = useMatch((s) => s.scorecard);
  const started = useMatch((s) => s.balls.length > 0);
  const [picked, setPicked] = useState<number | null>(null);
  if (!started) return <Empty icon={<ClipboardList />} title="The scorecard opens with the first ball" />;
  if (!card?.innings.length) return <div className="space-y-3 p-5"><Skeleton className="h-10" /><Skeleton className="h-52" /></div>;
  const index = Math.min(picked ?? card.innings.length - 1, card.innings.length - 1);
  const c = card.innings[index];
  return (
    <div className="pb-5">
      <InningsPicker cards={card.innings} value={index} onChange={setPicked} />
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[34rem]">
          <caption className="sr-only">{c.teamName} batting</caption>
          <thead className="border-y border-line bg-raised/40"><tr><th scope="col" className={th}>Batter</th>{['Runs', 'Balls', '4s', '6s', 'Strike rate'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line/60">
            {c.batting.map((b) => <tr key={b.id}><th scope="row" className={`${td} font-semibold`}>{b.name}<span className={`block text-xs font-normal ${b.batting ? 'text-emerald' : 'text-dim'}`}>{b.dismissal}</span></th><td className={`${td} font-bold`}>{b.runs}</td><td className={td}>{b.balls}</td><td className={td}>{b.fours}</td><td className={td}>{b.sixes}</td><td className={td}>{b.strikeRate.toFixed(1)}</td></tr>)}
          </tbody>
        </table>
      </div>
      <dl className="num space-y-2 border-t border-line px-5 py-4 text-sm">
        <div className="prose-row"><dt className="text-soft">Extras</dt><dd><b>{c.extras.total}</b> <span className="text-dim">(wd {c.extras.wides}, nb {c.extras.noBalls}, b {c.extras.byes}, lb {c.extras.legByes})</span></dd></div>
        <div className="prose-row"><dt className="text-soft">Total</dt><dd><b>{c.runs}/{c.wickets}</b> <span className="text-dim">({c.overs} overs, {c.runRate.toFixed(2)} an over)</span></dd></div>
        {!!c.yetToBat.length && <div><dt className="inline text-soft">{c.complete ? 'Did not bat: ' : 'Yet to bat: '}</dt><dd className="inline">{c.yetToBat.join(', ')}</dd></div>}
      </dl>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[34rem]">
          <caption className="sr-only">Bowling to {c.teamName}</caption>
          <thead className="border-y border-line bg-raised/40"><tr><th scope="col" className={th}>Bowler</th>{['Overs', 'Maidens', 'Runs', 'Wickets', 'Economy', 'Wides', 'No-balls'].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-line/60">{c.bowling.map((b) => <tr key={b.id}><th scope="row" className={`${td} font-semibold`}>{b.name}</th><td className={td}>{b.overs}</td><td className={td}>{b.maidens}</td><td className={td}>{b.runs}</td><td className={`${td} font-bold`}>{b.wickets}</td><td className={td}>{b.economy.toFixed(2)}</td><td className={td}>{b.wides}</td><td className={td}>{b.noBalls}</td></tr>)}</tbody>
        </table>
      </div>
      {!!c.fallOfWickets.length && <div className="border-t border-line px-5 pt-4"><h3 className="label mb-2">Fall of wickets</h3><ul className="num flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-soft">{c.fallOfWickets.map((f) => <li key={f.wicket}><b className="text-fg">{f.runs}/{f.wicket}</b> {f.name} ({f.overs})</li>)}</ul></div>}
    </div>
  );
}
