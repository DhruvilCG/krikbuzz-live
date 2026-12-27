import { useState, type ReactNode } from 'react';
import { ChartNoAxesCombined, Sparkles } from 'lucide-react';
import { useLive, useMatch } from '../../store/match';
import { Empty, Skeleton } from '../ui';
import { Bars, INNINGS_COLOR, Legend, OverColumns, OverLines, WagonWheel } from './charts';
import { InningsPicker } from './Scorecards';

const Block = ({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) => <section className={`min-w-0 ${wide ? 'lg:col-span-2' : ''}`}><h3 className="mb-3 font-semibold">{title}</h3>{children}</section>;

const count = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function Stats({ oversLimit }: { oversLimit: number }) {
  const card = useMatch((s) => s.scorecard);
  const match = useMatch((s) => s.match);
  const started = useMatch((s) => s.balls.length > 0);
  const live = useLive();
  const [picked, setPicked] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  if (!started) return <Empty icon={<ChartNoAxesCombined />} title="Statistics start with the first ball" />;
  if (!card?.innings.length || !live) return <div className="space-y-3 p-5"><Skeleton className="h-10" /><Skeleton className="h-56" /></div>;
  const index = Math.min(picked ?? card.innings.length - 1, card.innings.length - 1);
  const c = card.innings[index];
  const recent = c.overSummaries.slice(-5);
  const dots = c.bowling.reduce((t, b) => t + b.dots, 0);
  const boundaryRuns = c.batting.reduce((t, b) => t + b.fours * 4 + b.sixes * 6, 0);
  const facts: [string, string][] = [
    ['Run rate', c.runRate.toFixed(2)],
    ...(live.required && index === card.innings.length - 1 ? [['Required rate', live.required.runRate.toFixed(2)] as [string, string]] : []),
    [`Last ${recent.length} over${recent.length === 1 ? '' : 's'}`, `${recent.reduce((t, o) => t + o.runs, 0)}/${recent.reduce((t, o) => t + o.wickets, 0)}`],
    ['Dot balls', c.legalBalls ? `${Math.round((dots / c.legalBalls) * 100)}%` : '0%'],
    ['Runs in boundaries', c.runs ? `${Math.round((boundaryRuns / c.runs) * 100)}%` : '0%'],
  ];
  const summary = match?.summaries.find((s) => s.innings === c.innings);
  return (
    <div className="pb-6">
      <InningsPicker cards={card.innings} value={index} onChange={setPicked} />
      <dl className="flex flex-wrap gap-x-8 gap-y-3 px-5 py-5">{facts.map(([k, v]) => <div key={k}><dt className="label">{k}</dt><dd className="text-2xl font-bold">{v}</dd></div>)}</dl>
      {summary && <div className="mx-5 mb-6 rounded-xl bg-raised p-4"><h3 className="mb-1.5 flex items-center gap-2 font-semibold">Innings report{summary.source === 'ai' && <Sparkles size={15} className="text-emerald" aria-label="Written by AI" />}</h3><p className="leading-relaxed text-soft">{summary.text}</p></div>}
      <div className="grid gap-x-10 gap-y-9 px-5 lg:grid-cols-2">
        <Block title="Score by over" wide><Legend cards={card.innings} /><OverLines title="Score by over" cards={card.innings} overs={oversLimit} series={{ y: (o) => o.cumulative, format: String, label: 'runs' }} /></Block>
        <Block title="Run rate by over"><Legend cards={card.innings} /><OverLines title="Run rate by over" cards={card.innings} overs={oversLimit} series={{ y: (o) => o.runRate, format: (v) => v.toFixed(1), label: 'runs an over' }} /></Block>
        <Block title="Runs in each over"><p className="mb-1 flex items-center gap-2 text-sm text-soft"><span className="size-2 rounded-full bg-live" />Wicket</p><OverColumns card={c} index={index} overs={oversLimit} /></Block>
        <Block title="Top batters"><Bars unit="runs" color={INNINGS_COLOR[index]} rows={[...c.batting].sort((a, b) => b.runs - a.runs).slice(0, 5).map((b) => ({ label: b.name, value: b.runs, note: `${count(b.balls, 'ball')}, SR ${b.strikeRate.toFixed(0)}` }))} /></Block>
        <Block title="Bowlers by wickets"><Bars unit="wickets" color={INNINGS_COLOR[index]} rows={[...c.bowling].sort((a, b) => b.wickets - a.wickets || a.economy - b.economy).slice(0, 5).map((b) => ({ label: b.name, value: b.wickets, note: `${count(b.runs, 'run')} in ${b.overs}, econ ${b.economy.toFixed(1)}` }))} /></Block>
        <Block title="Partnerships"><Bars unit="runs" color={INNINGS_COLOR[index]} rows={c.partnerships.map((p) => ({ label: p.batters.map((n) => n.split(' ').at(-1)).join(' and '), value: p.runs, note: `Wicket ${p.wicket}, ${count(p.balls, 'ball')}${p.unbroken ? ', unbroken' : ''}` }))} /></Block>
        <Block title="Where the runs came"><WagonWheel shots={c.shots} /></Block>
        <Block title="Over summary" wide>
          <button type="button" aria-expanded={table} onClick={() => setTable(!table)} className="text-sm font-medium text-emerald hover:underline">{table ? 'Hide table' : 'Show every over as a table'}</button>
          {table && <div className="mt-3 overflow-x-auto"><table className="num w-full min-w-[32rem] text-sm"><thead><tr className="border-b border-line text-left text-xs text-dim">{['Over', 'Bowler', 'Runs', 'Wickets', 'Score', 'Run rate'].map((h) => <th key={h} scope="col" className="py-2 pr-4 font-semibold">{h}</th>)}</tr></thead><tbody>{c.overSummaries.map((o) => <tr key={o.over} className="border-b border-line/50"><td className="py-2 pr-4">{o.over}</td><td className="pr-4">{o.bowler}</td><td className="pr-4">{o.runs}</td><td className="pr-4">{o.wickets}</td><td className="pr-4">{o.cumulative}</td><td>{o.runRate.toFixed(2)}</td></tr>)}</tbody></table></div>}
        </Block>
      </div>
    </div>
  );
}
