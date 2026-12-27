import type { Request, Response } from 'express';
import { env } from '../config/env';
import { llm } from '../services/ai/providers';
import { ttsMode } from '../services/ai/ttsService';
import { listTeams, playerProfile } from '../services/match/teamService';
import * as notifications from '../services/notification/notificationService';
import { prisma } from '../utils/prisma';
import { redis } from '../utils/redis';
import { followBody, prefsBody, pushBody } from '../utils/validation';

export const health = (_req: Request, res: Response) => { res.json({ status: 'ok' }); };

/** Readiness: 503 until the database answers. */
export const ready = async (_req: Request, res: Response) => {
  const database = await prisma.$queryRaw`SELECT 1`.then(() => true, () => false);
  const cache = redis ? await redis.ping().then(() => true, () => false) : null;
  res.status(database ? 200 : 503).json({ status: database ? 'ok' : 'unavailable', database, redis: cache });
};
/** Non-secret capabilities the client adapts to. */
export const config = (_req: Request, res: Response) => {
  res.json({ ai: llm.configured ? llm.name : null, tts: ttsMode, vapidPublicKey: notifications.vapidPublicKey(), demo: env.DEMO_MODE });
};
export const teams = async (_req: Request, res: Response) => { res.json({ teams: await listTeams() }); };
export const player = async (req: Request<{ id: string }>, res: Response) => { res.json({ player: await playerProfile(req.params.id) }); };

/** AI allowance in use right now, for the control room. */
export const aiUsage = (_req: Request, res: Response) => {
  res.json({ providers: llm.usage(), moderationUsesAi: env.MODERATION_USE_AI, perMinuteBudget: env.AI_COMMENTARY_RPM });
};
export const listNotifications = async (req: Request, res: Response) => { res.json(await notifications.listNotifications(req.user!.id)); };
export const follows = async (req: Request, res: Response) => { res.json(await notifications.listFollows(req.user!.id)); };
export const follow = async (req: Request, res: Response) => { const b = followBody.parse(req.body); res.json(await notifications.setFollow(req.user!.id, b.kind, b.targetId, b.on)); };
export const prefs = async (req: Request, res: Response) => { res.json({ prefs: await notifications.savePrefs(req.user!.id, prefsBody.parse(req.body)) }); };
export const readNotifications = async (req: Request, res: Response) => { await notifications.markNotificationsRead(req.user!.id); res.status(204).end(); };
export const subscribe = async (req: Request, res: Response) => { await notifications.subscribePush(req.user!.id, pushBody.parse(req.body)); res.status(204).end(); };
export const unsubscribe = async (req: Request, res: Response) => { await notifications.unsubscribePush(req.user!.id, pushBody.pick({ endpoint: true }).parse(req.body).endpoint); res.status(204).end(); };
