import { create } from 'zustand';
import { api, type Follows } from '../services/api';
import { useAuth } from './auth';

interface FollowStore extends Follows { loaded: boolean; load: () => Promise<void>; toggle: (kind: 'MATCH' | 'TEAM', id: string) => Promise<boolean> }

export const useFollows = create<FollowStore>((set, get) => ({
  matches: [], teams: [], loaded: false,
  load: async () => {
    if (!useAuth.getState().user) return set({ matches: [], teams: [], loaded: false });
    try { set({ ...(await api.follows()), loaded: true }); } catch { /* Buttons show "not following" until it loads. */ }
  },
  /** Optimistic: the button flips at once, and flips back if the server says no. */
  toggle: async (kind, id) => {
    const key = kind === 'MATCH' ? 'matches' : 'teams';
    const on = !get()[key].includes(id);
    set({ [key]: on ? [...get()[key], id] : get()[key].filter((x) => x !== id) } as Partial<FollowStore>);
    try { set(await api.follow(kind, id, on)); } catch (e) { set({ [key]: on ? get()[key].filter((x) => x !== id) : [...get()[key], id] } as Partial<FollowStore>); throw e; }
    return on;
  },
}));
useAuth.subscribe((s, prev) => { if (s.user?.id !== prev.user?.id) void useFollows.getState().load(); });
void useFollows.getState().load();
