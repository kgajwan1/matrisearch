import { matchmakerSourceFromProfileUrl } from './matchmaker.js';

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
