import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import type { MatchStatus, MatchSummary } from '@krikbuzz/shared';
import { MatchCard, matchLine } from '../src/components/MatchCard';
import { StatusBadge } from '../src/components/ui';
import { defaultStart, startTimeError, toLocalInput, venueError } from '../src/utils/schedule';

const team = (id: string, name: string, short: string) => ({ id, name, short, city: name.split(' ')[0], primary: '#123456', secondary: '#abcdef' });
const base: MatchSummary = {
  id: 'm-42', title: 'MUM vs CHE', venue: 'Wankhede Ground', status: 'UPCOMING', isDemo: false,
  home: team('t1', 'Mumbai Mariners', 'MUM'), away: team('t2', 'Chennai Chargers', 'CHE'),
  oversLimit: 20, intervalMs: 10_000, preset: 'BALANCED', scheduledAt: '2027-01-05T14:30:00.000Z', startedAt: null, completedAt: null,
  tossText: null, lastSeq: 0, state: null, result: null, winnerTeamId: null,
};
const card = (m: Partial<MatchSummary>) => renderToStaticMarkup(<MemoryRouter><MatchCard match={{ ...base, ...m }} /></MemoryRouter>);
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('match card', () => {
  it('shows both teams, format, venue and start time, and links to that match', () => {
    const html = card({});
    expect(html).toContain('href="/matches/m-42"');
    for (const s of ['Mumbai Mariners', 'Chennai Chargers', '20 overs, Wankhede Ground', 'Upcoming']) expect(text(html)).toContain(s);
    expect(text(html)).toContain(matchLine(base));
  });
  it.each([['UPCOMING', 'Upcoming'], ['LIVE', 'Live'], ['PAUSED', 'Paused'], ['COMPLETED', 'Result'], ['ABANDONED', 'Abandoned']] as [MatchStatus, string][])('%s is labelled "%s"', (status, label) => {
    expect(text(renderToStaticMarkup(<StatusBadge status={status} />)).trim()).toBe(label);
    expect(text(card({ status, ...(status === 'COMPLETED' && { result: 'Mumbai Mariners won by 4 wickets', winnerTeamId: 't1' }) }))).toContain(label);
  });
  it('a completed match shows its result; a live one its progress', () => {
    expect(text(card({ status: 'COMPLETED', result: 'Mumbai Mariners won by 4 wickets', winnerTeamId: 't1' }))).toContain('Mumbai Mariners won by 4 wickets');
    expect(card({ status: 'LIVE' })).toContain('role="progressbar"');
    expect(card({ status: 'UPCOMING' })).not.toContain('role="progressbar"');
  });
});

describe('start time and venue checks (same rules as the server)', () => {
  const now = new Date(2026, 11, 26, 10, 2).getTime();
  it('defaults a new match to an hour ahead, on the next 5 minutes, in local time', () => {
    expect(defaultStart(now)).toBe('2026-12-26T11:05');
    expect(toLocalInput(new Date(2027, 0, 3, 9, 7))).toBe('2027-01-03T09:07');
  });
  it.each([
    ['', 'Enter a valid date and time.'], ['garbage', 'Enter a valid date and time.'],
    ['2026-12-26T09:00', 'The start time is in the past. Choose a later time.'], ['2028-06-01T10:00', 'Schedule matches at most a year ahead.'],
    ['2026-12-26T09:59', null], ['2026-12-27T18:00', null],
  ])('%s → %s', (value, error) => { expect(startTimeError(value, now)).toBe(error); });
  it('venue is optional on a new match and required when editing', () => {
    expect([venueError('', false), venueError('', true), venueError('X', false), venueError('Eden Ground', true), venueError('x'.repeat(81), false)])
      .toEqual([null, 'Enter a venue.', 'The venue must be 2 to 80 characters.', null, 'The venue must be 2 to 80 characters.']);
  });
});
