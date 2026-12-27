/**
 * Spoken commentary: one voice at a time, in delivery order, never blocking anything else.
 *
 * Server clips play through a Web Audio gain node, so volume and mute act at once, on every
 * device. The browser speech engine fixes its volume when a sentence starts; there, a change
 * restarts the sentence from the current word.
 */
import { create } from 'zustand';
import type { Line } from '../store/match';
import { api } from './api';

type Status = 'idle' | 'loading' | 'speaking' | 'error';
interface AudioStore { enabled: boolean; muted: boolean; volume: number; status: Status; error: string | null; speakingSeq: number | null; mode: 'server' | 'browser' }
const PREF = 'krikbuzz.audio';
const saved = (() => { try { return Number(JSON.parse(localStorage.getItem(PREF) ?? '{}').volume); } catch { return NaN; } })();

/** Sound always starts disabled: browsers refuse audio before a click, and so would most people. */
export const useAudio = create<AudioStore>(() => ({ enabled: false, muted: false, volume: saved > 0 && saved <= 1 ? saved : 0.8, status: 'idle', error: null, speakingSeq: null, mode: 'browser' }));

let context: AudioContext | null = null;
let gain: GainNode | null = null;
/** Perceived loudness is roughly the square of the gain, so the slider feels even. */
const level = () => { const { volume, muted } = useAudio.getState(); return muted ? 0 : volume * volume; };
function output(): [AudioContext, GainNode] {
  if (!context || !gain) {
    context = new AudioContext();
    gain = context.createGain();
    gain.connect(context.destination);
    gain.gain.value = level();
  }
  if (context.state === 'suspended') void context.resume();
  return [context, gain];
}
let restart: (() => void) | null = null;
let restartTimer: ReturnType<typeof setTimeout> | undefined;
function applyVolume() {
  if (context && gain) gain.gain.setTargetAtTime(level(), context.currentTime, 0.015);
  clearTimeout(restartTimer);
  if (restart) restartTimer = setTimeout(() => restart?.(), 180); // Wait for the slider to settle.
}

interface Job { key: string; parts: string[]; speakers: (0 | 1)[]; skippable: boolean[]; fetch: (part: number) => Promise<Blob> }
let queue: Job[] = [];
let busy = false;
let cancel: (() => void) | null = null;
const MAX_WAITING = 1;

const clips = new Map<string, Promise<Blob>>();
function cached(key: string, load: () => Promise<Blob>): Promise<Blob> {
  let c = clips.get(key);
  if (!c) {
    c = load();
    c.catch(() => undefined);
    clips.set(key, c);
    if (clips.size > 12) clips.delete(clips.keys().next().value!);
  }
  return c;
}
const parts = (line: Line) => line.text.split('\n');
const ballJob = (matchId: string, line: Line): Job => ({
  key: `${matchId}:${line.seq}`, parts: parts(line),
  speakers: parts(line).map((_, i) => ((line.extra?.roles?.[i] ?? (i % 2 ? 'joker' : 'lead')) === 'joker' ? 1 : 0)),
  // Only a real joke may be skipped; fan questions and answers come after it.
  skippable: parts(line).map((_, i, all) => i === 1 && all.length - (line.extra?.fans?.length ?? 0) * 2 === 2),
  fetch: (i) => cached(`${matchId}:${line.seq}:${i}`, () => api.audio(matchId, line.seq, i)) });
const ready = () => { const s = useAudio.getState(); return s.enabled && !s.muted && !document.hidden; };

/** Fetches speech as soon as a line exists, so it is ready when the ball is revealed. */
export function prepare(matchId: string, line: Line) {
  if (ready() && useAudio.getState().mode === 'server') { const job = ballJob(matchId, line); job.parts.forEach((_, i) => void job.fetch(i).catch(() => undefined)); }
}

export function setVolume(volume: number) {
  useAudio.setState({ volume, muted: volume === 0 });
  if (volume > 0) localStorage.setItem(PREF, JSON.stringify({ volume }));
  applyVolume();
}
export function setMuted(muted: boolean) {
  const { volume } = useAudio.getState();
  useAudio.setState({ muted, volume: !muted && volume === 0 ? 0.5 : volume });
  applyVolume();
}
export function setEnabled(enabled: boolean) {
  useAudio.setState({ enabled, error: null, status: 'idle', muted: false });
  if (!enabled) return stopAudio();
  // Unlocks both engines inside the click, as autoplay rules require.
  output();
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
}
export function stopAudio() { queue = []; cancel?.(); useAudio.setState({ status: 'idle', speakingSeq: null }); }

export function speak(matchId: string, line: Line) {
  if (!ready()) return;
  prepare(matchId, line);
  enqueue(ballJob(matchId, line));
}

