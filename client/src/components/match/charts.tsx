/** Small SVG charts. Innings colours are fixed (validated on the panel surface) and never follow rank. */
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { GROUND, polarToGround, type InningsCard, type ShotPoint } from '@krikbuzz/shared';

export const INNINGS_COLOR = ['#12a876', '#4f8ff7'];
const GRID = '#1f2c44';
const AXIS = 'var(--color-dim)';

/** Real pixel width, so strokes and text keep their size at every breakpoint. */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, set] = useState(0);
  useLayoutEffect(() => {
    const o = new ResizeObserver(([e]) => set(Math.floor(e.contentRect.width)));
    if (ref.current) o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w];
}
const niceMax = (v: number) => { const step = v <= 10 ? 2 : v <= 25 ? 5 : v <= 60 ? 10 : v <= 120 ? 20 : v <= 250 ? 50 : 100; return { top: Math.max(step, Math.ceil(v / step) * step), step }; };
const overTicks = (n: number) => Array.from({ length: n }, (_, i) => i + 1).filter((o) => n <= 10 || o === 1 || o % 5 === 0);

export function Legend({ cards }: { cards: InningsCard[] }) {
  if (cards.length < 2) return null;
  return <ul className="flex flex-wrap gap-4 text-sm text-soft">{cards.map((c, i) => <li key={c.innings} className="flex items-center gap-2"><span className="size-2.5 rounded-sm" style={{ background: INNINGS_COLOR[i] }} />{c.teamName}</li>)}</ul>;
}

function Tip({ x, width, children }: { x: number; width: number; children: React.ReactNode }) {
  const right = x > width / 2;
  return <div className="num pointer-events-none absolute top-2 z-10 rounded-lg border border-line bg-ink px-3 py-2 text-xs whitespace-nowrap shadow-xl" style={right ? { right: width - x + 12 } : { left: x + 12 }}>{children}</div>;
}

interface Series { y: (o: InningsCard['overSummaries'][number]) => number; format: (v: number) => string; label: string }

/** Line per innings across overs, with a crosshair that reads out both. */
export function OverLines({ cards, overs, series, title }: { cards: InningsCard[]; overs: number; series: Series; title: string }) {
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const H = 220; const m = { t: 14, r: 44, b: 26, l: 34 };
  const { top, step } = niceMax(Math.max(1, ...cards.flatMap((c) => c.overSummaries.map(series.y))));
  const x = (o: number) => m.l + (o / overs) * (w - m.l - m.r);
  const y = (v: number) => H - m.b - (v / top) * (H - m.t - m.b);
  const pick = (clientX: number, left: number) => setHover(Math.min(overs, Math.max(1, Math.round(((clientX - left - m.l) / (w - m.l - m.r)) * overs))));
  return (
    <div ref={ref} className="relative" onPointerMove={(e) => pick(e.clientX, e.currentTarget.getBoundingClientRect().left)} onPointerLeave={() => setHover(null)}>
      {w > 0 && (
        <svg width={w} height={H} role="img" aria-labelledby={id} tabIndex={0} className="block" onKeyDown={(e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); setHover(Math.min(overs, Math.max(1, (hover ?? 0) + d))); } }} onBlur={() => setHover(null)}>
          <title id={id}>{`${title}. ${cards.map((c) => `${c.teamName}: ${series.format(series.y(c.overSummaries.at(-1)!))} after ${c.overs} overs`).join('; ')}.`}</title>
          {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => <g key={v}><line x1={m.l} x2={w - m.r} y1={y(v)} y2={y(v)} stroke={GRID} /><text x={m.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill={AXIS}>{v}</text></g>)}
          {overTicks(overs).map((o) => <text key={o} x={x(o)} y={H - 8} textAnchor="middle" fontSize="11" fill={AXIS}>{o}</text>)}
          {hover && <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={H - m.b} stroke={AXIS} />}
          {cards.map((c, i) => {
            const pts = c.overSummaries.map((o) => [x(o.over), y(series.y(o))]);
            const end = pts[pts.length - 1];
            return (
              <g key={c.innings}>
                <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={INNINGS_COLOR[i]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                <circle cx={end[0]} cy={end[1]} r="4.5" fill={INNINGS_COLOR[i]} stroke="var(--color-panel)" strokeWidth="2" />
                {(cards.length === 1 || i === cards.length - 1 || Math.abs(end[1] - y(series.y(cards[1].overSummaries.at(-1)!))) > 14) && <text x={end[0] + 9} y={end[1] + 4} fontSize="12" fontWeight="600" fill="var(--color-fg)">{series.format(series.y(c.overSummaries.at(-1)!))}</text>}
                {hover && c.overSummaries[hover - 1] && <circle cx={x(hover)} cy={y(series.y(c.overSummaries[hover - 1]))} r="4.5" fill={INNINGS_COLOR[i]} stroke="var(--color-panel)" strokeWidth="2" />}
              </g>
            );
          })}
        </svg>
      )}
      {hover && w > 0 && <Tip x={x(hover)} width={w}><p className="mb-1 text-dim">After over {hover}</p>{cards.map((c, i) => <p key={c.innings} className="flex items-center gap-2"><span className="size-2 rounded-sm" style={{ background: INNINGS_COLOR[i] }} />{c.teamName}: <b>{c.overSummaries[hover - 1] ? series.format(series.y(c.overSummaries[hover - 1])) : 'not reached'}</b></p>)}</Tip>}
    </div>
  );
}

