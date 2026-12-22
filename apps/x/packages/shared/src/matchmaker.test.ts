import { describe, expect, it } from 'vitest';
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
