import { api } from './api';

export const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export async function registerWorker() { if ('serviceWorker' in navigator) await navigator.serviceWorker.register('/sw.js').catch(() => undefined); }
const bytes = (b64: string) => Uint8Array.from(atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const registration = async () => (await navigator.serviceWorker.getRegistration()) ?? null;

export async function pushEnabled() { return pushSupported && Notification.permission === 'granted' && !!(await (await registration())?.pushManager.getSubscription()); }

/** Asks for permission only as a direct result of the user pressing the button. */
export async function enablePush() {
  if (!pushSupported) throw new Error('This browser does not support push notifications.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser settings.');
  const { vapidPublicKey } = await api.config();
  const reg = await registration();
  if (!vapidPublicKey || !reg) throw new Error('Notifications are not available right now.');
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(vapidPublicKey) }).catch(() => { throw new Error('Your browser could not reach its push service.'); });
  await api.pushSubscribe(sub.toJSON());
}
export async function disablePush() {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint).catch(() => undefined);
  await sub.unsubscribe();
}
