import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { MatchmakerScreen } from './MatchmakerScreen';

afterEach(cleanup);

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
