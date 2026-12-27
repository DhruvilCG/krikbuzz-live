// Neural speech in its own process: heavy maths stays away from the match loop, and ending
// the process returns all of its memory. Speaks to the parent over IPC.
import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';

env.cacheDir = process.env.VOICE_CACHE;
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
  dtype: 'fp32', device: 'cpu', session_options: { intraOpNumThreads: Number(process.env.VOICE_THREADS) || 4 },
});
process.send({ ready: true });

/** 16-bit mono WAV, with leading and trailing silence trimmed so that lines run together naturally. */
function wav(samples, rate) {
  let a = 0; let b = samples.length - 1;
  while (a < b && Math.abs(samples[a]) < 0.004) a++;
  while (b > a && Math.abs(samples[b]) < 0.004) b--;
  a = Math.max(0, a - rate * 0.03); b = Math.min(samples.length, b + rate * 0.12);
  const pcm = samples.subarray(Math.floor(a), Math.floor(b));
  let peak = 0.01;
  for (const s of pcm) peak = Math.max(peak, Math.abs(s));
  const out = Buffer.alloc(44 + pcm.length * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + pcm.length * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) out.writeInt16LE(Math.round((pcm[i] / peak) * 0.92 * 32767), 44 + i * 2);
  return out;
}

let chain = Promise.resolve();
process.on('message', ({ id, text, voice, speed }) => {
  chain = chain.then(async () => {
    try {
      const { audio, sampling_rate } = await tts.generate(text, { voice, speed });
      process.send({ id, audio: wav(audio, sampling_rate).toString('base64') });
    } catch (err) { process.send({ id, error: String(err?.message ?? err) }); }
  });
});
process.on('disconnect', () => process.exit(0));
