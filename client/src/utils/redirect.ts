/**
 * Where to go after signing in. Only paths on this site are followed: `//evil.example` and
 * `/\evil.example` are treated by browsers as other sites, so they fall back to the match list.
 */
export const safeNext = (next: string | null) => (next && /^\/(?![/\\])/.test(next) ? next : '/matches');
