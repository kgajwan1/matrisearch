import { expect, test, describe, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { JEEVANSATHI_SHARE_PROFILE_CLIP_JS, JEEVANSATHI_SHARE_PROFILE_TEXT_JS, MatchmakerSkipLink, captureJeevansathiShareProfile, isJeevansathiShareProfilePage, matchmakerScreenshotScale, runMatchmakerCrawl, type MatchmakerCrawlDeps, sendMatchmakerRequest } from './matchmaker-browser.js';

const profileSnapshot = () => ({ id: 'TEST1234', text: 'Visible profile text '.repeat(20), x: 400, y: 100, width: 500, height: 2000 });

test('limits screenshot physical dimensions on high-density displays', () => {
  const scale = matchmakerScreenshotScale(578, 8500, 2, 2);
  expect(scale * 8500 * 2).toBeLessThanOrEqual(16000);
  expect(matchmakerScreenshotScale(578, 5000, 2, 1)).toBe(1);
  expect(() => matchmakerScreenshotScale(0, 5000, 2, 1)).toThrow();
});

test('clips the candidate column and refuses a page-wide container', () => {
  type Box = { left: number; top: number; width: number; height: number };
  type Node = { textContent: string; innerText: string; children: Node[]; parentElement: Node | null; getBoundingClientRect: () => Box; contains: (other: Node) => boolean };
  const node = (textContent: string, box: Box, children: Node[] = []): Node => {
    const result: Node = { textContent, innerText: textContent, children, parentElement: null, getBoundingClientRect: () => box, contains: (other) => result === other || children.some((child) => child.contains(other)) };
    children.forEach((child) => { child.parentElement = result; });
    return result;
  };
  const id = node('ID - EXAMPLE1', { left: 430, top: 200, width: 100, height: 20 });
  const end = node('Who is she looking for...', { left: 430, top: 1500, width: 200, height: 20 });
  const box = { left: 400, top: 100, width: 500, height: 2000 };
  const column = node('Visible profile text', box, [id, end]);
  const body = node('', { left: 0, top: 0, width: 1300, height: 2200 }, [column]);
  const context = { document: { body, querySelectorAll: () => [body, column, id, end] }, innerWidth: 1300, scrollX: 0, scrollY: 0, window: { devicePixelRatio: 2 } };
  expect(runInNewContext(JEEVANSATHI_SHARE_PROFILE_CLIP_JS, context)).toEqual({ x: 400, y: 100, width: 500, height: 2000, scale: 1 });
  expect(runInNewContext(JEEVANSATHI_SHARE_PROFILE_TEXT_JS, context)).toEqual({ id: 'EXAMPLE1', text: 'Visible profile text', x: 400, y: 100, width: 500, height: 2000 });
  box.width = 1300;
  expect(runInNewContext(JEEVANSATHI_SHARE_PROFILE_CLIP_JS, context)).toBeNull();
});

test('recognizes the share-page redirect only for the same username', () => {
  const share = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  expect(isJeevansathiShareProfilePage(share, 'https://www.jeevansathi.com/profile-detail/profileSharing?username=TEST1234')).toBe(true);
  expect(isJeevansathiShareProfilePage(share, 'https://www.jeevansathi.com/profile-detail/profileSharing?username=OTHER123')).toBe(false);
  expect(isJeevansathiShareProfilePage(share, 'https://www.jeevansathi.com/activity/declined?username=TEST1234')).toBe(false);
  expect(isJeevansathiShareProfilePage(share, 'https://evil.example/profile-detail/profileSharing?username=TEST1234')).toBe(false);
});

test('captures only the requested share link and rejects a changed page', async () => {
  const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  let current = 'https://www.jeevansathi.com/profile-detail/profileSharing?username=TEST1234&tracking=1';
  const webContents = {
    getURL: () => current,
    isDestroyed: () => false,
    isLoading: () => false,
    capturePage: async () => ({ toPNG: () => new Uint8Array([1, 2, 3]) }),
  };
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => {}, async () => profileSnapshot()))
    .resolves.toEqual({ image: new Uint8Array([1, 2, 3]), profileText: profileSnapshot().text });
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => { current = 'https://www.jeevansathi.com/login'; }, async () => profileSnapshot()))
    .rejects.toThrow('page changed');
});

