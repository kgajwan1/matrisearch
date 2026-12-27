import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { BrowserWindow, Menu, app, WebContentsView, clipboard, desktopCapturer, nativeImage, session, shell, type Session, type WebContents } from 'electron';
import type {
  BrowserPageElement,
  BrowserPageSnapshot,
  BrowserState,
  BrowserTabState,
  DisplayMediaRequest,
  HttpAuthRequest,
} from '@x/shared/dist/browser-control.js';
import { isMatchmakerJeevansathiViewerUrl, matchmakerCanonicalProfileUrl, matchmakerJeevansathiShareReference, matchmakerProfileId, matchmakerSourceFromProfileUrl } from '@x/shared/dist/matchmaker.js';
import { pickMatchmakerPhotos } from '@x/shared/dist/matchmaker-photos.js';
import { JEEVANSATHI_SHARE_PROFILE_CLIP_JS, JEEVANSATHI_SHARE_PROFILE_TEXT_JS, MatchmakerSkipLink, captureJeevansathiShareProfile, captureMatchmakerProfileScreenshot, isJeevansathiShareProfilePage, matchmakerScreenshotScale, runMatchmakerCrawl, type MatchmakerShareProfileSnapshot, sendMatchmakerRequest, type MatchmakerRequestResult } from '@x/shared/dist/matchmaker-browser.js';
import { normalizeNavigationTarget } from './navigation.js';
import { buildBrowserContextMenu } from './context-menu.js';
import {
  buildClickScript,
  buildFocusScript,
  buildReadPageScript,
  buildScrollScript,
  buildTypeScript,
  buildVerifyClickScript,
  normalizeKeyCode,
  type ElementTarget,
  type RawBrowserPageSnapshot,
} from './page-scripts.js';

export type { BrowserPageSnapshot, BrowserState, BrowserTabState, DisplayMediaRequest, HttpAuthRequest };

/**
 * Embedded browser pane implementation.
 *
 * Each browser tab owns its own WebContentsView. Only the active tab's view is
 * attached to the main window at a time, but inactive tabs keep their own page
 * history and loaded state in memory so switching tabs feels immediate.
 *
 * All tabs share one persistent session partition so cookies/localStorage/
 * form-fill state survive app restarts, and the browser surface spoofs a
 * standard Chrome UA so sites like Google (OAuth) don't reject it.
 */

export const BROWSER_PARTITION = 'persist:rowboat-browser';

// Spoof a real Chrome UA so OAuth servers don't reject the embedded browser.
// The Chrome major version is derived from the running Chromium at startup:
// pinning a fixed version goes stale as Electron upgrades, and Chromium keeps
// emitting Sec-CH-UA client hints with the *real* version — a UA/client-hint
// version mismatch is a classic bot-detection signal (Google sign-in,
// Cloudflare). Minor version is frozen at 0.0.0, exactly like real Chrome's
// reduced UA. The platform token matches the actual OS for the same reason.
function getChromeMajorVersion(): number {
  const major = Number.parseInt(process.versions.chrome ?? '', 10);
  return Number.isFinite(major) && major > 0 ? major : 130;
}

