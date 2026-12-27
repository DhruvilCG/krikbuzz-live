import type { Request, Response } from 'express';
import { askMatch } from '../services/ai/askService';
import { commentaryAudio, phaseAudio as phaseClip } from '../services/ai/ttsService';
import { chatHistory, postMessage } from '../services/chat/chatService';
import { requireMatch } from '../services/match/matchService';
import { leaderboard as rows, myPredictions, submitPrediction } from '../services/prediction/predictionService';
import { badRequest } from '../utils/errors';
import { askBody, chatBody, predictionBody } from '../utils/validation';

type P = Request<{ id: string }>;

export const predict = async (req: P, res: Response) => {
  res.status(201).json({ prediction: await submitPrediction(req.user!.id, req.params.id, predictionBody.parse(req.body)) });
};
export const mine = async (req: P, res: Response) => { res.json({ predictions: await myPredictions(req.user!.id, req.params.id) }); };
export const leaderboard = async (req: P, res: Response) => {
  await requireMatch(req.params.id);
  res.json({ leaderboard: await rows(req.params.id) });
};
export const chat = async (req: P, res: Response) => { res.status(201).json(await postMessage(req.user!, req.params.id, chatBody.parse(req.body).text)); };
export const messages = async (req: P, res: Response) => { res.json({ messages: await chatHistory(req.params.id) }); };
export const ask = async (req: P, res: Response) => { res.json(await askMatch(req.params.id, askBody.parse(req.body).question)); };
export const phaseAudio = async (req: P, res: Response) => {
  const { clip, mime } = await phaseClip(req.params.id, Math.min(3, Math.max(0, Number(req.query.part) || 0)));
  res.set({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=600' }).send(clip);
};
export const audio = async (req: Request<{ id: string; seq: string }>, res: Response) => {
  const seq = Number(req.params.seq);
  if (!Number.isInteger(seq) || seq < 1) throw badRequest('Invalid sequence number.');
  const part = Math.min(7, Math.max(0, Number(req.query.part) || 0));
  const { clip, mime } = await commentaryAudio(req.params.id, seq, part);
  res.set({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=3600' }).send(clip);
};