/** Line-ups, toss, walk-out, break and result announcements. */
/** Announcements already queued or heard: one delivered twice (a repeat or a re-send) is spoken once. */
const announced = new Set<string>();
export function speakAnnouncement(matchId: string, key: string, lines: string[]) {
  if (!ready() || announced.has(`${matchId}:${key}`)) return;
  announced.add(`${matchId}:${key}`);
  if (announced.size > 200) announced.delete(announced.values().next().value!);
  const job: Job = { key: `${matchId}:${key}`, parts: lines, speakers: lines.map((_, i) => (i % 2 ? 1 : 0)), skippable: lines.map(() => false), fetch: (i) => cached(`${matchId}:${key}:${i}`, () => api.phaseAudio(matchId, i)) };
  if (useAudio.getState().mode === 'server') lines.forEach((_, i) => void job.fetch(i).catch(() => undefined));
  enqueue(job);
}

function enqueue(job: Job) {
  if (queue.some((j) => j.key === job.key)) return;
  queue.push(job);
  // Stay with the live ball: skip waiting lines rather than drifting behind.
  while (queue.length > MAX_WAITING) queue.shift();
  void pump();
}

async function pump() {
  if (busy) return;
  busy = true;
  for (let job = queue.shift(); job; job = queue.shift()) {
    const seq = Number(job.key.split(':')[1]);
    useAudio.setState({ speakingSeq: Number.isFinite(seq) ? seq : null, status: 'loading' });
    try {
      for (let i = 0; i < job.parts.length; i++) {
        // The joke can wait if the next ball already has something to say; fan answers never do.
        if (!useAudio.getState().enabled) break;
        if (job.skippable[i] && queue.length) continue;
        const blob = useAudio.getState().mode === 'server' ? await job.fetch(i).catch(() => null) : null;
        if (blob) await playBlob(blob); else await sayLine(job.parts[i], job.speakers[i]);
      }
      useAudio.setState({ error: null, status: 'idle' });
    } catch (e) {
      useAudio.setState({ status: 'error', error: e instanceof Error ? e.message : 'Audio playback failed.' });
    }
  }
  busy = false;
  useAudio.setState((s) => ({ speakingSeq: null, status: s.status === 'error' ? 'error' : 'idle' }));
}

async function playBlob(blob: Blob): Promise<void> {
  const [ctx, out] = output();
  const buffer = await ctx.decodeAudioData(await blob.arrayBuffer()).catch(() => { throw new Error('This audio clip could not be played.'); });
  if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 500))]);
  if (ctx.state !== 'running') throw new Error('The browser blocked audio. Turn commentary off and on again.');
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(out);
  useAudio.setState({ status: 'speaking' });
  await new Promise<void>((resolve) => {
    source.onended = () => resolve();
    cancel = () => { source.stop(); resolve(); };
    source.start();
  }).finally(() => { cancel = null; source.disconnect(); });
}

/** The most natural installed voices first, and a different one for the second speaker. */
function pickVoice(speaker: 0 | 1): SpeechSynthesisVoice | null {
  const score = (v: SpeechSynthesisVoice) => (/natural|neural/i.test(v.name) ? 8 : /google/i.test(v.name) ? 4 : 0) + (v.lang === 'en-IN' ? 3 : v.lang === 'en-GB' ? 2 : 0);
  const ranked = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en')).sort((a, b) => score(b) - score(a));
  return ranked[speaker] ?? ranked[0] ?? null;
}

export function sayLine(text: string, speaker: 0 | 1 = 0): Promise<void> {
  if (!('speechSynthesis' in window)) return Promise.reject(new Error('This browser has no speech engine.'));
  const excited = speaker === 0 && /!/.test(text);
  return new Promise<void>((resolve, reject) => {
    let from = 0; // Characters already spoken.
    let run = 0;
    let watchdog: ReturnType<typeof setTimeout>;
    const finish = (f: () => void) => { clearTimeout(watchdog); f(); };
    const start = () => {
      const id = ++run;
      const base = from;
      const u = new SpeechSynthesisUtterance(text.slice(base));
      u.voice = pickVoice(speaker);
      u.volume = level(); u.rate = excited ? 1.14 : 1.04; u.pitch = speaker ? 1.15 : excited ? 1.08 : 1;
      clearTimeout(watchdog);
      // Some engines never report the end; keep the queue moving.
      watchdog = setTimeout(() => { run++; speechSynthesis.cancel(); resolve(); }, 4000 + text.length * 110);
      u.onstart = () => { if (id === run) useAudio.setState({ status: 'speaking' }); };
      u.onboundary = (e) => { if (id === run) from = base + e.charIndex; };
      u.onend = () => { if (id === run) finish(resolve); };
      u.onerror = (e) => { if (id === run) finish(() => (e.error === 'interrupted' || e.error === 'canceled' ? resolve() : reject(new Error('Speech is unavailable in this browser.')))); };
      speechSynthesis.speak(u);
    };
    restart = () => { run++; speechSynthesis.cancel(); if (level() > 0) start(); else finish(resolve); };
    cancel = () => { run++; speechSynthesis.cancel(); finish(resolve); };
    start();
  }).finally(() => { cancel = null; restart = null; });
}
