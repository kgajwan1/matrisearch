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
  const listeners = new Map<string, (payload: unknown) => void>();
  const invoke = vi.fn(async (channel: string) => channel === 'browser:getState' ? state : { ok: true });
  const on = vi.fn((channel: string, listener: (payload: unknown) => void) => {
    listeners.set(channel, listener);
    return () => listeners.delete(channel);
  });
  vi.stubGlobal('ipc', { invoke, on });
  vi.stubGlobal('electronUtils', { getZoomFactor: () => 1 });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  return { invoke, emit: (channel: string, payload: unknown) => listeners.get(channel)?.(payload) };
}

it('does not auto-capture until the user opts in', async () => {
  const { invoke } = stubBrowser('https://www.shaadi.com/profile?profileid=abc');
  render(<BrowserPane onClose={() => undefined} matchmakerAutoCapture />);

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('browser:getState', null));
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', expect.anything());
});

it('navigates from the platform site to a profile and captures it after opt-in', async () => {
  localStorage.setItem('matchmaker:autoCapture', '1');
  const { invoke, emit } = stubBrowser('https://www.shaadi.com/');
  render(<BrowserPane onClose={() => undefined} matchmakerAutoCapture />);

  await waitFor(() => expect(invoke).toHaveBeenCalledWith('browser:getState', null));
  expect(invoke).not.toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', expect.anything());
  emit('browser:didUpdateState', browserState('https://www.shaadi.com/profile?profileid=abc'));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', { tabId: 'tab-one' }));
});
