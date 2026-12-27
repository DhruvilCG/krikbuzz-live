import * as THREE from 'three';

export function canvasTexture(width: number, height: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  draw(canvas.getContext('2d')!);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const noise = (c: CanvasRenderingContext2D, w: number, h: number, n: number, colors: string[], size: number) => {
  for (let i = 0; i < n; i++) { c.fillStyle = colors[i % colors.length]; c.fillRect(Math.random() * w, Math.random() * h, size, size * (1 + Math.random() * 2)); }
};

/** Outfield with mowing bands and a lighter inner circle. */
export const grassTexture = () => canvasTexture(1024, 1024, (c) => {
  const bands = 18;
  for (let i = 0; i < bands; i++) { c.fillStyle = i % 2 ? '#2f7d38' : '#37913f'; c.fillRect(0, (i * 1024) / bands, 1024, 1024 / bands + 1); }
  c.globalAlpha = 0.16;
  noise(c, 1024, 1024, 26000, ['#1f5c28', '#4fae52', '#2b7033'], 1.6);
  c.globalAlpha = 1;
  // 30-yard circle. The plane is 150 m across.
  c.strokeStyle = 'rgba(255,255,255,.65)'; c.lineWidth = 2; c.setLineDash([9, 13]);
  c.beginPath(); c.arc(512, 512, (27.4 / 150) * 1024, 0, Math.PI * 2); c.stroke();
});

export const pitchTexture = () => canvasTexture(256, 1024, (c) => {
  const g = c.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, '#a88f5d'); g.addColorStop(0.5, '#cdb384'); g.addColorStop(1, '#a88f5d');
  c.fillStyle = g; c.fillRect(0, 0, 256, 1024);
  c.globalAlpha = 0.22; noise(c, 256, 1024, 5200, ['#8d744a', '#e0c999', '#9a8254'], 2.4);
  c.globalAlpha = 0.3; c.fillStyle = '#7d6741';
  for (const y of [150, 874]) { c.beginPath(); c.ellipse(118, y, 26, 62, 0, 0, Math.PI * 2); c.fill(); }
  c.globalAlpha = 1;
});

/** Perimeter boards: platform and team branding only. */
export const boardTexture = (home: { name: string; primary: string }, away: { name: string; primary: string }) => canvasTexture(4096, 96, (c) => {
  const panels = [['KRIKBUZZ LIVE', '#0b1626', '#c6f432'], [home.name.toUpperCase(), home.primary, '#ffffff'], ['SIMULATED MATCH', '#0e2a22', '#5ff0bd'], [away.name.toUpperCase(), away.primary, '#ffffff']];
  const w = 4096 / 8;
  for (let i = 0; i < 8; i++) {
    const [text, bg, fg] = panels[i % 4];
    c.fillStyle = bg; c.fillRect(i * w, 0, w - 4, 96);
    c.fillStyle = fg; c.font = '800 46px "Archivo Variable", sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = 'rgba(0,0,0,.35)'; c.shadowBlur = 6; c.fillText(text, i * w + w / 2, 50, w - 36); c.shadowBlur = 0;
  }
});

export const glowTexture = () => canvasTexture(128, 128, (c) => {
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(0.25, 'rgba(225,238,255,.35)'); g.addColorStop(1, 'rgba(200,220,255,0)');
  c.fillStyle = g; c.fillRect(0, 0, 128, 128);
});
