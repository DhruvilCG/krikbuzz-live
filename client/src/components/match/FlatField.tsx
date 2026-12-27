import { FIELD_SETUPS, GROUND, outcomeText, polarToGround, type MatchDetail } from '@krikbuzz/shared';
import { useLastBall } from '../../store/match';

/** 2D broadcast: the same delivery data drawn on a plan of the ground. */
export function FlatField({ match }: { match: MatchDetail }) {
  const ball = useLastBall();
  const setup = ball?.trajectory.fieldSetup ?? 'ATTACKING';
  const hand = ball?.striker.hand ?? 'RIGHT';
  const R = GROUND.boundary;
  const at = (angle: number, distance: number) => polarToGround(angle, distance, hand);
  const end = ball && ball.trajectory.fielderIndex !== -2 ? at(ball.trajectory.angle, Math.min(ball.trajectory.distance, 92)) : null;
  const bowlingTeam = ball?.state.battingTeamId === match.home.id ? match.away : match.home;
  const color = !ball ? '' : ball.isWicket ? '#ff5a5f' : ball.batterRuns === 6 ? '#c6f432' : ball.batterRuns === 4 ? '#17c98b' : '#ecf2fb';
  return (
    <svg viewBox="-125 -80 250 160" className="h-full w-full" role="img" aria-label={ball ? `Field view. Last ball: ${outcomeText(ball)} towards ${ball.trajectory.zone}.` : 'Field view. No ball bowled yet.'}>
      <rect x="-125" y="-80" width="250" height="160" fill="#0a1526" />
      <circle r={R + 3} fill="#1d5a2d" /><circle r={R} fill="#246b35" stroke="#fff" strokeWidth=".7" />
      <circle r="27.4" fill="#2a7a3d" stroke="#fff" strokeOpacity=".5" strokeWidth=".4" strokeDasharray="2 2" />
      <rect x="-1.500" y="-11" width="3" height="22" fill="#cdb384" />
      {FIELD_SETUPS[setup].map((f) => { const p = at(f.angle, f.distance); return <g key={f.name}><circle cx={p.x} cy={p.z} r="1.900" fill={bowlingTeam.primary} stroke="#fff" strokeWidth=".5" /><text x={p.x} y={p.z + 5.200} textAnchor="middle" fontSize="3" fill="#dfe8f6">{f.name}</text></g>; })}
      <circle cx="0" cy={GROUND.creaseZ} r="1.700" fill="#fff" />
      {end && <g key={ball!.seq}><line x1="0" y1={GROUND.creaseZ} x2={end.x} y2={end.z} stroke={color} strokeWidth="1" strokeLinecap="round" pathLength={1} strokeDasharray="1"><animate attributeName="stroke-dashoffset" from="1" to="0" dur=".6s" fill="freeze" /></line><circle cx={end.x} cy={end.z} r="1.500" fill={color} /></g>}
      {ball && <text x="0" y="-72" textAnchor="middle" fontSize="6" fontWeight="700" fill={color}>{ball.overDisplay}: {outcomeText(ball)}</text>}
    </svg>
  );
}
