import type { Request, Response } from 'express';
import { ballsSince, commentarySince } from '../services/match/ballRepository';
import { createMatch, getMatch, getScorecard, listMatches, requireMatch, updateMatchSettings } from '../services/match/matchService';
import { viewerCount } from '../services/realtime';
import * as sim from '../services/simulator/simulatorService';
import { createMatchBody, simulateBody, sinceQuery, updateMatchBody } from '../utils/validation';

type P = Request<{ id: string }>;

export const list = async (_req: Request, res: Response) => { res.json({ matches: await listMatches() }); };
export const detail = async (req: P, res: Response) => { res.json({ match: await getMatch(req.params.id, viewerCount(req.params.id)) }); };
export const scorecard = async (req: P, res: Response) => { res.json({ scorecard: await getScorecard(req.params.id) }); };

export const balls = async (req: P, res: Response) => {
  const { since } = sinceQuery.parse(req.query);
  await requireMatch(req.params.id);
  res.json({ balls: await ballsSince(req.params.id, since) });
};

export const commentary = async (req: P, res: Response) => {
  const { since } = sinceQuery.parse(req.query);
  await requireMatch(req.params.id);
  res.json({ commentary: await commentarySince(req.params.id, since) });
};

/** Contract: POST /simulate starts the match. An optional action drives the rest of the lifecycle. */
export const simulate = async (req: P, res: Response) => {
  const { action } = simulateBody.parse(req.body ?? {});
  let id = req.params.id;
  if (action === 'start' || action === 'resume') await sim.startMatch(id);
  else if (action === 'pause') await sim.pauseMatch(id);
  else if (action === 'stop') await sim.stopMatch(id);
  else id = await sim.restartMatch(id);
  res.json({ ok: true, action, simulation: await sim.simulationStatus(id) });
};

export const create = async (req: Request, res: Response) => {
  const match = await createMatch({ ...createMatchBody.parse(req.body), rejectDuplicates: true });
  res.status(201).json({ match: await getMatch(match.id, 0) });
};
export const update = async (req: P, res: Response) => {
  await updateMatchSettings(req.params.id, updateMatchBody.parse(req.body));
  res.json({ match: await getMatch(req.params.id, viewerCount(req.params.id)) });
};
