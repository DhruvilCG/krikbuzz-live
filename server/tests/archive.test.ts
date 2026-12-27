import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { archiveMatch } from '../src/services/match/archiveService';
import { playToCompletion } from '../src/prisma/seed';
import { prisma } from '../src/utils/prisma';
import { boot, newMatch } from './helpers';

let app: Awaited<ReturnType<typeof boot>>;
beforeAll(async () => { app = await boot(); });
afterAll(() => app.close());

describe('archiving finished matches', () => {
  it('frees the tables while every route answers exactly as before', async () => {
    const id = await newMatch({ overs: 20, seed: 99 });
    await playToCompletion(id, new Date());
    const fan = await app.fan();
    const read = async () => {
      const paths = ['/balls', '/balls?since=100', '/commentary', '/scorecard', ''].map((p) => `/api/matches/${id}${p}`);
      const out = await Promise.all(paths.map(async (p) => (await app.call('GET', p)).body));
      out.push((await app.call('POST', `/api/matches/${id}/ask`, { token: fan.token, body: { question: 'Who scored the most runs?' } })).body);
      return out;
    };
    const before = await read();
    expect(before[0].balls.length).toBeGreaterThan(50);

    const [{ bytes }] = await prisma.$queryRaw<{ bytes: number }[]>`SELECT (SUM(pg_column_size(b.*)) + (SELECT SUM(pg_column_size(c.*)) FROM "Commentary" c WHERE c."matchId" = ${id}))::int AS bytes FROM "Ball" b WHERE b."matchId" = ${id}`;
    const results = await Promise.allSettled([archiveMatch(id), archiveMatch(id)]);
    expect(results.filter((r) => r.status === 'fulfilled' && r.value)).toHaveLength(1);

    expect(await prisma.ball.count({ where: { matchId: id } })).toBe(0);
    expect(await prisma.commentary.count({ where: { matchId: id } })).toBe(0);
    expect(await read()).toEqual(before);
    // Player profiles use these totals once the deliveries are packed away.
    for (const innings of before[3].scorecard.innings) {
      for (const b of innings.batting) expect(await prisma.playerMatchStats.findUnique({ where: { matchId_playerId: { matchId: id, playerId: b.id } } })).toMatchObject({ runs: b.runs, faced: b.balls, fours: b.fours, sixes: b.sixes, outs: b.out ? 1 : 0 });
      for (const w of innings.bowling) expect(await prisma.playerMatchStats.findUnique({ where: { matchId_playerId: { matchId: id, playerId: w.id } } })).toMatchObject({ bowled: w.balls, conceded: w.runs, wickets: w.wickets });
    }
    const { payload } = await prisma.matchArchive.findUniqueOrThrow({ where: { matchId: id } });
    console.log(`archive: ${bytes} -> ${payload.length} bytes`);
    expect(payload.length).toBeLessThan(bytes / 10);
  });
  it('never touches a match that is still being played', async () => {
    const id = await newMatch({ live: true });
    expect(await archiveMatch(id)).toBe(false);
  });
});
