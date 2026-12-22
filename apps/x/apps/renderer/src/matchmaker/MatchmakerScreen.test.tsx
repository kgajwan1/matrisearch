import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerScreen } from './MatchmakerScreen';

vi.mock('@/components/browser-pane/BrowserPane', () => ({
  BrowserPane: ({ onClose, matchmakerAutoCapture }: { onClose: () => void; matchmakerAutoCapture?: boolean }) => (
    <button data-matchmaker-auto-capture={matchmakerAutoCapture ? 'enabled' : 'disabled'} onClick={onClose}>Close browser</button>
  ),
}));
vi.mock('./MatchmakerAgentsPanel', () => ({
  MatchmakerAgentsPanel: () => <h1>Live Matchmaker agents</h1>,
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([['Shaadi.com', 'https://www.shaadi.com/'], ['Jeevansathi.com', 'https://www.jeevansathi.com/']])('opens %s in the native browser and returns to the demo', async (name, url) => {
  const invoke = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('ipc', { invoke });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: `Open ${name}` }));
  const browser = await app.findByRole('button', { name: 'Close browser' });
  expect(browser).toHaveAttribute('data-matchmaker-auto-capture', 'enabled');
  fireEvent.click(browser);
  expect(invoke).toHaveBeenCalledWith('browser:newTab', { url });
  expect(app.getByTitle('Cairn: Ranked dashboard')).toBeInTheDocument();
});

it('keeps the demo visible when the native tab cannot open', async () => {
  vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue({ ok: false, error: 'Browser unavailable' }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Open Shaadi.com' }));
  expect(await app.findByRole('alert')).toHaveTextContent('Browser unavailable');
  expect(app.getByTitle('Cairn: Ranked dashboard')).toBeInTheDocument();
});

it('returns directly to the ranked dashboard even when the browser was opened from another screen', async () => {
  vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue({ ok: true }) });
  const app = render(<MatchmakerScreen />);
  fireEvent.change(app.getByLabelText('Demo screen'), { target: { value: 'review' } });
  fireEvent.click(app.getByRole('button', { name: 'Open Shaadi.com' }));
  await app.findByRole('button', { name: 'Close browser' });
  fireEvent.click(app.getByRole('button', { name: 'Back to dashboard' }));
  expect(app.getByTitle('Cairn: Ranked dashboard')).toBeInTheDocument();
});

it('opens the live Matchmaker agent workspace from the demo', () => {
  const app = render(<MatchmakerScreen />);
  fireEvent.click(app.getByRole('button', { name: 'Try live agents' }));
  expect(app.getByRole('heading', { name: 'Live Matchmaker agents' })).toBeInTheDocument();
  fireEvent.click(app.getByRole('button', { name: 'Back to dashboard' }));
  expect(app.getByTitle('Cairn: Ranked dashboard')).toBeInTheDocument();
});

it('opens the ranked dashboard and links pass feedback to the approval preview', () => {
  const app = render(<MatchmakerScreen />);
  const picker = app.getByLabelText('Demo screen');
  for (const [title, action, next] of [
    ['Ranked dashboard', 'Pass', 'feedback'],
    ['Pass feedback', 'My preferences need updating', 'preview'],
    ['Preference preview', 'Approve change', 'approved'],
  ]) {
    const frame = app.getByTitle(`Cairn: ${title}`) as HTMLIFrameElement;
    const page = new DOMParser().parseFromString(frame.srcdoc, 'text/html');
    expect(page.querySelector(`button[data-screen="${next}"]`)?.textContent).toContain(action);
    act(() => window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { cairnScreen: next } })));
    expect(picker).toHaveValue(next);
  }
  fireEvent.change(picker, { target: { value: 'review' } });
  expect(app.getByTitle('Cairn: Interactive candidate workspace')).toBeInTheDocument();
});
