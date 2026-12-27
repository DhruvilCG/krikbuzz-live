/** Helpers for the start-time field (an <input type="datetime-local">, which works in local time). */
const pad = (n: number) => String(n).padStart(2, '0');

/** A Date as the "YYYY-MM-DDTHH:mm" value of a datetime-local input, in the viewer's time zone. */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The default start for a new match: an hour from now, on the next 5 minutes. */
export function defaultStart(now = Date.now()): string {
  const step = 5 * 60_000;
  return toLocalInput(new Date(Math.ceil((now + 3_600_000) / step) * step));
}

/** Checks a datetime-local value the same way the server does. Returns an error message or null. */
export function startTimeError(value: string, now = Date.now()): string | null {
  const t = new Date(value).getTime();
  if (!value || Number.isNaN(t)) return 'Enter a valid date and time.';
  if (t < now - 5 * 60_000) return 'The start time is in the past. Choose a later time.';
  if (t > now + 366 * 86_400_000) return 'Schedule matches at most a year ahead.';
  return null;
}

/** Venue is optional on a new match (the home city's ground is used); otherwise 2 to 80 characters. */
export function venueError(value: string, required: boolean): string | null {
  const v = value.trim();
  if (!v) return required ? 'Enter a venue.' : null;
  return v.length < 2 || v.length > 80 ? 'The venue must be 2 to 80 characters.' : null;
}
