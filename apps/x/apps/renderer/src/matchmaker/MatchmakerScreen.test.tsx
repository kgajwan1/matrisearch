import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerScreen } from './MatchmakerScreen';

vi.mock('@/components/browser-pane/BrowserPane', () => ({
  BrowserPane: ({ onClose, matchmakerAutoCapture }: { onClose: () => void; matchmakerAutoCapture?: boolean }) => (
    <button data-matchmaker-auto-capture={matchmakerAutoCapture ? 'enabled' : 'disabled'} onClick={onClose}>Close browser</button>
  ),
}));
vi.mock('./MatchmakerAgentsPanel', () => ({
  MatchmakerAgentsPanel: ({ onOpenProfile, onImportShareLink, onSendRequest }: { onSendRequest: (url: string, candidateId: string) => Promise<void>; onOpenProfile: (url: string) => void; onImportShareLink: (url: string, replace?: boolean) => Promise<unknown> }) => <><h1>Saved candidate workspace</h1><input aria-label="Draft" /><button onClick={() => onOpenProfile('https://my.shaadi.com/profile?profileid=example')}>Open candidate</button><button onClick={() => void onImportShareLink('https://www.jeevansathi.com/e/a10/50/?username=TEST1234').catch(() => undefined)}>Import share</button><button onClick={() => void onImportShareLink('https://www.jeevansathi.com/e/a10/50/?username=TEST1234', true)}>Re-import share</button><button onClick={() => void onImportShareLink('https://www.shaadi.com/profile?profileid=ABC123456')}>Import Shaadi link</button><button onClick={() => void onImportShareLink('https://www.shaadi.com/profile?profileid=ABC123456', true)}>Re-import Shaadi link</button><button onClick={() => void onSendRequest('https://www.shaadi.com/profile?profileid=ABC123456', 'c1')}>Send request</button></>,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([['Shaadi.com', 'https://www.shaadi.com/'], ['Jeevansathi.com', 'https://www.jeevansathi.com/']])('opens %s in the native browser and returns to the real workspace', async (name, url) => {
  const invoke = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('ipc', { invoke });
  const app = render(<MatchmakerScreen />);
  expect(app.getByRole('heading', { name: 'Saved candidate workspace' })).toBeInTheDocument();
  fireEvent.click(app.getByRole('button', { name: `Open ${name}` }));
  const browser = await app.findByRole('button', { name: 'Close browser' });
  expect(browser).toHaveAttribute('data-matchmaker-auto-capture', 'enabled');
  fireEvent.click(browser);
  expect(invoke).toHaveBeenCalledWith('browser:newTab', { url });
  expect(app.getByRole('heading', { name: 'Saved candidate workspace' })).toBeInTheDocument();
});

it('keeps the saved candidate workspace visible when the native tab cannot open', async () => {
  vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue({ ok: false, error: 'Browser unavailable' }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Open Shaadi.com' }));
  expect(await app.findByRole('alert')).toHaveTextContent('Browser unavailable');
  expect(app.getByRole('heading', { name: 'Saved candidate workspace' })).toBeInTheDocument();
});

it('opens a saved profile in the embedded browser', async () => {
  const invoke = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('ipc', { invoke });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Open candidate' }));
  expect(await app.findByRole('button', { name: 'Close browser' })).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('browser:newTab', { url: 'https://my.shaadi.com/profile?profileid=example' });
});

it('keeps unsaved drafts while the browser is open', async () => {
  vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue({ ok: true }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.change(app.getByRole('textbox', { name: 'Draft' }), { target: { value: 'Unsaved' } });
  fireEvent.click(app.getByRole('button', { name: 'Open candidate' }));
  fireEvent.click(await app.findByRole('button', { name: 'Back to Matchmaker' }));
  expect(app.getByRole('textbox', { name: 'Draft' })).toHaveValue('Unsaved');
  expect(app.getByRole('textbox', { name: 'Draft' })).toBeVisible();
});

const shareUrl = 'https://www.jeevansathi.com/e/a10/50/?username=TEST1234';

function stubShareIpc({ saved = false, importProfile = async (): Promise<unknown> => ({ status: 'imported', store: {} }) } = {}) {
  let tabs = 0;
  const invoke = vi.fn(async (...[channel]: [string, unknown?]) => {
    if (channel === 'matchmaker:candidates:get') return { candidates: saved ? [{ source: { reference: 'jeevansathi-share:TEST1234' } }] : [] };
    if (channel === 'browser:newTab') return { ok: true, tabId: `share-tab-${++tabs}` };
    if (channel === 'browser:closeTab') return { ok: true };
    return importProfile();
  });
  vi.stubGlobal('ipc', { invoke });
  return invoke;
}

it('imports the share link in its own tab, then closes it and returns', async () => {
  const invoke = stubShareIpc();
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Import share' }));
  expect(await app.findByText('Profile imported.')).toBeInTheDocument();
  expect(app.queryByRole('button', { name: 'Close browser' })).not.toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importJeevansathiShare', { tabId: 'share-tab-1', shareUrl });
  expect(invoke).toHaveBeenCalledWith('browser:closeTab', { tabId: 'share-tab-1' });
});

it('does not open a tab for a profile that is already saved', async () => {
  const invoke = stubShareIpc({ saved: true });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Import share' }));
  expect(await app.findByText('Profile already saved.')).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalledWith('browser:newTab', expect.anything());
});

it('blocks leaving the browser while a share link is importing', async () => {
  let finish: (value: unknown) => void = () => undefined;
  stubShareIpc({ importProfile: () => new Promise((resolve) => { finish = resolve; }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Import share' }));
  fireEvent.click(await app.findByRole('button', { name: 'Close browser' }));
  expect(app.getByRole('button', { name: 'Close browser' })).toBeInTheDocument();
  expect(app.getByRole('button', { name: 'Back to Matchmaker' })).toBeDisabled();
  expect(app.getByRole('button', { name: 'Open Shaadi.com' })).toBeDisabled();
  finish({ status: 'imported', store: {} });
  expect(await app.findByText('Profile imported.')).toBeInTheDocument();
});

it('keeps a failed tab for sign-in and replaces it on retry', async () => {
  const importProfile = vi.fn().mockRejectedValueOnce(new Error('Login required')).mockResolvedValue({ status: 'imported', store: {} });
  const invoke = stubShareIpc({ importProfile });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Import share' }));
  expect(await app.findByText('Login required')).toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalledWith('browser:closeTab', expect.anything());
  fireEvent.click(app.getByRole('button', { name: 'Back to Matchmaker' }));
  fireEvent.click(app.getByRole('button', { name: 'Import share' }));
  expect(await app.findByText('Profile imported.')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('browser:closeTab', { tabId: 'share-tab-1' });
});

it('re-imports an already saved profile when asked to replace it', async () => {
  const invoke = stubShareIpc({ saved: true, importProfile: async () => ({ status: 'updated', store: {} }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Re-import share' }));
  expect(await app.findByText('Profile re-imported. Analyze it again.')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importJeevansathiShare', { tabId: 'share-tab-1', shareUrl, replace: true });
});

it('imports a Shaadi profile link with auto-import paused', async () => {
  let finish: (value: unknown) => void = () => undefined;
  const invoke = stubShareIpc({ importProfile: () => new Promise((resolve) => { finish = resolve; }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Import Shaadi link' }));
  expect(await app.findByRole('button', { name: 'Close browser' })).toHaveAttribute('data-matchmaker-auto-capture', 'disabled');
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', { tabId: 'share-tab-1', expectedUrl: 'https://www.shaadi.com/profile?profileid=ABC123456' });
  finish({ store: {} });
  expect(await app.findByText('Profile imported.')).toBeInTheDocument();
});

it('re-imports a Shaadi profile', async () => {
  const invoke = stubShareIpc({ importProfile: async () => ({ store: {} }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Re-import Shaadi link' }));
  expect(await app.findByText('Profile re-imported. Analyze it again.')).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:importBrowserProfile', { tabId: 'share-tab-1', expectedUrl: 'https://www.shaadi.com/profile?profileid=ABC123456', replace: true });
});

it.each([
  ['sent', 'Request sent.', true],
  ['unconfirmed', /did not confirm it/, false],
] as const)('closes the tab only when the request is confirmed (%s)', async (status, message, closes) => {
  const invoke = vi.fn(async (...[channel]: [string, unknown?]) => channel === 'browser:newTab' ? { ok: true, tabId: 'send-tab' }
    : channel === 'browser:closeTab' ? { ok: true } : { status });
  vi.stubGlobal('ipc', { invoke });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Send request' }));
  expect(await app.findByText(message)).toBeInTheDocument();
  expect(invoke).toHaveBeenCalledWith('matchmaker:candidates:sendRequest', { tabId: 'send-tab', candidateId: 'c1' });
  expect(invoke.mock.calls.some(([channel]) => channel === 'browser:closeTab')).toBe(closes);
});
