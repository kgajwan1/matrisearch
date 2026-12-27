import { matchmakerJeevansathiShareIdentity, matchmakerJeevansathiShareReference, matchmakerSourceFromProfileUrl } from './matchmaker.js';

export function isJeevansathiShareProfilePage(shareUrl: string, currentUrl: string): boolean {
  const shareReference = matchmakerJeevansathiShareReference(shareUrl);
  const currentReference = matchmakerJeevansathiShareReference(currentUrl);
  if (!shareReference || !currentReference || matchmakerJeevansathiShareIdentity(shareReference) !== matchmakerJeevansathiShareIdentity(currentReference)) return false;
  const currentPath = new URL(currentReference).pathname;
  return currentPath === new URL(shareReference).pathname || /^\/profile-detail\/profileSharing\/?$/i.test(currentPath);
}

export function matchmakerScreenshotScale(width: number, height: number, devicePixelRatio: number, desiredScale: number): number {
  if (![width, height, devicePixelRatio, desiredScale].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error('Invalid screenshot dimensions or scale.');
  }
  return Math.min(desiredScale, 16000 / (Math.max(width, height) * devicePixelRatio));
}

// 2026-12-27: the shared-profile page places the viewer's own profile and ads
// beside the candidate; capture only an ancestor containing the candidate and
// the final preferences section, and refuse a page-wide ancestor.
const JEEVANSATHI_SHARE_PROFILE_NODE_JS = `(() => {
  const leaves = Array.from(document.querySelectorAll('*')).filter((el) => el.children.length === 0);
  const ids = leaves.filter((el) => /^ID\\s*-\\s*[A-Za-z0-9]+$/i.test((el.textContent || '').trim()))
    .map((el) => ({ el, box: el.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && box.height > 0)
    .sort((a, b) => Math.abs(a.box.left + a.box.width / 2 - innerWidth / 2) - Math.abs(b.box.left + b.box.width / 2 - innerWidth / 2));
  const id = ids[0];
  if (!id || Math.abs(id.box.left + id.box.width / 2 - innerWidth / 2) > innerWidth / 3) return null;
  const endings = leaves.filter((el) => /^who is .{1,24} looking for\\b/i.test((el.textContent || '').trim()));
  for (let node = id.el.parentElement; node && node !== document.body; node = node.parentElement) {
    if (!endings.some((ending) => node.contains(ending))) continue;
    const box = node.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0 || box.width > innerWidth * 0.85) return null;
    return { node, label: id.el };
  }
  return null;
})()`;

export const JEEVANSATHI_SHARE_PROFILE_CLIP_JS = `(() => {
  const found = ${JEEVANSATHI_SHARE_PROFILE_NODE_JS};
  if (!found) return null;
  const box = found.node.getBoundingClientRect();
  return { x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height, scale: 2 / (window.devicePixelRatio || 1) };
})()`;

export const JEEVANSATHI_SHARE_PROFILE_TEXT_JS = `(() => {
  const found = ${JEEVANSATHI_SHARE_PROFILE_NODE_JS};
  if (!found) return null;
  const box = found.node.getBoundingClientRect();
  return { id: found.label.textContent.trim().replace(/^ID\\s*-\\s*/i, ''), text: found.node.innerText,
    x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height };
})()`;

export interface MatchmakerProfileWebContents {
  getURL(): string;
  isDestroyed(): boolean;
  isLoading(): boolean;
  capturePage(): Promise<{ toPNG(): Uint8Array }>;
}

export async function captureMatchmakerProfileScreenshot(
  webContents: MatchmakerProfileWebContents,
  waitForPage: () => Promise<void>,
): Promise<{ url: string; image: Uint8Array }> {
  await waitForPage();
  if (webContents.isDestroyed() || webContents.isLoading()) {
    throw new Error('The profile page is still loading.');
  }

  const url = webContents.getURL();
  if (!matchmakerSourceFromProfileUrl(url)) {
    throw new Error('Automatic capture is limited to profile pages from Jeevansathi and Shaadi.com.');
  }

  const image = await webContents.capturePage();
  if (webContents.isDestroyed() || webContents.getURL() !== url) {
    throw new Error('The browser page changed during capture; nothing was imported.');
  }
  const png = image.toPNG();
  if (png.byteLength === 0 || png.byteLength > 8 * 1024 * 1024) {
    throw new Error('The profile screenshot is empty or too large to process.');
  }
  return { url, image: new Uint8Array(png) };
}

