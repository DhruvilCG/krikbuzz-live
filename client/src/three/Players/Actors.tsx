import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FIELD_SETUPS, polarToGround, type FieldSetup, type MatchPhase, type TeamInfo } from '@krikbuzz/shared';
import { useBroadcast } from '../../store/broadcast';
import { lastRevealed, useMatch } from '../../store/match';
import { bowlerAt, fielderAt, keeperAt, nonStrikerAt, strikerAt, umpireAt, type Actor } from '../Animations/choreography';
import { canvasTexture } from '../Stadium/textures';
import { Figure, FigureKit } from './figure';

const MAX_DT = 0.1;
/** Players come out of the pavilion gate. */
export const GATE = { x: -34, z: 57 };
const WALK_FROM_END_MS = 11_000;

/** What the field shows outside of deliveries. */
type Stage = 'empty' | 'toss' | 'walkout' | 'play';
export function stageOf(p: MatchPhase | null | undefined, now: number): Stage {
  switch (p?.phase) {
    case 'PRE': case 'LINEUPS_HOME': case 'LINEUPS_AWAY': return 'empty';
    case 'TOSS': case 'TOSS_RESULT': return 'toss';
    case 'WALKOUT': return 'walkout';
    // The second innings walks out for the last few seconds of the break.
    case 'INNINGS_BREAK': return p.endsAt && new Date(p.endsAt).getTime() - now > WALK_FROM_END_MS ? 'empty' : 'walkout';
    default: return 'play';
  }
}

