import { Router } from 'express';
import * as auth from '../controllers/authController';
import * as fan from '../controllers/fanController';
import * as match from '../controllers/matchController';
import * as system from '../controllers/systemController';
import { requireAdmin, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';

const authRoutes = Router()
  .post('/signup', rateLimit('signup', 300, 15 * 60_000), auth.signup)
  .post('/login', rateLimit('login', 600, 15 * 60_000), auth.login)
  .get('/me', requireAuth, auth.me)
  .patch('/me', requireAuth, rateLimit('profile', 20, 60_000), auth.updateMe)
  .post('/sign-out-everywhere', requireAuth, rateLimit('profile', 20, 60_000), auth.signOutEverywhere);

const matchRoutes = Router()
  .get('/', match.list)
  .post('/', requireAuth, requireAdmin, match.create)
  .get('/:id', match.detail)
  .patch('/:id', requireAuth, requireAdmin, match.update)
  .get('/:id/balls', match.balls)
  .get('/:id/commentary', match.commentary)
  .get('/:id/scorecard', match.scorecard)
  .post('/:id/simulate', requireAuth, requireAdmin, match.simulate)
  .get('/:id/predictions/me', requireAuth, fan.mine)
  .post('/:id/predictions', requireAuth, rateLimit('predict', 60, 60_000), fan.predict)
  .get('/:id/leaderboard', fan.leaderboard)
  .get('/:id/chat', fan.messages)
  .post('/:id/chat', requireAuth, fan.chat)
  .post('/:id/ask', requireAuth, rateLimit('ask', 30, 60_000), fan.ask)
  .get('/:id/balls/:seq/audio', requireAuth, rateLimit('audio', 90, 60_000), fan.audio)
  .get('/:id/phase/audio', requireAuth, rateLimit('audio', 90, 60_000), fan.phaseAudio);

export const api = Router()
  .get('/health', system.health)
  .get('/ready', system.ready)
  .get('/config', system.config)
  .use('/auth', authRoutes)
  .use('/matches', matchRoutes)
  .get('/teams', system.teams)
  .get('/players/:id', system.player)
  .get('/notifications', requireAuth, system.listNotifications)
  .post('/notifications/read', requireAuth, system.readNotifications)
  .patch('/notifications/prefs', requireAuth, system.prefs)
  .get('/follows', requireAuth, system.follows)
  .get('/admin/ai', requireAuth, requireAdmin, system.aiUsage)
  .put('/follows', requireAuth, rateLimit('follow', 60, 60_000), system.follow)
  .post('/push/subscribe', requireAuth, rateLimit('push', 20, 60_000), system.subscribe)
  .post('/push/unsubscribe', requireAuth, system.unsubscribe);
