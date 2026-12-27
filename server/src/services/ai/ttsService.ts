import type { CommentaryExtra } from '@krikbuzz/shared';
import { env } from '../../config/env';
import { AppError, notFound } from '../../utils/errors';
import { logger } from '../../utils/logger';
import { prisma } from '../../utils/prisma';
import { localVoice } from './localVoice';
import { postJson } from './providers/types';

/** Which line of a commentary entry: the call, the joke, then any fan question and answer. */
export type Part = number;
type Speaker = 0 | 1;
interface Speech { text: string; speaker: Speaker; excited: boolean }
export interface TtsProvider { readonly name: string; readonly mime: string; synthesise(s: Speech): Promise<Buffer> }

/** TTS_VOICE holds one or two voice names: "lead,joker". */
const voices = (lead: string, joker: string): [string, string] => { const [a, b] = env.TTS_VOICE.split(',').map((v) => v.trim()); return [a || lead, b || a || joker]; };
const speedOf = (s: Speech) => (s.excited ? 1.18 : 1.06);

class LocalTts implements TtsProvider {
  readonly name = 'local';
  readonly mime = 'audio/wav';
  private voices = voices('bm_george', 'bf_emma');
  synthesise(s: Speech) { return localVoice.speak(s.text, this.voices[s.speaker], speedOf(s)); }
}

class GoogleTts implements TtsProvider {
  readonly name = 'google';
  readonly mime = 'audio/mpeg';
  private voices = voices('en-IN-Neural2-B', 'en-IN-Neural2-A');
  async synthesise(s: Speech) {
    const voice = this.voices[s.speaker];
    const data = await postJson<{ audioContent: string }>('https://texttospeech.googleapis.com/v1/text:synthesize', { 'x-goog-api-key': env.TTS_API_KEY }, {
      input: { text: s.text }, voice: { languageCode: voice.split('-').slice(0, 2).join('-'), name: voice }, audioConfig: { audioEncoding: 'MP3', speakingRate: speedOf(s) },
    }, 8000);
    return Buffer.from(data.audioContent, 'base64');
  }
}

class OpenAiTts implements TtsProvider {
  readonly name = 'openai';
  readonly mime = 'audio/mpeg';
  private voices = voices('onyx', 'fable');
  async synthesise(s: Speech) {
    const res = await fetch(`${env.OPENAI_BASE_URL.replace(/\/$/, '')}/audio/speech`, {
      method: 'POST', signal: AbortSignal.timeout(8000), headers: { authorization: `Bearer ${env.TTS_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.TTS_MODEL || 'tts-1', voice: this.voices[s.speaker], input: s.text, speed: speedOf(s), response_format: 'mp3' }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
}

function create(): TtsProvider | null {
  if (env.TTS_PROVIDER === 'local') return new LocalTts();
  if (!env.TTS_API_KEY) return null;
  return env.TTS_PROVIDER === 'google' ? new GoogleTts() : env.TTS_PROVIDER === 'openai' ? new OpenAiTts() : null;
}
const provider = create();
/** "server" = clips from the API; "browser" = the client's own speech engine. */
export const ttsMode: 'server' | 'browser' = provider ? 'server' : 'browser';

const clips = new Map<string, Promise<Buffer>>();

/** One synthesis per line, shared by every listener. */
export async function commentaryAudio(matchId: string, seq: number, part: Part): Promise<{ clip: Buffer; mime: string }> {
  const row = await prisma.commentary.findUnique({ where: { matchId_seq: { matchId, seq } }, include: { ball: { select: { isWicket: true, batterRuns: true } } } });
  const text = row?.text.split('\n')[part];
  if (!row || !text) throw notFound('Commentary');
  const roles = (row.extra as CommentaryExtra | null)?.roles;
  const speaker: Speaker = roles?.[part] ? (roles[part] === 'joker' ? 1 : 0) : part % 2 === 0 ? 0 : 1;
  return speech(`${row.id}:${part}`, { text, speaker, excited: part === 0 && (row.ball.isWicket || row.ball.batterRuns >= 4) });
}

/** The current broadcast phase's announcement (line-ups, toss, result...). */
export async function phaseAudio(matchId: string, part: Part): Promise<{ clip: Buffer; mime: string }> {
  const state = await prisma.matchState.findUnique({ where: { matchId } });
  const text = (state?.phaseData as { lines?: string[] } | null)?.lines?.[part];
  if (!state || !text) throw notFound('Announcement');
  return speech(`${matchId}:${state.phase}:${state.phaseEndsAt?.getTime() ?? 0}:${part}`, { text, speaker: part % 2 === 0 ? 0 : 1, excited: state.phase === 'RESULT' || state.phase === 'TOSS_RESULT' });
}

async function speech(key: string, s: Speech): Promise<{ clip: Buffer; mime: string }> {
  if (!provider) throw new AppError(404, 'TTS_NOT_CONFIGURED', 'Server speech is not configured. Use the browser voice.');
  let clip = clips.get(key);
  if (!clip) {
    clip = provider.synthesise(s);
    clips.set(key, clip);
    if (clips.size > 120) clips.delete(clips.keys().next().value!);
    clip.catch(() => clips.delete(key));
  }
  try {
    return { clip: await clip, mime: provider.mime };
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn({ err: (err as Error).message }, 'TTS failed');
    throw new AppError(502, 'TTS_FAILED', 'Speech is temporarily unavailable.');
  }
}