export interface MatchmakerShareProfileSnapshot {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export async function captureJeevansathiShareProfile(
  webContents: MatchmakerProfileWebContents,
  shareUrl: string,
  waitForPage: () => Promise<void>,
  checkPage: () => Promise<void>,
  readProfile: () => Promise<MatchmakerShareProfileSnapshot | null>,
): Promise<{ image: Uint8Array; profileText: string }> {
  const reference = matchmakerJeevansathiShareReference(shareUrl);
  if (!reference) throw new Error('Enter a valid Jeevansathi share link.');
  const checkIdentity = () => {
    if (webContents.isDestroyed() || webContents.isLoading() || !isJeevansathiShareProfilePage(reference, webContents.getURL())) {
      throw new Error('The share link did not open the requested profile, or the page changed. Nothing was imported.');
    }
  };
  await waitForPage();
  checkIdentity();
  await checkPage();
  checkIdentity();
  const before = await readProfile();
  if (!before || !/^[A-Za-z0-9]+$/.test(before.id) || before.text.trim().length < 300
    || ![before.x, before.y, before.width, before.height].every(Number.isFinite)
    || before.width <= 0 || before.height <= 0) {
    throw new Error('The profile text could not be isolated. Nothing was imported.');
  }
  checkIdentity();
  const image = (await webContents.capturePage()).toPNG();
  checkIdentity();
  await checkPage();
  checkIdentity();
  const after = await readProfile();
  checkIdentity();
  if (!after || before.id !== after.id || before.text !== after.text
    || before.x !== after.x || before.y !== after.y || before.width !== after.width || before.height !== after.height) {
    throw new Error('The profile changed during capture. Nothing was imported.');
  }
  if (image.byteLength === 0 || image.byteLength > 8 * 1024 * 1024) throw new Error('The profile screenshot is empty or too large to process.');
  return { image: new Uint8Array(image), profileText: before.text };
}

// 2026-12-24: capture-only crawl of the profiles listed on a results page the
// user opened and logged into themselves. It saves screenshots and nothing
// else: no interests, messages or shortlist actions. Pure logic lives here so
// the stop rules are testable without Electron.
// Throw from a dep to skip just this link (e.g. the page never finished
// rendering) instead of ending the run.
export class MatchmakerSkipLink extends Error {}

export interface MatchmakerCrawlDeps {
  collectLinks(): Promise<string[]>;
  open(url: string): Promise<void>;
  isBlocked(): Promise<boolean>;
  // null means the site sent us to a different page than the link; skip it.
  capture(link: string): Promise<{ url: string; image: Uint8Array } | null>;
  alreadySaved(url: string): boolean;
  save(url: string, image: Uint8Array): Promise<string>;
  pause(): Promise<void>;
  isCancelled(): boolean;
  onProgress?(progress: MatchmakerCrawlProgress): void;
}

export interface MatchmakerCrawlProgress {
  phase: 'collecting' | 'capturing';
  saved: number;
  skipped: number;
  target: number;
}

export interface MatchmakerCrawlResult {
  saved: string[];
  skipped: number;
  stoppedBecause: 'finished' | 'cap' | 'blocked' | 'cancelled' | 'error';
  message?: string;
}

export async function runMatchmakerCrawl(deps: MatchmakerCrawlDeps, cap: number): Promise<MatchmakerCrawlResult> {
  deps.onProgress?.({ phase: 'collecting', saved: 0, skipped: 0, target: cap });
  const links = Array.from(new Set((await deps.collectLinks()).filter((link) => matchmakerSourceFromProfileUrl(link))));
  const result: MatchmakerCrawlResult = { saved: [], skipped: 0, stoppedBecause: 'finished' };
  if (links.length === 0) {
    return { ...result, stoppedBecause: 'error', message: 'No profile links were found on this page. Open a search-results page first.' };
  }
  for (const link of links) {
    if (deps.isCancelled()) return { ...result, stoppedBecause: 'cancelled' };
    if (deps.alreadySaved(link)) { result.skipped += 1; continue; }
    if (result.saved.length >= cap) return { ...result, stoppedBecause: 'cap' };
    try {
      await deps.open(link);
      // A captcha, login wall or rate-limit page ends the run; never retry past it.
      if (await deps.isBlocked()) return { ...result, stoppedBecause: 'blocked', message: 'The site asked for verification or login. Handle it in the browser, then start again.' };
      const captured = await deps.capture(link);
      if (captured) result.saved.push(await deps.save(captured.url, captured.image));
      else result.skipped += 1;
    } catch (error) {
      if (error instanceof MatchmakerSkipLink) {
        result.skipped += 1;
        deps.onProgress?.({ phase: 'capturing', saved: result.saved.length, skipped: result.skipped, target: cap });
        await deps.pause();
        continue;
      }
      return { ...result, stoppedBecause: 'error', message: error instanceof Error ? error.message : String(error) };
    }
    deps.onProgress?.({ phase: 'capturing', saved: result.saved.length, skipped: result.skipped, target: cap });
    if (result.saved.length >= cap) return { ...result, stoppedBecause: 'cap' };
    await deps.pause();
  }
  return result;
}
