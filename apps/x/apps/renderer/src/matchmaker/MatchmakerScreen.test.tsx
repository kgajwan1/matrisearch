import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerScreen } from './MatchmakerScreen';

vi.mock('@/components/browser-pane/BrowserPane', () => ({
  BrowserPane: ({ onClose, matchmakerAutoCapture }: { onClose: () => void; matchmakerAutoCapture?: boolean }) => (
    <button data-matchmaker-auto-capture={matchmakerAutoCapture ? 'enabled' : 'disabled'} onClick={onClose}>Close browser</button>
  ),
}));
vi.mock('./MatchmakerAgentsPanel', () => ({
  MatchmakerAgentsPanel: ({ onOpenProfile }: { onOpenProfile: (url: string) => void }) => <><h1>Saved candidate workspace</h1><input aria-label="Draft" /><button onClick={() => onOpenProfile('https://my.shaadi.com/profile?profileid=example')}>Open candidate</button></>,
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
