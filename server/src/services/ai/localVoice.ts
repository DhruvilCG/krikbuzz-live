/** Parent side of voice/worker.mjs: starts it on demand, queues lines, stops it when idle. */
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../../config/env';
import { AppError } from '../../utils/errors';
import { logger } from '../../utils/logger';

const IDLE_MS = 4 * 60_000;
const MAX_QUEUE = 5;
const LINE_TIMEOUT_MS = 20_000;

// Walks up to server/ from either src/ or dist/.
function serverRoot() {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'voice', 'worker.mjs')) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

interface Pending { resolve: (b: Buffer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

class LocalVoice {
  private child: ChildProcess | null = null;
  private ready = false;
  private failedAt = 0;
  private pending = new Map<number, Pending>();
  private next = 1;
  private idle: NodeJS.Timeout | null = null;

  /** Rejects at once while the voice is loading, so listeners get the browser voice meanwhile. */
  speak(text: string, voice: string, speed: number): Promise<Buffer> {
    this.touch();
    if (!this.child) this.start();
    if (!this.ready) return Promise.reject(new AppError(503, 'VOICE_LOADING', 'The commentary voice is warming up.'));
    if (this.pending.size >= MAX_QUEUE) return Promise.reject(new AppError(503, 'VOICE_BUSY', 'The commentary voice is busy.'));
    return new Promise((resolve, reject) => {
      const id = this.next++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Speech timed out')); }, LINE_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child!.send({ id, text, voice, speed });
    });
  }

  stop() {
    if (this.idle) clearTimeout(this.idle);
    this.child?.kill();
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => { logger.info('commentary voice idle; releasing its memory'); this.stop(); }, IDLE_MS);
    this.idle.unref();
  }

  private start() {
    if (Date.now() - this.failedAt < 60_000) return;
    const root = serverRoot();
    logger.info('starting the commentary voice (the first start downloads about 330 MB)');
    const child = fork(join(root, 'voice', 'worker.mjs'), { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, VOICE_CACHE: join(root, '.voice-cache'), VOICE_THREADS: String(env.TTS_THREADS) } });
    this.child = child;
    let stderr = '';
    child.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-800); });
    child.on('message', (m: { ready?: boolean; id?: number; audio?: string; error?: string }) => {
      if (m.ready) { this.ready = true; logger.info('commentary voice ready'); return; }
      const p = this.pending.get(m.id!);
      if (!p) return;
      this.pending.delete(m.id!);
      clearTimeout(p.timer);
      if (m.audio) p.resolve(Buffer.from(m.audio, 'base64')); else p.reject(new Error(m.error));
    });
    child.on('error', (err) => logger.error({ err }, 'commentary voice error'));
    child.on('exit', (code) => {
      if (code) { this.failedAt = Date.now(); logger.warn({ code, stderr }, 'commentary voice stopped; browsers will speak instead'); }
      this.child = null;
      this.ready = false;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Voice process ended')); }
      this.pending.clear();
    });
  }
}

export const localVoice = new LocalVoice();