/** All fifteen people on the field, posed imperatively so that React never re-renders per frame. */
export function Actors({ batting, bowling, tactical }: { batting: TeamInfo; bowling: TeamInfo; tactical: boolean }) {
  const cast = useMemo(() => {
    const kit = new FigureKit();
    const bat = { shirt: batting.primary, trim: batting.secondary };
    const field = { shirt: bowling.primary, trim: bowling.secondary };
    return {
      kit, group: new THREE.Group(), settled: true, stage: '' as Stage | '',
      striker: new Figure(kit, 'batter', bat, 0), nonStriker: new Figure(kit, 'batter', bat, 1),
      bowler: new Figure(kit, 'bowler', field, 2), keeper: new Figure(kit, 'keeper', field, 3),
      fielders: Array.from({ length: 9 }, (_, i) => new Figure(kit, 'fielder', field, i)),
      umpire: new Figure(kit, 'umpire', field, 1), legUmpire: new Figure(kit, 'umpire', field, 2),
      // Captains at the toss wear caps, not helmets.
      batCaptain: new Figure(kit, 'fielder', bat, 4), fieldCaptain: new Figure(kit, 'fielder', field, 5),
    };
  }, [batting, bowling]);
  useEffect(() => {
    const { group, kit, fielders, ...rest } = cast;
    for (const f of [rest.striker, rest.nonStriker, rest.bowler, rest.keeper, rest.umpire, rest.legUmpire, rest.batCaptain, rest.fieldCaptain, ...fielders]) group.add(f.root);
    return () => { group.clear(); kit.dispose(); };
  }, [cast]);
  // From 146 m up, life-size players would be specks.
  useEffect(() => { for (const o of cast.group.children) o.scale.setScalar(tactical ? 2.8 : 1); }, [cast, tactical]);

  const coin = useMemo(() => new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.008, 20), new THREE.MeshStandardMaterial({ color: '#e9c46a', metalness: 0.85, roughness: 0.3 })), []);
  useEffect(() => () => { coin.geometry.dispose(); (coin.material as THREE.Material).dispose(); }, [coin]);
  const everyone = () => [cast.batCaptain, cast.fieldCaptain, cast.striker, cast.nonStriker, cast.bowler, cast.keeper, cast.umpire, cast.legUmpire, ...cast.fielders];

  useFrame((_, delta) => {
    const dt = Math.min(delta, MAX_DT);
    const phase = useMatch.getState().match?.phase;
    const stage = stageOf(phase, Date.now());
    const entering = stage !== cast.stage;
    cast.stage = stage;
    coin.visible = stage === 'toss';
    cast.batCaptain.visible = cast.fieldCaptain.visible = stage === 'toss';
    if (stage === 'empty') { for (const f of everyone()) f.visible = false; return; }
    if (stage === 'toss') {
      // Captains meet the umpire in the middle. The home side wears the batting kit until the toss is known.
      for (const f of everyone()) f.visible = false;
      const t = performance.now();
      const won = phase!.phase === 'TOSS_RESULT' ? phase!.data.winnerTeamId : null;
      const strikerWon = won === phase!.data.battingTeamId;
      cast.batCaptain.visible = cast.fieldCaptain.visible = cast.umpire.visible = true;
      cast.batCaptain.update(-1.25, 0.6, Math.PI / 2, won && strikerWon ? 'celebrate' : 'idle', won ? (t / 900) % 1 : (t / 3000) % 1, dt);
      cast.fieldCaptain.update(1.25, 0.6, -Math.PI / 2, won && !strikerWon ? 'celebrate' : 'idle', won ? (t / 900) % 1 : (t / 3000) % 1, dt);
      cast.umpire.update(0, -0.6, 0, 'idle', (t / 3400) % 1, dt);
      if (won) { coin.position.set(0.1, 0.02, 0.9); coin.rotation.set(0, 0, 0); }
      else { const k = (t / 1300) % 1; coin.position.set(0.1, 1.5 + Math.sin(k * Math.PI) * 1.6, 0.4); coin.rotation.x = t / 40; }
      return;
    }
    if (entering && stage === 'walkout') {
      // Everyone starts from the gate and walks to their places.
      everyone().slice(2).forEach((f, i) => { f.visible = true; f.place(GATE.x + (i % 4) * 1.1, GATE.z - Math.floor(i / 4) * 1.3); });
    }
    if (entering && stage === 'play') for (const f of everyone().slice(2)) f.visible = true;
    const { current } = useBroadcast.getState();
    const plan = current?.plan ?? null;
    const now = performance.now();
    const ms = current ? now - current.startedAt : now;
    const last = plan?.ball ?? lastRevealed(useMatch.getState());
    // Between balls the batter who will face next takes guard.
    const hand = plan ? plan.ball.striker.hand : last?.state.striker?.hand ?? 'RIGHT';
    const mirror = hand === 'LEFT' ? -1 : 1;
    const setup: FieldSetup = last?.trajectory.fieldSetup ?? 'ATTACKING';
    const apply = (f: Figure, a: Actor) => (plan ? f.update(a.x, a.z, a.heading, a.clip, a.u, dt) : f.settle(a.x, a.z, a.heading, a.clip, a.u, dt));

    // After odd runs the batters have changed ends: whoever stands nearer takes strike.
    if (!plan && !cast.settled) {
      const s = strikerAt(null, ms, mirror);
      const off = (f: Figure) => Math.abs(f.z - s.z);
      if (off(cast.nonStriker) < off(cast.striker)) [cast.striker, cast.nonStriker] = [cast.nonStriker, cast.striker];
    }
    cast.settled = !plan;
    cast.striker.setMirror(mirror);
    cast.nonStriker.setMirror(1);
    apply(cast.striker, strikerAt(plan, ms, mirror));
    apply(cast.nonStriker, nonStrikerAt(plan, ms, mirror));
    apply(cast.bowler, bowlerAt(plan, ms));
    apply(cast.keeper, keeperAt(plan, ms, last?.trajectory.speedKph ?? 130));
    apply(cast.umpire, umpireAt(plan, ms));
    cast.legUmpire.update(-22 * mirror, 9.2, (Math.PI / 2) * mirror, 'idle', (now / 3800) % 1, dt);
    cast.fielders.forEach((f, i) => {
      const pos = FIELD_SETUPS[setup][i];
      apply(f, fielderAt(plan, ms, i, polarToGround(pos.angle, pos.distance, hand)));
    });
  });

  return <><primitive object={cast.group} /><primitive object={coin} />{tactical && <FieldLabels />}</>;
}

function Label({ text, x, z }: { text: string; x: number; z: number }) {
  const map = useMemo(() => canvasTexture(384, 80, (c) => {
    c.font = '700 40px "Inter Variable", sans-serif';
    const w = Math.min(376, c.measureText(text).width + 36);
    c.fillStyle = 'rgba(6,11,20,.82)'; c.beginPath(); c.roundRect((384 - w) / 2, 6, w, 66, 18); c.fill();
    c.fillStyle = '#ecf2fb'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, 192, 41, 350);
  }), [text]);
  useEffect(() => () => map.dispose(), [map]);
  return <sprite position={[x, 4, z + 4]} scale={[15, 3.1, 1]}><spriteMaterial map={map} depthTest={false} transparent /></sprite>;
}

function FieldLabels() {
  const ball = useBroadcast((s) => s.current?.ball) ?? useMatch.getState().balls.at(-1);
  const setup = ball?.trajectory.fieldSetup ?? 'ATTACKING';
  const hand = ball?.striker.hand ?? 'RIGHT';
  return <>{FIELD_SETUPS[setup].map((f) => { const p = polarToGround(f.angle, f.distance, hand); return <Label key={f.name} text={f.name} x={p.x} z={p.z} />; })}</>;
}
