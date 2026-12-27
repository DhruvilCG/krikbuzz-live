import { create } from 'zustand';
import { api, ApiError, setApiToken, setUnauthorizedHandler, type Session, type User } from '../services/api';

const KEY = 'krikbuzz.session';
const read = (): Session | null => { try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; } };
const saved = read();
setApiToken(saved?.token ?? null);

interface AuthState {
  user: User | null; token: string | null; expired: boolean;
  /** The server has confirmed this session (and its role) since the page loaded. */
  verified: boolean;
  /** A greeting to show once, after signing in or up. */
  welcome: string | null;
  accept: (s: Session, welcome?: string) => void; logout: (expired?: boolean) => void; verify: () => Promise<void>; dismissWelcome: () => void;
}

export const useAuth = create<AuthState>((set, get) => ({
  user: saved?.user ?? null, token: saved?.token ?? null, expired: false, verified: false, welcome: null,
  // A session the server has just issued is verified by definition.
  accept: (s, welcome) => { localStorage.setItem(KEY, JSON.stringify(s)); setApiToken(s.token); set({ ...s, expired: false, verified: true, ...(welcome !== undefined && { welcome }) }); },
  logout: (expired = false) => { localStorage.removeItem(KEY); setApiToken(null); set({ user: null, token: null, expired, verified: false, welcome: null }); },
  dismissWelcome: () => set({ welcome: null }),
  /** Refreshes the stored profile. Only an explicit rejection signs the user out, not an outage. */
  verify: async () => {
    const { token } = get();
    if (!token) return;
    try {
      // The stored user (and role) is only a cache: the server's answer replaces it.
      const { user } = await api.me();
      if (get().token === token) get().accept({ token, user });
    } catch (e) {
      // A rejected token was already signed out by the 401 handler. During an outage the
      // session is kept, but not marked verified, so admin pages keep waiting.
      if (!(e instanceof ApiError)) console.warn('Could not verify the session', e);
    }
  },
}));
setUnauthorizedHandler(() => useAuth.getState().logout(true));
// Keep several tabs in agreement about who is signed in.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  const s = read();
  setApiToken(s?.token ?? null);
  useAuth.setState({ user: s?.user ?? null, token: s?.token ?? null, verified: false });
  if (s) void useAuth.getState().verify();
});
