// 2026-12-24: picks which image files to save as a candidate's photos. A
// profile page exposes several renditions of each photo (…_450X600.webp, …_120X120.webp,
// and `_blur` variants when the viewer's plan hides photos); we keep one per
// photo, the largest, and remember when it is a blurred placeholder.

export interface MatchmakerPhotoVariant {
  url: string;
  width: number;
  height: number;
  blurred: boolean;
  extension: 'webp' | 'jpg' | 'png';
}

const VARIANT = /^(.*)_(\d{2,4})X(\d{2,4})(_blur)?\.(webp|jpe?g|png)$/i;

export function matchmakerPhotoVariant(rawUrl: string): { key: string; variant: MatchmakerPhotoVariant } | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  const match = VARIANT.exec(url.pathname);
  if (!match) return null;
  const extension = match[5].toLowerCase() === 'png' ? 'png' : match[5].toLowerCase() === 'webp' ? 'webp' : 'jpg';
  return {
    key: `${url.hostname}${match[1]}`,
    variant: { url: url.href, width: Number(match[2]), height: Number(match[3]), blurred: Boolean(match[4]), extension },
  };
}

// Keeps the first-seen order of photos (the gallery order), the largest
// rendition of each, and only images belonging to this profile.
export function pickMatchmakerPhotos(urls: string[], profileId: string, limit = 12): MatchmakerPhotoVariant[] {
  const best = new Map<string, MatchmakerPhotoVariant>();
  for (const raw of urls) {
    if (!raw.includes(`/${profileId}-`)) continue;
    const parsed = matchmakerPhotoVariant(raw);
    if (!parsed) continue;
    const current = best.get(parsed.key);
    const area = parsed.variant.width * parsed.variant.height;
    if (!current || area > current.width * current.height) best.set(parsed.key, parsed.variant);
  }
  return Array.from(best.values()).slice(0, limit);
}
