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