/** Runs per over as columns. Wickets are marked by dots above them. */
export function OverColumns({ card, index, overs }: { card: InningsCard; index: number; overs: number }) {
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const H = 210; const m = { t: 26, r: 8, b: 26, l: 34 };
  const { top, step } = niceMax(Math.max(6, ...card.overSummaries.map((o) => o.runs)));
  const band = (w - m.l - m.r) / overs;
  const bw = Math.max(3, Math.min(24, band - 3));
  const cx = (o: number) => m.l + (o - 0.5) * band;
  const y = (v: number) => H - m.b - (v / top) * (H - m.t - m.b);
  const o = hover ? card.overSummaries[hover - 1] : null;
  return (
    <div ref={ref} className="relative" onPointerLeave={() => setHover(null)}>
      {w > 0 && (
        <svg width={w} height={H} role="img" aria-labelledby={id} className="block">
          <title id={id}>{`Runs per over for ${card.teamName}: ${card.overSummaries.map((s) => s.runs).join(', ')}.`}</title>
          {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => <g key={v}><line x1={m.l} x2={w - m.r} y1={y(v)} y2={y(v)} stroke={GRID} /><text x={m.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill={AXIS}>{v}</text></g>)}
          {overTicks(overs).map((n) => <text key={n} x={cx(n)} y={H - 8} textAnchor="middle" fontSize="11" fill={AXIS}>{n}</text>)}
          {card.overSummaries.map((s) => {
            const h = H - m.b - y(s.runs); const r = Math.min(4, h, bw / 2); const x0 = cx(s.over) - bw / 2; const base = H - m.b;
            return (
              <g key={s.over} opacity={hover && hover !== s.over ? 0.5 : 1}>
                {h > 0 && <path d={`M${x0} ${base}V${base - h + r}Q${x0} ${base - h} ${x0 + r} ${base - h}H${x0 + bw - r}Q${x0 + bw} ${base - h} ${x0 + bw} ${base - h + r}V${base}Z`} fill={INNINGS_COLOR[index]} />}
                {Array.from({ length: s.wickets }, (_, i) => <circle key={i} cx={cx(s.over)} cy={y(s.runs) - 8 - i * 9} r="3.5" fill="var(--color-live)" />)}
                <rect x={cx(s.over) - band / 2} y={0} width={band} height={H} fill="transparent" onPointerEnter={() => setHover(s.over)} />
              </g>
            );
          })}
        </svg>
      )}
      {o && <Tip x={cx(o.over)} width={w}><p className="text-dim">Over {o.over}, {o.bowler}</p><p><b>{o.runs}</b> runs, {o.wickets} wicket{o.wickets === 1 ? '' : 's'}</p><p className="text-dim">{o.balls.map((b) => b.label).join('  ')}</p></Tip>}
    </div>
  );
}

/** Where scoring shots went. Left-handers are mirrored so off side is always on the right. */
export function WagonWheel({ shots }: { shots: ShotPoint[] }) {
  const R = GROUND.boundary;
  const style = (runs: number) => (runs === 6 ? { c: 'var(--color-lime)', w: 1.3 } : runs === 4 ? { c: 'var(--color-emerald)', w: 1.1 } : { c: '#8ba0c0', w: 0.6 });
  const n = (f: (r: number) => boolean) => shots.filter((s) => f(s.runs)).length;
  return (
    <figure>
      <svg viewBox="-76 -76 152 152" className="mx-auto block w-full max-w-80" role="img" aria-label={`Wagon wheel: ${n((r) => r === 6)} sixes, ${n((r) => r === 4)} fours and ${n((r) => r < 4)} other scoring shots.`}>
        <circle r={R} fill="#0f2a1c" stroke="#3b5a49" strokeWidth=".6" /><circle r="27.4" fill="none" stroke="#3b5a49" strokeWidth=".4" />
        <rect x="-1.300" y="-10" width="2.600" height="20" fill="#7d6d4b" />
        <text x="58" y="4" fontSize="5" fill={AXIS} textAnchor="middle">Off</text><text x="-58" y="4" fontSize="5" fill={AXIS} textAnchor="middle">Leg</text>
        {[...shots].sort((a, b) => a.runs - b.runs).map((s) => { const p = polarToGround(s.angle, s.distance); const d = Math.hypot(p.x, p.z); const k = d > R ? R / d : 1; const st = style(s.runs); return <line key={s.seq} x1="0" y1={GROUND.creaseZ} x2={p.x * k} y2={p.z * k} stroke={st.c} strokeWidth={st.w} strokeLinecap="round"><title>{`${s.batter}: ${s.runs}`}</title></line>; })}
      </svg>
      <figcaption className="mt-3 flex justify-center gap-4 text-sm text-soft">{([[6, 'Sixes', n((r) => r === 6)], [4, 'Fours', n((r) => r === 4)], [1, 'Ones to threes', n((r) => r < 4)]] as const).map(([r, l, c]) => <span key={l} className="num flex items-center gap-1.5"><span className="h-0.5 w-4 rounded" style={{ background: style(r).c }} />{l} {c}</span>)}</figcaption>
    </figure>
  );
}

/** Horizontal comparison bars with the value at the tip. */
export function Bars({ rows, color, unit }: { rows: { label: string; value: number; note: string }[]; color: string; unit: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return <ul className="space-y-2.5">{rows.map((r) => <li key={r.label} className="grid grid-cols-[minmax(0,11rem)_1fr] items-center gap-3 text-sm" title={`${r.label}: ${r.value} ${unit}, ${r.note}`}><span className="min-w-0"><span className="block truncate">{r.label}</span><span className="num block text-xs text-dim">{r.note}</span></span><span className="flex items-center gap-2"><span className="h-3 rounded-r" style={{ width: `calc((100% - 2.5rem) * ${r.value / max})`, minWidth: 2, background: color }} /><b className="num">{r.value}</b></span></li>)}</ul>;
}
