import { describe, expect, it } from 'vitest';
import { captureMatchmakerProfileScreenshot } from './matchmaker-browser.js';
import { matchmakerSourceFromProfileUrl } from './matchmaker.js';

describe('Matchmaker profile source detection', () => {
  it('recognizes Jeevansathi profile URLs and preserves the reference', () => {
    expect(matchmakerSourceFromProfileUrl('https://www.jeevansathi.com/profile/matrimonial-123'))
      .toEqual({
        kind: 'jeevansathi',
        label: 'Jeevansathi profile screenshot',
        reference: 'https://www.jeevansathi.com/profile/matrimonial-123',
      });
  });

  it('recognizes Shaadi profile IDs in the URL', () => {
    expect(matchmakerSourceFromProfileUrl('https://www.shaadi.com/profile?profileid=abc'))
      .toMatchObject({ kind: 'shaadi', label: 'Shaadi.com profile screenshot' });
  });

  it('recognizes Jeevansathi profile URLs without a /profile path segment', () => {
    expect(matchmakerSourceFromProfileUrl('https://www.jeevansathi.com/matrimonial-matrimony-123'))
      .toMatchObject({ kind: 'jeevansathi', label: 'Jeevansathi profile screenshot' });
  });

  it.each([
    'https://www.jeevansathi.com/login',
    'https://www.jeevansathi.com/profile/search.php',
    'https://www.shaadi.com/',
    'https://www.shaadi.com/profile/search.php',
    'https://www.shaadi.com/profile/my-shaadi',
    'https://jeevansathi.com.example.org/profile/123',
    'http://www.shaadi.com/profile/123',
    'not a URL',
  ])('does not recognize non-profile or unsupported URL %s', (url) => {
    expect(matchmakerSourceFromProfileUrl(url)).toBeNull();
  });
});

describe('Matchmaker profile screenshot capture', () => {
  it('waits for the profile page, captures its screenshot, and returns its source URL', async () => {
    const image = new Uint8Array([1, 2, 3]);
    let pageWaited = false;
    let captured = false;
    const result = await captureMatchmakerProfileScreenshot({
      getURL: () => 'https://www.shaadi.com/profile?profileid=abc',
      isDestroyed: () => false,
      isLoading: () => false,
      capturePage: async () => {
        captured = true;
        return { toPNG: () => image };
      },
    }, async () => { pageWaited = true; });

    expect(pageWaited).toBe(true);
    expect(captured).toBe(true);
    expect(result).toEqual({ url: 'https://www.shaadi.com/profile?profileid=abc', image });
  });

  it('refuses unsupported pages before taking a screenshot', async () => {
    let captured = false;
    await expect(captureMatchmakerProfileScreenshot({
      getURL: () => 'https://www.shaadi.com/profile/search.php',
      isDestroyed: () => false,
      isLoading: () => false,
      capturePage: async () => {
        captured = true;
        return { toPNG: () => new Uint8Array([1]) };
      },
    }, async () => undefined)).rejects.toThrow(/limited to profile pages/);
    expect(captured).toBe(false);
  });

  it('does not import a screenshot if the tab navigates during capture', async () => {
    let url = 'https://www.jeevansathi.com/profile/matrimonial-123';
    await expect(captureMatchmakerProfileScreenshot({
      getURL: () => url,
      isDestroyed: () => false,
      isLoading: () => false,
      capturePage: async () => {
        url = 'https://www.jeevansathi.com/';
        return { toPNG: () => new Uint8Array([1]) };
      },
    }, async () => undefined)).rejects.toThrow(/page changed during capture/);
  });
});