test('does not capture a blocked share page or one redirected to a different profile', async () => {
  const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  let current = shareUrl;
  let captures = 0;
  const webContents = {
    getURL: () => current,
    isDestroyed: () => false,
    isLoading: () => false,
    capturePage: async () => { captures++; return { toPNG: () => new Uint8Array([1]) }; },
  };
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => { throw new Error('Login required'); }, async () => profileSnapshot())).rejects.toThrow('Login required');
  current = 'https://www.jeevansathi.com/e/a10/50/?username=OTHER123';
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => {}, async () => profileSnapshot())).rejects.toThrow('requested profile');
  expect(captures).toBe(0);
});

test('rejects a share page that changes while the screenshot is being captured', async () => {
  const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  let current = shareUrl;
  const webContents = {
    getURL: () => current,
    isDestroyed: () => false,
    isLoading: () => false,
    capturePage: async () => {
      current = 'https://www.jeevansathi.com/e/a10/50/?username=OTHER123';
      return { toPNG: () => new Uint8Array([1]) };
    },
  };
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => {}, async () => profileSnapshot())).rejects.toThrow('page changed');
});

test.each(['text', 'id', 'geometry'] as const)('refuses an import when profile %s changes during capture', async (changed) => {
  const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  const webContents = { getURL: () => shareUrl, isDestroyed: () => false, isLoading: () => false, capturePage: async () => ({ toPNG: () => new Uint8Array([1]) }) };
  let reads = 0;
  const readProfile = async () => {
    const snapshot = profileSnapshot();
    if (++reads > 1) {
      if (changed === 'text') snapshot.text += ' changed';
      if (changed === 'id') snapshot.id = 'OTHER123';
      if (changed === 'geometry') snapshot.height += 1;
    }
    return snapshot;
  };
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => {}, readProfile)).rejects.toThrow('profile changed');
});

test('refuses an unidentified or incomplete profile before taking a screenshot', async () => {
  const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';
  let captures = 0;
  const webContents = { getURL: () => shareUrl, isDestroyed: () => false, isLoading: () => false, capturePage: async () => { captures++; return { toPNG: () => new Uint8Array([1]) }; } };
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => {}, async () => null)).rejects.toThrow('could not be isolated');
  await expect(captureJeevansathiShareProfile(webContents, shareUrl, async () => {}, async () => {}, async () => ({ ...profileSnapshot(), text: 'Loading' }))).rejects.toThrow('could not be isolated');
  expect(captures).toBe(0);
});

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

describe('send request', () => {
  function fakePage(initial: string[], afterClick: string[] = initial) {
    let labels = initial;
    const clicks: string[] = [];
    const run = async (script: string) => {
      const elements = labels.map((textContent) => ({
        textContent, children: [],
        getBoundingClientRect: () => ({ width: 10, height: 10 }),
        click: () => { clicks.push(textContent); labels = afterClick; },
      }));
      return new Function('document', 'getComputedStyle', `return ${script}`)(
        { querySelectorAll: () => elements }, () => ({ visibility: 'visible' }));
    };
    return { clicks, page: { onProfile: async () => true, run } };
  }
  const noSleep = async () => {};

  it('clicks Interest once, never Super Interest, and confirms', async () => {
    const { page, clicks } = fakePage(['Interest', 'Super Interest'], ['Interest Sent']);
    await expect(sendMatchmakerRequest('jeevansathi', page, noSleep)).resolves.toBe('sent');
    expect(clicks).toEqual(['Interest']);
  });

  it('does not click when already sent, unpaid or ambiguous', async () => {
    for (const [labels, result] of [
      [['Cancel Interest'], 'already-sent'],
      [['Upgrade To Connect'], 'upgrade-required'],
      [['Connect Now', 'Connect Now'], 'not-found'],
    ] as const) {
      const { page, clicks } = fakePage([...labels]);
      await expect(sendMatchmakerRequest(result === 'already-sent' ? 'jeevansathi' : 'shaadi', page, noSleep)).resolves.toBe(result);
      expect(clicks).toEqual([]);
    }
  });

  it('reports an unconfirmed click without clicking again', async () => {
    const { page, clicks } = fakePage(['Connect Now']);
    await expect(sendMatchmakerRequest('shaadi', page, noSleep)).resolves.toBe('unconfirmed');
    expect(clicks).toEqual(['Connect Now']);
  });
});