function buildChromeUserAgent(): string {
  const platformToken =
    process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : process.platform === 'win32'
        ? 'Windows NT 10.0; Win64; x64'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${getChromeMajorVersion()}.0.0.0 Safari/537.36`;
}

const SPOOF_UA = buildChromeUserAgent();

const HOME_URL = 'https://www.google.com';
const NAVIGATION_TIMEOUT_MS = 10000;
const HTTP_AUTH_TIMEOUT_MS = 120000;
const DISPLAY_MEDIA_TIMEOUT_MS = 120000;
const DISPLAY_MEDIA_THUMBNAIL_SIZE = { width: 320, height: 180 };
const POST_ACTION_IDLE_MS = 400;
const POST_ACTION_MAX_ELEMENTS = 25;
const POST_ACTION_MAX_TEXT_LENGTH = 4000;
const DEFAULT_READ_MAX_ELEMENTS = 50;
const DEFAULT_READ_MAX_TEXT_LENGTH = 8000;

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

type BrowserTab = {
  id: string;
  view: WebContentsView;
  domReadyAt: number | null;
  loadError: string | null;
  // Latest page-favicon-updated URL; webContents has no getter for it, so it
  // must be cached here to survive into snapshotTabState.
  favicon: string | null;
};

type CachedSnapshot = {
  snapshotId: string;
  elements: Array<{ index: number; selector: string }>;
};

type PendingHttpAuth = {
  callback: (username?: string, password?: string) => void;
  timer: NodeJS.Timeout;
  // The webContents that raised the challenge, so its teardown can cancel it.
  webContents: WebContents;
};

type PendingDisplayMedia = {
  callback: (streams: Electron.Streams) => void;
  timer: NodeJS.Timeout;
  // The picker answers with a source id; the native callback needs the full
  // DesktopCapturerSource, so keep the gathered sources until resolution.
  sources: Map<string, Electron.DesktopCapturerSource>;
};

const EMPTY_STATE: BrowserState = {
  activeTabId: null,
  tabs: [],
};

function abortIfNeeded(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error('Browser action aborted');
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  abortIfNeeded(signal);
  await new Promise<void>((resolve, reject) => {
    const abortSignal = signal;
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', onAbort);
      reject(abortSignal?.reason instanceof Error ? abortSignal.reason : new Error('Browser action aborted'));
    };

    abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
}


// 2026-12-24: "is the profile really on screen" — known section present
// (Shaadi) or enough text elsewhere, no visible spinner, images decoded.
// Shared by the crawl's wait-after-load and the full-page capture's
// re-check after scrolling (Shaadi sometimes re-renders mid-scroll).
class MatchmakerNotReadyError extends Error {}

const PROFILE_READY_JS = `(() => {
                const text = document.body?.innerText ?? '';
                const word = /(^|[\\s_-])(loader|spinner|loading)([\\s_-]|$)/i;
                const spinner = Array.from(document.querySelectorAll('[class], [role="progressbar"]'))
                  .some((el) => (el.getAttribute('role') === 'progressbar' || word.test(String(el.getAttribute('class'))))
                    && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
                const marker = /shaadi\\.com$/.test(location.hostname) ? /Detailed Profile/.test(text) : text.length > 1500;
                return { len: text.length, loading: spinner || /loading\\.\\.\\./i.test(text) || !marker, imgs: Array.from(document.images).every((img) => img.complete) };
              })()`;

const JEEVANSATHI_SHARE_READY_JS = `(() => {
  const text = document.body?.innerText ?? '';
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const blocked = /captcha|unusual traffic|too many requests|verify you are (a )?human|access denied|profile (not found|no longer available)/i.test(text)
    || /\\/(login|signin)/i.test(location.pathname) || Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
  const spinner = Array.from(document.querySelectorAll('[class], [role="progressbar"]')).some((el) =>
    (el.getAttribute('role') === 'progressbar' || /(^|[\\s_-])(loader|spinner|loading)([\\s_-]|$)/i.test(String(el.getAttribute('class')))) && visible(el));
  const markers = [/\\b(age|years|yrs)\\b/i, /\\bheight\\b/i, /\\b(religion|caste|community)\\b/i, /\\b(education|qualification)\\b/i, /\\b(occupation|profession|working)\\b/i, /\\b(family|mother tongue)\\b/i];
  return { blocked, loading: spinner || /loading\\.\\.\\./i.test(text) || text.length < 300 || markers.filter((marker) => marker.test(text)).length < 2, // 2026-12-27: only images on screen; lazy ones further down load when the capture scrolls.
    imgs: Array.from(document.images).every((img) => { const box = img.getBoundingClientRect(); return img.complete || box.width === 0 || box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth; }) };
})()`;

const SHARE_BROWSER_HIDDEN_ERROR = 'The browser was hidden before the import finished, for example by an open menu or dialog. Nothing was imported. Close it and import the link again.';

export class BrowserViewManager extends EventEmitter {
  private window: BrowserWindow | null = null;
  private browserSession: Session | null = null;
  private tabs = new Map<string, BrowserTab>();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;
  private attachedTabId: string | null = null;
  private visible = false;
  private bounds: BrowserBounds = { x: 0, y: 0, width: 0, height: 0 };
  private snapshotCache = new Map<string, CachedSnapshot>();
  private pendingHttpAuth = new Map<string, PendingHttpAuth>();
  private pendingDisplayMedia = new Map<string, PendingDisplayMedia>();
  // Child windows created by page window.open() (OAuth/SSO popups). Tracked so
  // they can be closed when the host window goes away — otherwise an orphaned
  // popup keeps BrowserWindow.getAllWindows() non-empty and, on macOS, blocks
  // the app from reopening via the Dock (see main.ts 'activate' handler).
  private popupWindows = new Set<BrowserWindow>();
  private cleanupWindowListeners: (() => void) | null = null;

  attach(window: BrowserWindow): void {
    this.cleanupWindowListeners?.();
    this.cleanupWindowListeners = null;
    this.window = window;
    const hostWebContents = window.webContents;

    const resetForHostWindowNavigation = () => {
      // Renderer refreshes do not run React unmount cleanup reliably, so the
      // native browser view must be detached from the main process side.
      this.visible = false;
      this.bounds = { x: 0, y: 0, width: 0, height: 0 };
      this.syncAttachedView();
    };

    const handleDidStartLoading = () => {
      resetForHostWindowNavigation();
    };

    const handleRenderProcessGone = () => {
      resetForHostWindowNavigation();
    };

    const handleClosed = () => {
      if (this.window !== window) return;

      const tabs = [...this.tabs.values()];
      const popups = [...this.popupWindows];
      this.cleanupWindowListeners = null;
      this.window = null;
      this.browserSession = null;
      this.bounds = { x: 0, y: 0, width: 0, height: 0 };
      for (const tab of tabs) {
        this.destroyTab(tab);
      }
      this.tabs.clear();
      this.tabOrder = [];
      this.activeTabId = null;
      this.attachedTabId = null;
      this.visible = false;
      this.snapshotCache.clear();
      for (const requestId of [...this.pendingHttpAuth.keys()]) {
        this.finishHttpAuth(requestId);
      }
      for (const requestId of [...this.pendingDisplayMedia.keys()]) {
        this.finishDisplayMedia(requestId);
      }
      // Close any OAuth/SSO popups so they don't outlive the app window.
      for (const popup of popups) {
        if (!popup.isDestroyed()) popup.close();
      }
      this.popupWindows.clear();
    };

    hostWebContents.on('did-start-loading', handleDidStartLoading);
    hostWebContents.on('render-process-gone', handleRenderProcessGone);
    window.on('closed', handleClosed);

    this.cleanupWindowListeners = () => {
      if (!hostWebContents.isDestroyed()) {
        hostWebContents.removeListener('did-start-loading', handleDidStartLoading);
        hostWebContents.removeListener('render-process-gone', handleRenderProcessGone);
      }
      if (!window.isDestroyed()) {
        window.removeListener('closed', handleClosed);
      }
    };
  }

  private getSession(): Session {
    if (this.browserSession) return this.browserSession;
    const browserSession = session.fromPartition(BROWSER_PARTITION);
    browserSession.setUserAgent(SPOOF_UA);

    // Electron's Sec-CH-UA client hints only carry the "Chromium" brand;
    // real Chrome also sends "Google Chrome". Some sign-in flows (notably
    // Google's) distinguish the two, so rewrite the brand list to match what
    // Chrome sends. Both the low-entropy header (`sec-ch-ua`, major versions)
    // and the high-entropy one (`sec-ch-ua-full-version-list`, requested via
    // Accept-CH and carrying full versions) must be rewritten together — a
    // header that claims "Google Chrome" alongside one that doesn't is a
    // stronger bot signal than the original. Only headers Chromium already
    // attached are rewritten — none are added. (navigator.userAgentData JS
    // brands still report only Chromium; there is no reliable hook to spoof
    // that under sandbox+contextIsolation, and header-based detection is the
    // common case.)
    const chromeMajor = getChromeMajorVersion();
    const chromeFull = process.versions.chrome ?? `${chromeMajor}.0.0.0`;
    const brandLists: Record<string, string> = {
      'sec-ch-ua': `"Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}", "Not-A.Brand";v="99"`,
      'sec-ch-ua-full-version-list': `"Chromium";v="${chromeFull}", "Google Chrome";v="${chromeFull}", "Not-A.Brand";v="99.0.0.0"`,
    };
    browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestHeaders = details.requestHeaders;
      for (const name of Object.keys(requestHeaders)) {
        const replacement = brandLists[name.toLowerCase()];
        if (replacement !== undefined) {
          requestHeaders[name] = replacement;
        }
      }
      callback({ requestHeaders });
    });

    // getDisplayMedia() from pages (e.g. Google Meet "Present now"). When the
    // browser pane is on screen, forward a source picker to the renderer and
    // resolve with the user's choice. Registered here (not in main.ts's
    // configureSessionPermissions) so the picker plumbing lives with the rest
    // of the pane's request/response wiring; the app's own session keeps its
    // auto-approve loopback handler for meeting transcription.
    browserSession.setDisplayMediaRequestHandler((_request, callback) => {
      this.handleDisplayMediaRequest(callback).catch(() => callback({}));
    });

    this.browserSession = browserSession;
    // Synchronous on purpose: the extension system (browser/extensions.ts)
    // must bind to the session — registering its tab-API preload — before the
    // first tab's WebContentsView is constructed right after this returns.
    this.emit('session-created', browserSession);
    return browserSession;
  }

  /**
   * Resolve a page's getDisplayMedia() request. With the pane visible, gather
   * shareable sources and ask the renderer to show a picker (denied after a
   * timeout if unanswered). With the pane hidden, deny outright: nobody can
   * answer a picker, and auto-granting would hand a live screen capture to an
   * arbitrary page without consent. `visible` is also false whenever the
   * renderer hides the view behind a blocking overlay — including this
   * picker's own dialog — so a page re-requesting mid-picker lands here and
   * must be denied, not silently granted.
   */
  private async handleDisplayMediaRequest(callback: (streams: Electron.Streams) => void): Promise<void> {
    if (!this.visible || !this.window) {
      callback({});
      return;
    }

    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: DISPLAY_MEDIA_THUMBNAIL_SIZE,
      fetchWindowIcons: true,
    });
    if (sources.length === 0) {
      callback({});
      return;
    }

    const requestId = randomUUID();
    const timer = setTimeout(() => {
      this.finishDisplayMedia(requestId);
    }, DISPLAY_MEDIA_TIMEOUT_MS);
    this.pendingDisplayMedia.set(requestId, {
      callback,
      timer,
      sources: new Map(sources.map((source) => [source.id, source])),
    });

    const request: DisplayMediaRequest = {
      requestId,
      sources: sources.map((source) => ({
        id: source.id,
        name: source.name,
        kind: source.id.startsWith('screen:') ? 'screen' as const : 'window' as const,
        thumbnailDataUrl: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL(),
        // appIcon is typed non-null but is absent for screen sources.
        appIconDataUrl: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : null,
      })),
    };
    this.emit('display-media-request', request);
  }

  /**
   * Resolve a pending display-media request. `sourceId === undefined` (or an
   * id no longer in the gathered set) denies it. Always notifies the renderer
   * so a picker it may still be showing (e.g. after a timeout) is pruned.
   */
  private finishDisplayMedia(requestId: string, sourceId?: string, audio?: boolean): boolean {
    const pending = this.pendingDisplayMedia.get(requestId);
    if (!pending) return false;
    this.pendingDisplayMedia.delete(requestId);
    clearTimeout(pending.timer);
    const source = sourceId != null ? pending.sources.get(sourceId) : undefined;
    try {
      if (!source) {
        pending.callback({});
      } else if (audio) {
        pending.callback({ video: source, audio: 'loopback' });
      } else {
        pending.callback({ video: source });
      }
    } catch {
      // The requesting webContents may already be destroyed.
    }
    this.emit('display-media-resolved', requestId);
    return true;
  }

  respondToDisplayMedia(input: {
    requestId: string;
    sourceId?: string;
    audio?: boolean;
  }): { ok: boolean } {
    return { ok: this.finishDisplayMedia(input.requestId, input.sourceId, input.audio) };
  }

  private emitState(): void {
    this.emit('state-updated', this.snapshotState());
  }

  private getTab(tabId: string | null): BrowserTab | null {
    if (!tabId) return null;
    return this.tabs.get(tabId) ?? null;
  }

  private getActiveTab(): BrowserTab | null {
    return this.getTab(this.activeTabId);
  }

  private invalidateSnapshot(tabId: string): void {
    this.snapshotCache.delete(tabId);
  }

  private isEmbeddedTabUrl(url: string): boolean {
    return /^https?:\/\//i.test(url) || url === 'about:blank';
  }

  /**
   * webPreferences shared by browser tabs and OAuth popups. Kept in one place
   * so the security-sensitive popup surface can never drift from tabs.
   */
  private browserWebPreferences(): Electron.WebPreferences {
    return {
      session: this.getSession(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Chromium's built-in PDFium viewer, so PDFs render inline instead
      // of showing a blank page.
      plugins: true,
      // Remove the WebAuthn API from the embedded browser only. Electron ships
      // the API but not Chrome's authenticator UI (Touch ID sheet, QR/phone
      // hybrid), so passkey challenges hang forever on "Verifying it's you...".
      // With the API absent, sites feature-detect it and fall back to
      // password/other verification. Scoped here (not app-wide) so the app's
      // own renderer keeps WebAuthn.
      disableBlinkFeatures: 'WebAuth',
    };
  }

  private createView(): WebContentsView {
    const view = new WebContentsView({
      webPreferences: this.browserWebPreferences(),
    });

    return view;
  }

  private wireEvents(tab: BrowserTab): void {
    const { id: tabId, view } = tab;
    const wc = view.webContents;

    wc.on('context-menu', (_event, params) => {
      const window = this.window;
      if (!window || window.isDestroyed() || wc.isDestroyed() || !this.visible || this.attachedTabId !== tabId) return;
      Menu.buildFromTemplate(buildBrowserContextMenu(wc, params, {
        openTab: (url) => { void this.newTab(url); },
        copyText: (text) => clipboard.writeText(text),
      })).popup({ window });
    });

    // The app's ⌥/⌃+Tab section switcher must keep working while this tab
    // holds keyboard focus — guest keystrokes never reach the app renderer's
    // listeners. Intercept the chord before the page can consume Tab and
    // forward it to the app window (the dock's switcher listens for these).
    wc.on('before-input-event', (event, input) => {
      const host = this.window?.webContents;
      if (!host || host.isDestroyed()) return;
      const isCycleKey = input.key === 'Tab' || input.code === 'Backquote';
      const modifier = input.alt || input.control;
      const payload = {
        key: input.key,
        code: input.code ?? '',
        alt: !!input.alt,
        control: !!input.control,
        shift: !!input.shift,
      };
      if (input.type === 'keyDown' && modifier && isCycleKey) {
        event.preventDefault();
        // Hand keyboard focus to the app window NOW: the switcher overlay is
        // about to hide (detach) this view, and the rest of the chord — more
        // Tabs, the modifier release that commits, Escape — must land in the
        // app's listeners. A detached view's focus goes nowhere, which left
        // the switcher stuck open on the first use.
        host.focus();
        host.send('shortcuts:switcherKey', { type: 'keyDown', ...payload });
      } else if (input.type === 'keyUp' && (input.key === 'Alt' || input.key === 'Control')) {
        host.send('shortcuts:switcherKey', { type: 'keyUp', ...payload });
      } else if (input.type === 'keyDown' && input.key === 'Escape') {
        host.send('shortcuts:switcherKey', { type: 'keyDown', ...payload });
      }
    });

    const reapplyBounds = () => {
      if (
        this.attachedTabId === tabId &&
        this.visible &&
        this.bounds.width > 0 &&
        this.bounds.height > 0
      ) {
        view.setBounds(this.bounds);
      }
    };

    const invalidateAndEmit = () => {
      this.invalidateSnapshot(tabId);
      this.emitState();
    };

    wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame !== false) {
        tab.domReadyAt = null;
        tab.loadError = null;
        // A real navigation invalidates the old page's icon; in-page
        // navigations (hash/pushState) keep it.
        if (!isInPlace) tab.favicon = null;
      }
      this.invalidateSnapshot(tabId);
      reapplyBounds();
    });
    wc.on('did-navigate', () => { reapplyBounds(); invalidateAndEmit(); });
    wc.on('did-navigate-in-page', () => { reapplyBounds(); invalidateAndEmit(); });
    wc.on('did-start-loading', () => {
      tab.loadError = null;
      this.invalidateSnapshot(tabId);
      reapplyBounds();
      this.emitState();
    });
    wc.on('did-stop-loading', () => { reapplyBounds(); invalidateAndEmit(); });
    wc.on('did-finish-load', () => { reapplyBounds(); invalidateAndEmit(); });
    wc.on('dom-ready', () => {
      tab.domReadyAt = Date.now();
      reapplyBounds();
      invalidateAndEmit();
    });
    wc.on('did-frame-finish-load', reapplyBounds);
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame && errorCode !== -3) {
        const target = validatedURL || wc.getURL() || 'page';
        tab.loadError = errorDescription
          ? `Failed to load ${target}: ${errorDescription}.`
          : `Failed to load ${target}.`;
      }
      reapplyBounds();
      invalidateAndEmit();
    });
    wc.on('page-title-updated', this.emitState.bind(this));
    wc.on('page-favicon-updated', (_event, favicons) => {
      const favicon = favicons[0] ?? null;
      if (tab.favicon === favicon) return;
      tab.favicon = favicon;
      this.emitState();
    });

    this.wireWindowPolicy(wc);
  }

  /**
   * Window-open, popup, and HTTP-auth wiring shared by tabs and popups.
   */
  private wireWindowPolicy(wc: WebContents): void {
    wc.setWindowOpenHandler((details) => this.handleWindowOpen(details));
    wc.on('did-create-window', (child) => this.wirePopupWindow(child));
    this.wireHttpAuth(wc);
  }

  /**
   * Shared window.open / target=_blank policy for tabs and popups.
   *
   * An open that hands a handle back to the opener must become a real child
   * window so window.opener / postMessage survive — this is how OAuth/SSO
   * popups (Google, Microsoft, Plaid, ...) return their result; denying them
   * also makes sites report "popup blocked". Those are: a sized popup
   * (disposition 'new-window'), a *named* window.open(url, 'name') (non-empty
   * frameName), or a scripted blank window the opener will populate
   * (about:blank). A nameless target=_blank link (foreground-tab, empty
   * frameName) has no opener contract and opens as a tab, matching browser
   * behavior. Non-web schemes go to the system handler.
   *
   * Residual gap: a nameless, featureless window.open(url) is indistinguishable
   * from a _blank link (both foreground-tab + empty frameName) and opens as a
   * tab, losing its opener — rare for OAuth, which virtually always names or
   * sizes its popup.
   */
  private handleWindowOpen(details: Electron.HandlerDetails): Electron.WindowOpenHandlerResponse {
    const { url, disposition, frameName } = details;

    if (this.isEmbeddedTabUrl(url)) {
      const needsOpener =
        disposition === 'new-window' || frameName !== '' || url === 'about:blank';
      if (needsOpener) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            webPreferences: this.browserWebPreferences(),
          },
        };
      }
      void this.newTab(url);
      return { action: 'deny' };
    }

    void shell.openExternal(url);
    return { action: 'deny' };
  }

  private wirePopupWindow(child: BrowserWindow): void {
    this.popupWindows.add(child);
    child.once('closed', () => this.popupWindows.delete(child));
    this.wireWindowPolicy(child.webContents);
  }

  /** True if `win` is an OAuth/SSO popup created by page window.open(). */
  isPopupWindow(win: BrowserWindow): boolean {
    return this.popupWindows.has(win);
  }

  /**
   * HTTP basic/proxy auth. Chromium's default is to cancel the challenge, so
   * 401-protected sites and authenticating proxies dead-end. When the browser
   * pane is on screen to answer, forward the challenge to it as a credential
   * prompt (cancelled after a timeout if unanswered). When the pane is closed
   * — e.g. agent-driven navigation — don't preventDefault, so Chromium cancels
   * immediately and the 401 page is readable rather than hanging.
   */
  private wireHttpAuth(wc: WebContents): void {
    wc.on('login', (event, _details, authInfo, callback) => {
      if (!this.visible || !this.window) return;
      event.preventDefault();

      const requestId = randomUUID();
      const timer = setTimeout(() => {
        this.finishHttpAuth(requestId);
      }, HTTP_AUTH_TIMEOUT_MS);
      this.pendingHttpAuth.set(requestId, { callback, timer, webContents: wc });
      // If the challenging contents dies before an answer, resolve now so the
      // native callback and timer don't leak (backstop for paths other than
      // destroyTab, which cancels explicitly before removeAllListeners()).
      wc.once('destroyed', () => this.finishHttpAuth(requestId));

      const request: HttpAuthRequest = {
        requestId,
        host: authInfo.host,
        isProxy: authInfo.isProxy,
        ...(authInfo.realm ? { realm: authInfo.realm } : {}),
      };
      this.emit('http-auth-request', request);
    });
  }

  /**
   * Resolve a pending auth challenge. `username === undefined` cancels it; an
   * empty-string username is a valid submission (token-style Basic auth).
   * Always notifies the renderer so a dialog it may still be showing (e.g.
   * after a timeout or tab close) is pruned.
   */
  private finishHttpAuth(requestId: string, username?: string, password?: string): boolean {
    const pending = this.pendingHttpAuth.get(requestId);
    if (!pending) return false;
    this.pendingHttpAuth.delete(requestId);
    clearTimeout(pending.timer);
    try {
      if (username == null) {
        pending.callback();
      } else {
        pending.callback(username, password ?? '');
      }
    } catch {
      // The challenged webContents may already be destroyed.
    }
    this.emit('http-auth-resolved', requestId);
    return true;
  }

  private cancelHttpAuthForWebContents(wc: WebContents): void {
    const ids: string[] = [];
    for (const [requestId, pending] of this.pendingHttpAuth) {
      if (pending.webContents === wc) ids.push(requestId);
    }
    for (const requestId of ids) {
      this.finishHttpAuth(requestId);
    }
  }

  respondToHttpAuth(input: {
    requestId: string;
    username?: string;
    password?: string;
  }): { ok: boolean } {
    return { ok: this.finishHttpAuth(input.requestId, input.username, input.password) };
  }

  private snapshotTabState(tab: BrowserTab): BrowserTabState {
    const wc = tab.view.webContents;
    return {
      id: tab.id,
      url: wc.getURL(),
      title: wc.getTitle(),
      favicon: tab.favicon,
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: wc.isLoading(),
    };
  }

  private syncAttachedView(): void {
    if (!this.window) return;

    const contentView = this.window.contentView;
    const activeTab = this.getActiveTab();

    if (!this.visible || !activeTab) {
      const attachedTab = this.getTab(this.attachedTabId);
      if (attachedTab) {
        contentView.removeChildView(attachedTab.view);
      }
      this.attachedTabId = null;
      return;
    }

    if (this.attachedTabId && this.attachedTabId !== activeTab.id) {
      const attachedTab = this.getTab(this.attachedTabId);
      if (attachedTab) {
        contentView.removeChildView(attachedTab.view);
      }
      this.attachedTabId = null;
    }

    if (this.attachedTabId !== activeTab.id) {
      contentView.addChildView(activeTab.view);
      this.attachedTabId = activeTab.id;
    }

    if (this.bounds.width > 0 && this.bounds.height > 0) {
      activeTab.view.setBounds(this.bounds);
    }
  }

  private createTab(initialUrl: string): BrowserTab {
    if (!this.window) {
      throw new Error('BrowserViewManager: no window attached');
    }

    const tabId = randomUUID();
    const tab: BrowserTab = {
      id: tabId,
      view: this.createView(),
      domReadyAt: null,
      loadError: null,
      favicon: null,
    };

    this.wireEvents(tab);
    this.tabs.set(tabId, tab);
    this.tabOrder.push(tabId);
    this.activeTabId = tabId;
    this.invalidateSnapshot(tabId);
    this.syncAttachedView();
    this.emitState();
    // Register with the extension system (chrome.tabs) before the initial
    // load below so extensions observe the tab's first navigation.
    this.emit('tab-created', tab.view.webContents, this.window);
    this.emit('tab-selected', tab.view.webContents);

    const targetUrl =
      initialUrl === 'about:blank'
        ? HOME_URL
        : normalizeNavigationTarget(initialUrl);
    void tab.view.webContents.loadURL(targetUrl).catch((error) => {
      tab.loadError = error instanceof Error
        ? error.message
        : `Failed to load ${targetUrl}.`;
      this.emitState();
    });

    return tab;
  }

  private ensureInitialTab(): BrowserTab {
    const activeTab = this.getActiveTab();
    if (activeTab) return activeTab;
    return this.createTab(HOME_URL);
  }

  private destroyTab(tab: BrowserTab): void {
    this.invalidateSnapshot(tab.id);
    // Cancel any auth challenge this tab raised before we drop its listeners,
    // so the native callback + timer don't leak and the renderer prunes its
    // dialog (removeAllListeners() below would kill the 'destroyed' backstop).
    this.cancelHttpAuthForWebContents(tab.view.webContents);
    tab.view.webContents.removeAllListeners();
    if (!tab.view.webContents.isDestroyed()) {
      tab.view.webContents.close();
    }
  }

  private async waitForWebContentsSettle(
    tab: BrowserTab,
    signal?: AbortSignal,
    idleMs = POST_ACTION_IDLE_MS,
    timeoutMs = NAVIGATION_TIMEOUT_MS,
  ): Promise<void> {
    const wc = tab.view.webContents;
    const startedAt = Date.now();
    let sawLoading = wc.isLoading();

    while (Date.now() - startedAt < timeoutMs) {
      abortIfNeeded(signal);
      if (wc.isDestroyed()) return;
      if (tab.loadError) {
        throw new Error(tab.loadError);
      }

      if (tab.domReadyAt != null) {
        const domReadyForMs = Date.now() - tab.domReadyAt;
        const requiredIdleMs = sawLoading ? idleMs : Math.min(idleMs, 200);
        if (domReadyForMs >= requiredIdleMs) return;
        await sleep(Math.min(100, requiredIdleMs - domReadyForMs), signal);
        continue;
      }

      if (wc.isLoading()) {
        sawLoading = true;
        await sleep(100, signal);
        continue;
      }

      await sleep(sawLoading ? idleMs : Math.min(idleMs, 200), signal);
      if (tab.loadError) {
        throw new Error(tab.loadError);
      }
      if (!wc.isLoading() || tab.domReadyAt != null) return;
      sawLoading = true;
    }
  }

  private async executeOnActiveTab<T>(
    script: string,
    signal?: AbortSignal,
    options?: { waitForReady?: boolean },
  ): Promise<T> {
    abortIfNeeded(signal);
    const activeTab = this.getActiveTab() ?? this.ensureInitialTab();
    if (options?.waitForReady !== false) {
      await this.waitForWebContentsSettle(activeTab, signal);
    }
    abortIfNeeded(signal);
    return activeTab.view.webContents.executeJavaScript(script, true) as Promise<T>;
  }

  private cacheSnapshot(tabId: string, rawSnapshot: RawBrowserPageSnapshot, loading: boolean): BrowserPageSnapshot {
    const snapshotId = randomUUID();
    const elements: BrowserPageElement[] = rawSnapshot.elements.map((element, index) => {
      const { selector, ...rest } = element;
      void selector;
      return {
        ...rest,
        index: index + 1,
      };
    });

    this.snapshotCache.set(tabId, {
      snapshotId,
      elements: rawSnapshot.elements.map((element, index) => ({
        index: index + 1,
        selector: element.selector,
      })),
    });

    return {
      snapshotId,
      url: rawSnapshot.url,
      title: rawSnapshot.title,
      loading,
      text: rawSnapshot.text,
      elements,
    };
  }

  private resolveElementSelector(tabId: string, target: ElementTarget): { ok: true; selector: string } | { ok: false; error: string } {
    if (target.selector?.trim()) {
      return { ok: true, selector: target.selector.trim() };
    }

    if (target.index == null) {
      return { ok: false, error: 'Provide an element index or selector.' };
    }

    const cachedSnapshot = this.snapshotCache.get(tabId);
    if (!cachedSnapshot) {
      return { ok: false, error: 'No page snapshot is available yet. Call read-page first.' };
    }

    if (target.snapshotId && cachedSnapshot.snapshotId !== target.snapshotId) {
      return { ok: false, error: 'The page changed since the last read-page call. Call read-page again.' };
    }

    const entry = cachedSnapshot.elements.find((element) => element.index === target.index);
    if (!entry) {
      return { ok: false, error: `No element found for index ${target.index}.` };
    }

    return { ok: true, selector: entry.selector };
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) {
      this.ensureInitialTab();
    } else {
      // Hiding detaches the active view. If the page held keyboard focus,
      // hand it back to the app window first — a detached view's focus is
      // stranded (no key events reach anyone), which read as a stuck UI.
      const attached = this.getTab(this.attachedTabId);
      if (
        attached?.view.webContents.isFocused() &&
        this.window &&
        !this.window.webContents.isDestroyed()
      ) {
        this.window.webContents.focus();
      }
    }
    this.syncAttachedView();
  }

  setBounds(bounds: BrowserBounds): void {
    this.bounds = bounds;
    const activeTab = this.getActiveTab();
    if (activeTab && this.attachedTabId === activeTab.id && this.visible) {
      activeTab.view.setBounds(bounds);
    }
  }

  async ensureActiveTabReady(signal?: AbortSignal): Promise<void> {
    const activeTab = this.getActiveTab() ?? this.ensureInitialTab();
    await this.waitForWebContentsSettle(activeTab, signal);
  }

  async newTab(rawUrl?: string): Promise<{ ok: boolean; tabId?: string; error?: string }> {
    try {
      const tab = this.createTab(rawUrl?.trim() ? rawUrl : HOME_URL);
      return { ok: true, tabId: tab.id };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  switchTab(tabId: string): { ok: boolean } {
    const tab = this.tabs.get(tabId);
    if (!tab) return { ok: false };
    if (this.activeTabId === tabId) return { ok: true };
    this.activeTabId = tabId;
    this.syncAttachedView();
    this.emitState();
    this.emit('tab-selected', tab.view.webContents);
    return { ok: true };
  }

  closeTab(tabId: string): { ok: boolean } {
    const tab = this.tabs.get(tabId);
    if (!tab) return { ok: false };
    if (this.tabOrder.length <= 1) return { ok: false };

    const closingIndex = this.tabOrder.indexOf(tabId);
    const nextActiveTabId =
      this.activeTabId === tabId
        ? this.tabOrder[closingIndex + 1] ?? this.tabOrder[closingIndex - 1] ?? null
        : this.activeTabId;

    if (this.attachedTabId === tabId && this.window) {
      this.window.contentView.removeChildView(tab.view);
      this.attachedTabId = null;
    }

    this.tabs.delete(tabId);
    this.tabOrder = this.tabOrder.filter((id) => id !== tabId);
    this.activeTabId = nextActiveTabId;
    this.destroyTab(tab);
    this.syncAttachedView();
    this.emitState();

    return { ok: true };
  }

  async navigate(rawUrl: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const activeTab = this.getActiveTab() ?? this.ensureInitialTab();
      this.invalidateSnapshot(activeTab.id);
      await activeTab.view.webContents.loadURL(normalizeNavigationTarget(rawUrl));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  back(): { ok: boolean } {
    const activeTab = this.getActiveTab();
    if (!activeTab) return { ok: false };
    const history = activeTab.view.webContents.navigationHistory;
    if (!history.canGoBack()) return { ok: false };
    this.invalidateSnapshot(activeTab.id);
    history.goBack();
    return { ok: true };
  }

  forward(): { ok: boolean } {
    const activeTab = this.getActiveTab();
    if (!activeTab) return { ok: false };
    const history = activeTab.view.webContents.navigationHistory;
    if (!history.canGoForward()) return { ok: false };
    this.invalidateSnapshot(activeTab.id);
    history.goForward();
    return { ok: true };
  }

  reload(tabId?: string): void {
    const activeTab = tabId ? this.tabs.get(tabId) : this.getActiveTab();
    if (!activeTab) return;
    this.invalidateSnapshot(activeTab.id);
    activeTab.view.webContents.reload();
  }

  async readPage(
    options?: { maxElements?: number; maxTextLength?: number; waitForReady?: boolean },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; page?: BrowserPageSnapshot; error?: string }> {
    try {
      const activeTab = this.getActiveTab() ?? this.ensureInitialTab();
      const rawSnapshot = await this.executeOnActiveTab<RawBrowserPageSnapshot>(
        buildReadPageScript(
          options?.maxElements ?? DEFAULT_READ_MAX_ELEMENTS,
          options?.maxTextLength ?? DEFAULT_READ_MAX_TEXT_LENGTH,
        ),
        signal,
        { waitForReady: options?.waitForReady },
      );
      return {
        ok: true,
        page: this.cacheSnapshot(activeTab.id, rawSnapshot, activeTab.view.webContents.isLoading()),
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to read the current page.',
      };
    }
  }

  async readPageSummary(
    signal?: AbortSignal,
    options?: { waitForReady?: boolean },
  ): Promise<BrowserPageSnapshot | null> {
    const result = await this.readPage(
      {
        maxElements: POST_ACTION_MAX_ELEMENTS,
        maxTextLength: POST_ACTION_MAX_TEXT_LENGTH,
        waitForReady: options?.waitForReady,
      },
      signal,
    );
    return result.ok ? result.page ?? null : null;
  }

  async click(target: ElementTarget, signal?: AbortSignal): Promise<{ ok: boolean; error?: string; description?: string }> {
    const activeTab = this.getActiveTab();
    if (!activeTab) {
      return { ok: false, error: 'No active browser tab is open.' };
    }

    const resolved = this.resolveElementSelector(activeTab.id, target);
    if (!resolved.ok) return resolved;

    try {
      const result = await this.executeOnActiveTab<{
        ok: boolean;
        error?: string;
        description?: string;
        clickPoint?: {
          x: number;
          y: number;
        };
        verification?: {
          before: unknown;
          targetSelector: string | null;
        };
      }>(
        buildClickScript(resolved.selector),
        signal,
      );
      if (!result.ok) return result;
      if (!result.clickPoint) {
        return {
          ok: false,
          error: 'Could not determine where to click on the page.',
        };
      }

      this.window?.focus();
      activeTab.view.webContents.focus();
      activeTab.view.webContents.sendInputEvent({
        type: 'mouseMove',
        x: result.clickPoint.x,
        y: result.clickPoint.y,
        movementX: 0,
        movementY: 0,
      });
      activeTab.view.webContents.sendInputEvent({
        type: 'mouseDown',
        x: result.clickPoint.x,
        y: result.clickPoint.y,
        button: 'left',
        clickCount: 1,
      });
      activeTab.view.webContents.sendInputEvent({
        type: 'mouseUp',
        x: result.clickPoint.x,
        y: result.clickPoint.y,
        button: 'left',
        clickCount: 1,
      });

      this.invalidateSnapshot(activeTab.id);
      await this.waitForWebContentsSettle(activeTab, signal);

      if (result.verification) {
        const verification = await this.executeOnActiveTab<{ changed: boolean; reasons: string[] }>(
          buildVerifyClickScript(result.verification.targetSelector, result.verification.before),
          signal,
          { waitForReady: false },
        );

        if (!verification.changed) {
          return {
            ok: false,
            error: 'Click did not change the page state. Target may not be the correct control.',
            description: result.description,
          };
        }
      }

      return result;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to click the element.',
      };
    }
  }

  async type(target: ElementTarget, text: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string; description?: string }> {
    const activeTab = this.getActiveTab();
    if (!activeTab) {
      return { ok: false, error: 'No active browser tab is open.' };
    }

    const resolved = this.resolveElementSelector(activeTab.id, target);
    if (!resolved.ok) return resolved;

    try {
      const result = await this.executeOnActiveTab<{ ok: boolean; error?: string; description?: string }>(
        buildTypeScript(resolved.selector, text),
        signal,
      );
      if (!result.ok) return result;
      this.invalidateSnapshot(activeTab.id);
      await this.waitForWebContentsSettle(activeTab, signal);
      return result;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to type into the element.',
      };
    }
  }

  async press(
    key: string,
    target?: ElementTarget,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string; description?: string }> {
    const activeTab = this.getActiveTab();
    if (!activeTab) {
      return { ok: false, error: 'No active browser tab is open.' };
    }

    let description = 'active element';

    if (target?.index != null || target?.selector?.trim()) {
      const resolved = this.resolveElementSelector(activeTab.id, target);
      if (!resolved.ok) return resolved;

      try {
        const focusResult = await this.executeOnActiveTab<{ ok: boolean; error?: string; description?: string }>(
          buildFocusScript(resolved.selector),
          signal,
        );
        if (!focusResult.ok) return focusResult;
        description = focusResult.description ?? description;
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : 'Failed to focus the element before pressing a key.',
        };
      }
    }

    try {
      const wc = activeTab.view.webContents;
      const keyCode = normalizeKeyCode(key);
      wc.sendInputEvent({ type: 'keyDown', keyCode });
      if (keyCode.length === 1) {
        wc.sendInputEvent({ type: 'char', keyCode });
      }
      wc.sendInputEvent({ type: 'keyUp', keyCode });

      this.invalidateSnapshot(activeTab.id);
      await this.waitForWebContentsSettle(activeTab, signal);

      return {
        ok: true,
        description: `${keyCode} on ${description}`,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to press the requested key.',
      };
    }
  }

  async scroll(direction: 'up' | 'down' = 'down', amount = 700, signal?: AbortSignal): Promise<{ ok: boolean; error?: string }> {
    const activeTab = this.getActiveTab();
    if (!activeTab) {
      return { ok: false, error: 'No active browser tab is open.' };
    }

    try {
      const offset = Math.max(1, amount) * (direction === 'up' ? -1 : 1);
      const result = await this.executeOnActiveTab<{ ok: boolean; error?: string }>(
        buildScrollScript(offset),
        signal,
      );
      if (!result.ok) return result;
      this.invalidateSnapshot(activeTab.id);
      await sleep(250, signal);
      return result;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to scroll the page.',
      };
    }
  }

  async wait(ms = 1000, signal?: AbortSignal): Promise<void> {
    await sleep(ms, signal);
    const activeTab = this.getActiveTab();
    if (!activeTab) return;
    await this.waitForWebContentsSettle(activeTab, signal);
  }

  getState(): BrowserState {
    return this.snapshotState();
  }

  // Accessors for the extension system's chrome.tabs bridge
  // (browser/extensions.ts), which speaks in WebContents while the manager
  // speaks in tab ids.
  getWindow(): BrowserWindow | null {
    return this.window;
  }

  getTabWebContents(tabId: string): WebContents | null {
    return this.getTab(tabId)?.view.webContents ?? null;
  }

  async captureMatchmakerProfile(tabId: string): Promise<{ url: string; image: Uint8Array }> {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error('The browser tab is no longer available.');
    const wc = tab.view.webContents;
    return captureMatchmakerProfileScreenshot(
      {
        getURL: () => wc.getURL(),
        isDestroyed: () => wc.isDestroyed(),
        isLoading: () => wc.isLoading(),
        capturePage: async () => ({ toPNG: await this.captureFullPagePng(wc) }),
      },
      () => this.waitForWebContentsSettle(tab),
    );
  }

  async checkJeevansathiSharePage(tabId: string, shareUrl: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    const reference = matchmakerJeevansathiShareReference(shareUrl);
    if (!tab || !reference) throw new Error('The profile page changed or was closed. Nothing was imported.');
    const checkIdentity = () => {
      if (!this.visible) throw new Error(SHARE_BROWSER_HIDDEN_ERROR);
      if (this.attachedTabId !== tabId || tab.view.webContents.isDestroyed()
        || tab.view.webContents.isLoading() || !isJeevansathiShareProfilePage(reference, tab.view.webContents.getURL())) {
        throw new Error('The profile page changed or was closed. Nothing was imported.');
      }
    };
    checkIdentity();
    const state = await tab.view.webContents.executeJavaScript(JEEVANSATHI_SHARE_READY_JS) as { blocked: boolean; loading: boolean; imgs: boolean };
    checkIdentity();
    if (state.blocked) throw new Error('Jeevansathi requires login or verification, or the profile is unavailable. Nothing was imported.');
    if (state.loading || !state.imgs) throw new Error('The profile page is not fully loaded. Nothing was imported.');
  }

  async captureJeevansathiShare(tabId: string, shareUrl: string): Promise<{ image: Uint8Array; profileText: string }> {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error('The browser tab is no longer available.');
    if (this.crawling || this.shareCaptureRunning) throw new Error('A capture is already in progress.');
    const wc = tab.view.webContents;
    this.shareCaptureRunning = true;
    try {
      return await captureJeevansathiShareProfile({
        getURL: () => wc.getURL(),
        isDestroyed: () => wc.isDestroyed(),
        isLoading: () => wc.isLoading(),
        capturePage: async () => {
          try {
            return { toPNG: await this.captureFullPagePng(wc, JEEVANSATHI_SHARE_PROFILE_CLIP_JS, JEEVANSATHI_SHARE_READY_JS) };
          } catch (error) {
            if (error instanceof Error && error.message.includes('not fully loaded')) {
              throw new Error('The profile is still loading or could not be separated from the sidebar. Nothing was imported.');
            }
            throw error;
          }
        },
      }, shareUrl, async () => {
        await this.waitForWebContentsSettle(tab);
        for (let i = 0; i < 40; i++) {
          if (this.activeTabId !== tabId || wc.isDestroyed()) throw new Error('The profile tab was changed or closed. Nothing was imported.');
          if (this.visible && this.attachedTabId === tabId && !wc.isLoading()) {
            if (!wc.getURL() || wc.getURL() === 'about:blank') { await sleep(500); continue; }
            if (!isJeevansathiShareProfilePage(shareUrl, wc.getURL())) {
              throw new Error('The share link did not open the requested profile. Nothing was imported.');
            }
            const state = await wc.executeJavaScript(JEEVANSATHI_SHARE_READY_JS) as { blocked: boolean; loading: boolean; imgs: boolean };
            if (state.blocked) throw new Error('Jeevansathi requires login or verification, or the profile is unavailable. Nothing was imported.');
            if (!state.loading && state.imgs) return;
          }
          await sleep(500);
        }
        if (!this.visible) throw new Error(SHARE_BROWSER_HIDDEN_ERROR);
        throw new Error('The profile page did not finish loading. Nothing was imported.');
      }, () => this.checkJeevansathiSharePage(tabId, shareUrl),
      () => wc.executeJavaScript(JEEVANSATHI_SHARE_PROFILE_TEXT_JS) as Promise<MatchmakerShareProfileSnapshot | null>);
    } finally {
      this.shareCaptureRunning = false;
    }
  }

  // 2026-12-27: presses the site's own send button for one saved candidate, on the
  // user's request. Identity is checked first so it cannot reach someone else.
  async sendMatchmakerRequest(tabId: string, source: { url?: string; reference?: string }): Promise<MatchmakerRequestResult> {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error('The browser tab is no longer available.');
    const wc = tab.view.webContents;
    const username = source.reference?.startsWith('jeevansathi-share:') ? source.reference.slice('jeevansathi-share:'.length) : null;
    const shaadi = source.reference ? matchmakerSourceFromProfileUrl(source.reference) : null;
    if (username ? !source.url : shaadi?.kind !== 'shaadi') throw new Error('This profile has no link to send a request from.');
    const showsProfile = async () => {
      if (username) {
        if (!isJeevansathiShareProfilePage(source.url!, wc.getURL())) return false;
        const shown = await wc.executeJavaScript(JEEVANSATHI_SHARE_PROFILE_TEXT_JS) as MatchmakerShareProfileSnapshot | null;
        return shown?.id.toLowerCase() === username.toLowerCase();
      }
      const id = matchmakerProfileId(source.reference!);
      return id ? matchmakerProfileId(wc.getURL()) === id
        : matchmakerSourceFromProfileUrl(wc.getURL())?.reference === shaadi!.reference;
    };
    await this.waitForWebContentsSettle(tab);
    return sendMatchmakerRequest(username ? 'jeevansathi' : 'shaadi', {
      onProfile: async () => {
        if (wc.isDestroyed() || this.activeTabId !== tabId) throw new Error('The profile tab was changed or closed. Nothing was sent.');
        if (!this.visible || this.attachedTabId !== tabId || wc.isLoading()) return false;
        return showsProfile();
      },
      run: (script) => wc.executeJavaScript(script, true),
    });
  }

  // 2026-12-24: the Matches viewer keeps three cards (previous, current, next)
  // in a horizontally translated list; the current one is the card whose `ID - …`
  // label is nearest the middle of the window. Reads rendered text only, to
  // identify the card; the profile itself is still read from a screenshot.
  private static readonly JEEVANSATHI_FIND_CARD_JS = `(() => {
    const labels = Array.from(document.querySelectorAll('*'))
      .filter((el) => el.children.length === 0 && /^ID - [A-Za-z0-9]+$/.test((el.textContent || '').trim()));
    let best = null;
    for (const el of labels) {
      const r = el.getBoundingClientRect();
      const distance = Math.abs(r.left + r.width / 2 - innerWidth / 2);
      if (r.width > 0 && (!best || distance < best.distance)) best = { el, distance };
    }
    if (!best || best.distance > innerWidth / 3) return null;
    return { label: best.el, card: best.el.closest('li') || best.el.parentElement };
  })()`;

  // The id and crop box of the current card, as plain data.
  private static readonly JEEVANSATHI_CARD_JS = `(() => {
    const found = ${BrowserViewManager.JEEVANSATHI_FIND_CARD_JS};
    if (!found) return null;
    const box = found.card.getBoundingClientRect();
    return { id: found.label.textContent.trim().replace(/^ID - /, ''), box: { x: box.left + scrollX, y: box.top + scrollY, width: box.width, height: box.height } };
  })()`;

  // 2026-12-24 (review): readiness for the viewer looks at the current card only.
  // A spinner or unfinished image on an off-screen neighbour must not stop a fully
  // loaded current card from being captured.
  private static readonly JEEVANSATHI_CARD_READY_JS = `(() => {
    const found = ${BrowserViewManager.JEEVANSATHI_FIND_CARD_JS};
    if (!found) return { len: 0, loading: true, imgs: false };
    const card = found.card;
    const text = card.innerText || '';
    const word = /(^|[\\s_-])(loader|spinner|loading)([\\s_-]|$)/i;
    const spinner = Array.from(card.querySelectorAll('[class], [role="progressbar"]'))
      .some((el) => (el.getAttribute('role') === 'progressbar' || word.test(String(el.getAttribute('class'))))
        && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    return { len: text.length, loading: spinner || /loading\\.\\.\\./i.test(text) || text.length < 300, imgs: Array.from(card.querySelectorAll('img')).every((img) => img.complete) };
  })()`;

  async readJeevansathiViewerProfileId(tabId: string): Promise<string | null> {
    const wc = this.tabs.get(tabId)?.view.webContents;
    if (!wc || wc.isDestroyed() || wc.isLoading() || !isMatchmakerJeevansathiViewerUrl(wc.getURL())) return null;
    const card = await wc.executeJavaScript(BrowserViewManager.JEEVANSATHI_CARD_JS) as { id: string } | null;
    return card?.id ?? null;
  }

  // The whole current card, cropped out of a full-page capture. Refuses if the
  // carousel moved to another card meanwhile, so a screenshot is never saved
  // under the wrong ID.
  async captureJeevansathiViewerCard(tabId: string, expectedId: string): Promise<Uint8Array> {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error('The browser tab is no longer available.');
    const wc = tab.view.webContents;
    // 2026-12-24 (live capture): the carousel stretches every card to the tallest one
    // (4640 px for a 3056 px profile) and the padding below the content rendered as a
    // blank stretch plus a repeated hero. Crop to the last text instead. The scale is
    // chosen so the PNG has 2 pixels per CSS pixel whatever the display density, not
    // the 4 a retina screen gave (a 6.5 MB, 18560 px image).
    const clip = `(() => {
      const found = ${BrowserViewManager.JEEVANSATHI_FIND_CARD_JS};
      if (!found || found.label.textContent.trim().replace(/^ID - /, '') !== ${JSON.stringify(expectedId)}) return null;
      const box = found.card.getBoundingClientRect();
      let bottom = box.top;
      found.card.querySelectorAll('*').forEach((el) => {
        if (el.children.length === 0 && (el.textContent || '').trim()) bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
      });
      const height = Math.min(box.height, bottom - box.top + 48);
      return { x: box.left + scrollX, y: box.top + scrollY, width: box.width, height, scale: 2 / (window.devicePixelRatio || 1) };
    })()`;
    let png: () => Uint8Array;
    try {
      png = await this.captureFullPagePng(wc, clip, BrowserViewManager.JEEVANSATHI_CARD_READY_JS);
    } catch (error) {
      if (error instanceof Error && error.message.includes('not fully loaded')) throw new Error('The profile card was not fully loaded; nothing was captured.');
      throw error;
    }
    if (await this.readJeevansathiViewerProfileId(tabId) !== expectedId) throw new Error('The Matches card changed during capture; nothing was imported.');
    return png();
  }

  // 2026-12-24: the person's photos, fetched from the page's own image URLs
  // (sharper than cropping the screenshot). The gallery loads each photo when you
  // step to it, so click through "N of M" first. Best-effort: a profile without a
  // gallery, or an image that fails to download, just yields fewer photos.
  // 2026-12-24 (review): `expectedUrl` is the profile that was captured. The tab
  // may have moved on while OCR ran; photos from another profile must never be
  // attached, so nothing is collected unless the tab still shows that profile.
  async collectMatchmakerPhotos(tabId: string, expectedUrl: string): Promise<Array<{ bytes: Uint8Array; extension: 'webp' | 'jpg' | 'png'; blurred: boolean }>> {
    const tab = this.tabs.get(tabId);
    if (!tab) return [];
    const wc = tab.view.webContents;
    const profileId = matchmakerProfileId(wc.getURL());
    if (!profileId) return [];
    // The id alone is not identity: the same id under another origin or path is a
    // different page, so the whole canonical URL must match, here and after the walk.
    const expected = matchmakerCanonicalProfileUrl(expectedUrl);
    if (matchmakerCanonicalProfileUrl(wc.getURL()) !== expected) return [];
    try {
      const urls = await wc.executeJavaScript(`(async () => {
        const id = ${JSON.stringify(profileId)};
        const found = [];
        const grab = () => {
          document.querySelectorAll('img').forEach((img) => { if (img.currentSrc.includes(id)) found.push(img.currentSrc); });
          document.querySelectorAll('*').forEach((el) => {
            const m = /url\\("([^"]+)"\\)/.exec(getComputedStyle(el).backgroundImage);
            if (m && m[1].includes(id)) found.push(m[1]);
          });
        };
        grab();
        const label = Array.from(document.querySelectorAll('nav[type="profile"] div')).map((d) => d.textContent.trim()).find((t) => /^\\d+ of \\d+$/.test(t));
        const total = Number(/of (\\d+)/.exec(label ?? '')?.[1] ?? 1);
        const next = document.querySelector('nav[type="profile"] button[icon="next"]');
        for (let i = 1; i < Math.min(total, 12) && next; i++) {
          next.click();
          await new Promise((r) => setTimeout(r, 800));
          grab();
        }
        return found;
      })()`) as string[];
      // Navigation during the gallery walk means the urls may be mixed.
      if (matchmakerCanonicalProfileUrl(wc.getURL()) !== expected) return [];
      const picked = pickMatchmakerPhotos(urls, profileId);
      console.log(`[Matchmaker] ${profileId}: page exposed ${urls.length} image urls, ${picked.length} photos picked`);
      const photos: Array<{ bytes: Uint8Array; extension: 'webp' | 'jpg' | 'png'; blurred: boolean }> = [];
      for (const photo of picked) {
        try {
          const response = await wc.session.fetch(photo.url);
          if (!response.ok) {
            console.warn('[Matchmaker] profile photo request failed:', response.status, photo.url);
            continue;
          }
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.byteLength === 0 || bytes.byteLength > 5 * 1024 * 1024) continue;
          photos.push({ bytes, extension: photo.extension, blurred: photo.blurred });
        } catch (error) {
          console.warn('[Matchmaker] could not download a profile photo:', photo.url, error);
        }
      }
      return photos;
    } catch (error) {
      console.warn('[Matchmaker] could not collect profile photos:', error);
      return [];
    }
  }

  // 2026-12-24: whole-profile capture (user request). Scroll top to bottom so
  // lazy sections and images load, then ask Chromium for a beyond-viewport
  // screenshot. Falls back to the visible area if the debugger is unavailable
  // (e.g. DevTools already attached). Scale is lowered for very tall pages
  // (GPU texture limit) and for PNGs over the 8 MB transcription limit.
  private async captureFullPagePng(wc: WebContents, clipExpression?: string, readyExpression: string = PROFILE_READY_JS): Promise<() => Uint8Array> {
    const MAX_PX = 16000;
    const LIMIT = 8 * 1024 * 1024;
    let attachedHere = false;
    let restoreOverlays: (() => Promise<unknown>) | null = null;
    let restoreScroll: (() => Promise<unknown>) | null = null;
    try {
      if (!wc.debugger.isAttached()) { wc.debugger.attach('1.3'); attachedHere = true; }
      const evaluate = async (expression: string) =>
        (await wc.debugger.sendCommand('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }) as { result: { value: unknown } }).result.value;
      // The Matches viewer is one long page the user is reading; put them back.
      const originalScroll = await evaluate('scrollY') as number;
      restoreScroll = () => evaluate(`scrollTo(0, ${Number(originalScroll) || 0})`);
      await evaluate(`(async () => {
        const step = Math.max(400, innerHeight - 100);
        for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 20000); y += step) {
          scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 250));
        }
        scrollTo(0, 0);
        await new Promise((r) => setTimeout(r, 500));
      })()`);
      // Scrolling can make the site re-render the page; never capture a
      // spinner. Wait for readiness again, otherwise refuse.
      let ready = false;
      for (let i = 0; i < 24 && !ready; i++) {
        const state = await evaluate(readyExpression) as { loading: boolean; imgs: boolean };
        ready = !state.loading && state.imgs;
        if (!ready) await sleep(500);
      }
      if (!ready) throw new MatchmakerNotReadyError();
      // Fixed-position layers (upsell popups, chat bars) paint over the middle
      // of a tall capture; hide them for the shot and restore them afterwards.
      await evaluate(`window.__mmHidden = Array.from(document.querySelectorAll('body *')).filter((el) => { const position = getComputedStyle(el).position; return (position === 'fixed' && !el.contains(document.querySelector('h1')))${clipExpression
        // 2026-12-27: short sticky action bars covered the header of cropped captures.
        ? ` || (position === 'sticky' && el.offsetHeight < 200 && !/ID\\s*-/.test(el.textContent || ''))` : ''}; }).map((el) => { const prev = el.style.getPropertyValue('visibility'); el.style.setProperty('visibility', 'hidden', 'important'); return [el, prev]; }); true`);
      restoreOverlays = () => evaluate(`(window.__mmHidden || []).forEach(([el, prev]) => prev ? el.style.setProperty('visibility', prev) : el.style.removeProperty('visibility')); window.__mmHidden = []; true`);
      const metrics = await wc.debugger.sendCommand('Page.getLayoutMetrics') as { cssContentSize: { width: number; height: number } };
      // 2026-12-24: a clip expression (page is scrolled to the top by now, so
      // viewport and document coordinates agree) crops to one carousel card.
      const box = clipExpression
        ? await evaluate(clipExpression) as { x: number; y: number; width: number; height: number; scale?: number } | null
        : { x: 0, y: 0, width: Math.ceil(metrics.cssContentSize.width), height: Math.ceil(metrics.cssContentSize.height) };
      if (!box || box.width <= 0 || box.height <= 0) throw new MatchmakerNotReadyError();
      if (clipExpression && box.height > MAX_PX) throw new MatchmakerSkipLink('The profile is too tall to capture completely. Nothing was imported.');
      const width = Math.ceil(box.width);
      const height = Math.min(Math.ceil(box.height), MAX_PX);
      const devicePixelRatio = await evaluate('window.devicePixelRatio || 1') as number;
      let scale = matchmakerScreenshotScale(width, height, devicePixelRatio, box.scale ?? 2);
      for (let attempt = 0; attempt < 4; attempt++) {
        const shot = await wc.debugger.sendCommand('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: true,
          clip: { x: Math.max(0, Math.floor(box.x)), y: Math.max(0, Math.floor(box.y)), width, height, scale },
        }) as { data: string };
        const png = Buffer.from(shot.data, 'base64');
        const decoded = nativeImage.createFromBuffer(png);
        if (decoded.isEmpty()) throw new MatchmakerSkipLink('The profile screenshot could not be decoded. Nothing was imported.');
        const dimensions = decoded.getSize();
        if (dimensions.width > MAX_PX || dimensions.height > MAX_PX) {
          scale *= MAX_PX * 0.95 / Math.max(dimensions.width, dimensions.height);
          continue;
        }
        if (png.byteLength <= LIMIT) return () => new Uint8Array(png);
        scale /= 2;
      }
      throw new MatchmakerSkipLink('The profile screenshot exceeds capture limits. Nothing was imported.');
    } catch (error) {
      // 2026-12-27: a refused capture must not fall back to the visible area,
      // which would be saved as if it were the whole profile. A crawl skips it.
      if (error instanceof MatchmakerSkipLink) throw error;
      if (error instanceof MatchmakerNotReadyError) throw new Error('The profile page was not fully loaded; nothing was captured.');
      // A cropped card must never fall back to the visible window: it would show
      // the neighbouring cards under this card's ID.
      if (clipExpression) throw error instanceof Error ? error : new Error(String(error));
      console.warn('[Matchmaker] full-page capture failed; using the visible area:', error);
    } finally {
      if (restoreOverlays && wc.debugger.isAttached()) await restoreOverlays().catch(() => undefined);
      if (restoreScroll && wc.debugger.isAttached()) await restoreScroll().catch(() => undefined);
      if (attachedHere && wc.debugger.isAttached()) wc.debugger.detach();
    }
    const visible = await wc.capturePage();
    return () => new Uint8Array(visible.toPNG());
  }

  private crawlCancelled = false;
  private crawling = false;
  private shareCaptureRunning = false;

  stopMatchmakerCrawl(): boolean {
    this.crawlCancelled = true;
    return this.crawling;
  }

  // 2026-12-24: screenshots go to ~/Downloads/Matchmaker (user's request), one
  // PNG per profile; an existing file means the profile is already saved.
  // 2026-12-24: `onSaved` lets the caller also put each captured profile into the
  // candidate store as the run goes (the files in Downloads are written first and
  // stay either way). A failure there is the caller's to handle and never stops
  // the run.
  async runMatchmakerCrawl(
    cap: number,
    onSaved?: (profile: { url: string; image: Uint8Array; photos: Array<{ bytes: Uint8Array; extension: 'webp' | 'jpg' | 'png'; blurred: boolean }> }) => Promise<void>,
  ) {
    const tab = this.getActiveTab();
    if (!tab) throw new Error('Open a results page in the browser first.');
    if (this.crawling || this.shareCaptureRunning) throw new Error('A capture is already in progress.');
    const wc = tab.view.webContents;
    const folder = path.join(app.getPath('downloads'), 'Matchmaker');
    fs.mkdirSync(folder, { recursive: true });
    const canonical = matchmakerCanonicalProfileUrl;
    // 2026-12-24: files are `<site>-<profileid>.png` plus a `.json` sidecar with
    // the profile URL, so the importer can tell the platform and link back to the
    // profile. The old hash-only names are still honoured for dedupe.
    const siteOf = (url: string) => {
      const host = new URL(url).hostname.split('.');
      return host[host.length - 2];
    };
    const baseName = (url: string) => `${siteOf(url)}-${matchmakerProfileId(url) ?? createHash('sha256').update(canonical(url)).digest('hex').slice(0, 12)}`;
    const legacyName = (url: string) => `${siteOf(url)}-${createHash('sha256').update(canonical(url)).digest('hex').slice(0, 12)}`;
    const fileFor = (url: string) => path.join(folder, `${baseName(url)}.png`);
    const alreadySaved = (url: string) => fs.existsSync(fileFor(url)) || fs.existsSync(path.join(folder, `${legacyName(url)}.png`));
    const isShaadi = /(^|\.)shaadi\.com$/.test(new URL(wc.getURL()).hostname);
    const profileLinksJs = `Array.from(document.querySelectorAll('a[href]')).map((a) => a.href)`;
    const collectCurrentPage = async () => (await wc.executeJavaScript(profileLinksJs) as string[]).map(canonical);
    // 2026-12-24: on Shaadi the button builds its own list instead of relying
    // on the page the user happens to be on: New Matches, then My Matches,
    // following "Next" until there are about twice the requested number of
    // unsaved profiles (some links redirect elsewhere and get skipped).
    const collectShaadiMatches = async (): Promise<string[]> => {
      const lists = [
        'https://my.shaadi.com/search/new-matches?loc=top-nav',
        'https://my.shaadi.com/search/partner?loc=top-nav',
      ];
      const found = new Set<string>();
      const unsaved = () => Array.from(found).filter((u) => !alreadySaved(u)).length;
      const listIds = async () => (await wc.executeJavaScript(profileLinksJs) as string[])
        .filter((h) => { try { const u = new URL(h); return u.pathname === '/profile' && u.searchParams.has('profileid') && u.searchParams.get('profileid') !== 'undefined'; } catch { return false; } })
        .map(canonical);
      const waitFor = async (predicate: () => Promise<boolean>, ms: number) => {
        for (let t = 0; t < ms && !this.crawlCancelled; t += 500) { if (await predicate()) return true; await sleep(500); }
        return false;
      };
      for (const list of lists) {
        if (this.crawlCancelled || unsaved() >= cap * 2) break;
        await wc.loadURL(list);
        if (!(await waitFor(async () => (await listIds()).length > 0, 20000))) {
          if (found.size === 0 && list === lists[0]) throw new Error('No profiles were listed on Shaadi.com Matches. Check that you are logged in.');
          continue;
        }
        for (let page = 0; page < 6; page++) {
          const ids = await listIds();
          ids.forEach((u) => found.add(u));
          if (unsaved() >= cap * 2 || this.crawlCancelled) break;
          const first = ids[0];
          const clicked = await wc.executeJavaScript(
            `(() => { const next = Array.from(document.querySelectorAll('a, button')).find((e) => /^next/i.test(e.innerText.trim())); if (!next) return false; next.click(); return true; })()`,
          ) as boolean;
          if (!clicked) break;
          // The next page has loaded once its first profile differs.
          if (!(await waitFor(async () => { const now = await listIds(); return now.length > 0 && now[0] !== first; }, 15000))) break;
        }
      }
      return Array.from(found);
    };
    let lastPhotos: Array<{ bytes: Uint8Array; extension: 'webp' | 'jpg' | 'png'; blurred: boolean }> = [];
    this.crawling = true;
    this.crawlCancelled = false;
    try {
      const result = await runMatchmakerCrawl({
        collectLinks: async () => (isShaadi ? collectShaadiMatches() : collectCurrentPage()),
        open: async (url) => {
          this.invalidateSnapshot(tab.id);
          await wc.loadURL(url);
          await this.waitForWebContentsSettle(tab);
          // 2026-12-24: these sites are SPAs that render the profile after the
          // load event; capturing at "settled" produced loading-spinner PNGs.
          // Wait for text to stop changing, no "Loading", and images decoded.
          let last = -1;
          let stable = 0;
          for (let i = 0; i < 40 && stable < 3; i++) {
            // Ready = known profile section present (shaadi) or, elsewhere,
            // enough text; and in both cases no visible spinner/loader.
            const state = await wc.executeJavaScript(
              PROFILE_READY_JS,
            ) as { len: number; loading: boolean; imgs: boolean };
            stable = !state.loading && state.imgs && state.len === last ? stable + 1 : 0;
            last = state.len;
            await sleep(500);
          }
          if (stable < 3) throw new MatchmakerSkipLink('The profile page did not finish loading.');
        },
        isBlocked: async () => wc.executeJavaScript(
          `/captcha|unusual traffic|too many requests|verify you are (a )?human|access denied/i.test(document.body?.innerText?.slice(0, 3000) ?? '') || /\\/(login|signin)/i.test(location.pathname)`,
        ),
        capture: async (link) => {
          const captured = await this.captureMatchmakerProfile(tab.id).catch((error) => {
            if (error instanceof Error && error.message.includes('not fully loaded')) throw new MatchmakerSkipLink(error.message);
            throw error;
          });
          // Photos after the screenshot: stepping the gallery changes what is on screen.
          lastPhotos = canonical(captured.url) === canonical(link) ? await this.collectMatchmakerPhotos(tab.id, captured.url) : [];
          // 2026-12-24: free accounts get redirected to a "daily recommendations"
          // viewer showing someone else; never save that under this link.
          return canonical(captured.url) === canonical(link) ? captured : null;
        },
        alreadySaved,
        save: async (url, image) => {
          const file = fileFor(url);
          fs.writeFileSync(file, image);
          // Photos live in a subfolder so the PNG picker only offers screenshots.
          const photoNames: string[] = [];
          if (lastPhotos.length) fs.mkdirSync(path.join(folder, 'photos'), { recursive: true });
          lastPhotos.forEach((photo, index) => {
            const name = path.join('photos', `${baseName(url)}-${index + 1}${photo.blurred ? '-blur' : ''}.${photo.extension}`);
            fs.writeFileSync(path.join(folder, name), photo.bytes);
            photoNames.push(name);
          });
          const savedPhotos = lastPhotos;
          lastPhotos = [];
          fs.writeFileSync(file.replace(/\.png$/, '.json'), JSON.stringify({
            url: canonical(url),
            profileId: matchmakerProfileId(url),
            site: siteOf(url),
            capturedAt: new Date().toISOString(),
            photos: photoNames,
          }, null, 2));
          if (onSaved) await onSaved({ url: canonical(url), image, photos: savedPhotos });
          return file;
        },
        // Human-paced: 4-9s between profiles.
        pause: () => sleep(4000 + Math.random() * 5000),
        isCancelled: () => this.crawlCancelled,
        onProgress: (progress) => this.emit('matchmaker-crawl-progress', progress),
      }, cap);
      return { saved: result.saved.length, skipped: result.skipped, folder, stoppedBecause: result.stoppedBecause, message: result.message };
    } finally {
      this.crawling = false;
    }
  }

  getTabIdForWebContents(wc: WebContents): string | null {
    for (const tab of this.tabs.values()) {
      if (tab.view.webContents === wc) return tab.id;
    }
    return null;
  }

  private snapshotState(): BrowserState {
    if (this.tabOrder.length === 0) return { ...EMPTY_STATE };
    return {
      activeTabId: this.activeTabId,
      tabs: this.tabOrder
        .map((tabId) => this.tabs.get(tabId))
        .filter((tab): tab is BrowserTab => tab != null)
        .map((tab) => this.snapshotTabState(tab)),
    };
  }
}

export const browserViewManager = new BrowserViewManager();
