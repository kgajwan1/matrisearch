import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserPane } from './BrowserPane';

vi.mock('@/components/browser-pane/browser-tab-rail', () => ({ BrowserTabRail: () => null }));
vi.mock('@/components/kit/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

afterEach(() => {
  cleanup();
  localStorage.removeItem('matchmaker:autoCapture');
  vi.unstubAllGlobals();
});

function browserState(url: string) {
  return {
    activeTabId: 'tab-one',
    tabs: [{ id: 'tab-one', url, title: 'Profile', favicon: null, canGoBack: false, canGoForward: false, loading: false }],
  };
}

function stubBrowser(url: string) {
  const state = browserState(url);
  const invoke = vi.fn(async (channel: string) => channel === 'browser:getState' ? state : { ok: true });
  vi.stubGlobal('ipc', { invoke, on: vi.fn(() => () => undefined) });
  vi.stubGlobal('electronUtils', { getZoomFactor: () => 1 });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  return invoke;
}

it('does not auto-capture until the user opts in', async () => {
  const invoke = stubBrowser('https://www.shaadi.com/profile?profileid=abc');
  render(<BrowserPane onClose={() => undefined} matchmakerAutoCapture />);

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('browser:getState', null));
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', expect.anything());
});

it('captures a supported profile automatically after the opt-in is persisted', async () => {
  localStorage.setItem('matchmaker:autoCapture', '1');
  const invoke = stubBrowser('https://www.jeevansathi.com/profile/matrimonial-123');
  render(<BrowserPane onClose={() => undefined} matchmakerAutoCapture />);

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', { tabId: 'tab-one' }));
});
