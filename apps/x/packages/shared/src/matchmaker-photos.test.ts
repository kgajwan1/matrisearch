import { describe, expect, it } from 'vitest';
import { pickMatchmakerPhotos } from './matchmaker-photos.js';

const id = 'KSHg8266612';
const base = 'https://img3.shaadi.com/2026/08/13';

describe('pickMatchmakerPhotos', () => {
  it('keeps the largest rendition of each photo, in gallery order', () => {
    const picked = pickMatchmakerPhotos([
      `${base}/${id}-111aaa_120X120.webp`,
      `${base}/${id}-111aaa_450X600.webp`,
      `${base}/${id}-222bbb_120X120.webp`,
      `${base}/${id}-222bbb_450X600.webp`,
    ], id);
    expect(picked.map((p) => p.url)).toEqual([`${base}/${id}-111aaa_450X600.webp`, `${base}/${id}-222bbb_450X600.webp`]);
    expect(picked[0]).toMatchObject({ width: 450, height: 600, blurred: false, extension: 'webp' });
  });

  it('flags blurred placeholders', () => {
    const [photo] = pickMatchmakerPhotos([`${base}/${id}-111aaa_450X600_blur.webp`], id);
    expect(photo.blurred).toBe(true);
  });

  it('ignores other people, non-https and non-photo urls', () => {
    expect(pickMatchmakerPhotos([
      `${base}/OTHER12345-111aaa_450X600.webp`,
      `http://img3.shaadi.com/2026/08/13/${id}-111aaa_450X600.webp`,
      `${base}/${id}-badge.svg`,
      'not a url',
    ], id)).toEqual([]);
  });

  it('respects the limit', () => {
    const urls = Array.from({ length: 20 }, (_, i) => `${base}/${id}-p${i}_450X600.webp`);
    expect(pickMatchmakerPhotos(urls, id, 5)).toHaveLength(5);
  });
});
