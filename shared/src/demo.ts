/**
 * Shared test logins. The server creates them only in demo mode (DEMO_MODE, on by default), and
 * the sign-in page lists them then, so a testing team can sign in at once. They are public, so
 * their password, name and sessions cannot be changed through the app.
 */
export const DEMO_ACCOUNTS = [
  { role: 'FAN', name: 'Demo Fan', email: 'demo.fan@example.com', password: 'DemoFan2026' },
  { role: 'ADMIN', name: 'Demo Admin', email: 'demo.admin@example.com', password: 'DemoAdmin2026' },
] as const;

export const isDemoAccount = (email: string) => DEMO_ACCOUNTS.some((a) => a.email === email.trim().toLowerCase());
