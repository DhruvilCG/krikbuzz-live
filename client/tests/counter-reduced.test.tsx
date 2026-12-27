// @vitest-environment happy-dom
/** The score counter for a viewer who asked for reduced motion: framer-motion reads this once per page, so it is set before anything loads. */
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { Counter } = await import('../src/components/ui');

it('reduced motion: every change is shown at once, with no frames to wait for', async () => {
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Counter value={5} />));
  for (const v of [97, 101, 99]) {
    await act(async () => root.render(<Counter value={v} />));
    expect([host.querySelector('[aria-hidden]')!.textContent, host.querySelector('.sr-only')!.textContent]).toEqual([String(v), String(v)]);
  }
  expect(raf).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
