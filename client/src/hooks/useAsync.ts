import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from '../services/api';

/** Loads data on mount and when `deps` change. Keeps old data visible while refreshing. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, set] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const run = useRef(0);
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(async () => {
    const id = ++run.current;
    set((s) => ({ ...s, loading: true }));
    try {
      const data = await latest.current();
      if (id === run.current) set({ data, error: null, loading: false });
    } catch (e) {
      if (id === run.current) set((s) => ({ ...s, error: errorText(e), loading: false }));
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void reload(); return () => { run.current++; }; }, deps);
  return { ...state, reload };
}
export function useInterval(fn: () => void, ms: number) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) latest.current(); }, ms);
    return () => clearInterval(id);
  }, [ms]);
}
export function useTitle(title: string) { useEffect(() => { document.title = title ? `${title} | Krikbuzz Live` : 'Krikbuzz Live'; }, [title]); }
