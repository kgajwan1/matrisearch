import { expect, test } from 'vitest';
import { MatchmakerSkipLink, runMatchmakerCrawl, type MatchmakerCrawlDeps } from './matchmaker-browser.js';

const profile = (n: number) => `https://www.shaadi.com/profile/abc${n}`;

function deps(over: Partial<MatchmakerCrawlDeps> = {}): MatchmakerCrawlDeps {
  let current = '';
  return {
    collectLinks: async () => [profile(1), profile(2), profile(2), 'https://www.shaadi.com/search', profile(3)],
    open: async (url) => { current = url; },
    isBlocked: async () => false,
    capture: async () => ({ url: current, image: new Uint8Array([1]) }),
    alreadySaved: () => false,
    save: async (url) => url,
    pause: async () => {},
    isCancelled: () => false,
    ...over,
  };
}

test('crawl saves each unique profile link and ignores non-profile links', async () => {
  const r = await runMatchmakerCrawl(deps(), 25);
  expect(r.saved).toEqual([profile(1), profile(2), profile(3)]);
  expect(r.stoppedBecause).toBe('finished');
});

test('crawl skips saved profiles and honours the cap', async () => {
  const r = await runMatchmakerCrawl(deps({ alreadySaved: (u) => u === profile(1) }), 1);
  expect(r.saved).toEqual([profile(2)]);
  expect(r.skipped).toBe(1);
  expect(r.stoppedBecause).toBe('cap');
});

test('crawl stops at a verification page without capturing it', async () => {
  const r = await runMatchmakerCrawl(deps({ isBlocked: async () => true }), 25);
  expect(r.saved.length).toBe(0);
  expect(r.stoppedBecause).toBe('blocked');
});

test('crawl stops when cancelled or when a capture fails', async () => {
  expect((await runMatchmakerCrawl(deps({ isCancelled: () => true }), 25)).stoppedBecause).toBe('cancelled');
  const r = await runMatchmakerCrawl(deps({ capture: async () => { throw new Error('redirected to login'); } }), 25);
  expect(r.stoppedBecause).toBe('error');
  expect(r.message).toBe('redirected to login');
});

test('crawl skips a link the site redirected elsewhere and keeps going', async () => {
  const r = await runMatchmakerCrawl(deps({ capture: async (link) => (link === profile(2) ? null : { url: link, image: new Uint8Array([1]) }) }), 25);
  expect(r.saved).toEqual([profile(1), profile(3)]);
  expect(r.skipped).toBe(1);
});

test('crawl skips a link whose page never rendered and keeps going', async () => {
  const r = await runMatchmakerCrawl(deps({ open: async (u) => { if (u === profile(1)) throw new MatchmakerSkipLink('not ready'); } }), 25);
  expect(r.skipped).toBe(1);
  expect(r.saved.length).toBe(2);
});
