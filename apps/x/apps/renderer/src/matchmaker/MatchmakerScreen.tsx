import { useState } from 'react';
import { Button } from '@/components/kit/button';
import { BrowserPane } from '@/components/browser-pane/BrowserPane';
import { MatchmakerAgentsPanel } from './MatchmakerAgentsPanel';

const platforms = { 'Shaadi.com': 'https://www.shaadi.com/', 'Jeevansathi.com': 'https://www.jeevansathi.com/' };

export function MatchmakerScreen() {
  const [browserOpen, setBrowserOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');

  async function openPlatform(url: string) {
    setError('');
    if (!window.ipc) {
      setError('Open the Cairn desktop app to use the sign-in browser.');
      return;
    }
    setOpening(true);
    try {
      const result = await window.ipc.invoke('browser:newTab', { url });
      if (!result.ok) throw new Error(result.error || 'Could not open the browser tab.');
      setBrowserOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the browser tab.');
    } finally {
      setOpening(false);
    }
  }

  return <main className="flex h-dvh flex-col bg-background text-foreground">
    <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border py-2 pl-24 pr-4 text-sm [-webkit-app-region:drag]">
      <strong>Matchmaker</strong>
      {browserOpen && <Button variant="outline" size="sm" disabled={opening} className="[-webkit-app-region:no-drag]" onClick={() => setBrowserOpen(false)}>Back to Matchmaker</Button>}
      {Object.entries(platforms).map(([name, url]) => <Button key={name} variant="outline" size="sm" disabled={opening} className="[-webkit-app-region:no-drag]" onClick={() => void openPlatform(url)}>Open {name}</Button>)}
    </header>
    {error && <p role="alert" className="px-4 py-1 text-destructive">{error}</p>}
    {browserOpen && <BrowserPane onClose={() => setBrowserOpen(false)} matchmakerAutoCapture />}
    {/* Hidden, not unmounted (2026-12-25): opening a profile must not discard unsaved drafts. */}
    <div hidden={browserOpen} className={browserOpen ? undefined : 'contents'}>
      <MatchmakerAgentsPanel active={!browserOpen} onOpenProfile={(url) => void openPlatform(url)} />
    </div>
    <footer className="border-t border-border px-4 py-1 text-xs text-muted-foreground">Candidate text and source screenshots stay in the local Matchmaker store. Local Gemma interprets profile evidence.</footer>
  </main>;
}
