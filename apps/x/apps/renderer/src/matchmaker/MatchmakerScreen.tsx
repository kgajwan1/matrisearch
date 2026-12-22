import { useEffect, useMemo, useRef, useState } from 'react';
import { NativeSelect } from '@/components/kit/input';
import { Button } from '@/components/kit/button';
import { BrowserPane } from '@/components/browser-pane/BrowserPane';
import { MatchmakerAgentsPanel } from './MatchmakerAgentsPanel';
import styles from './demo.css?inline';
import controls from './controls.js?raw';

const screens = {
  dashboard: 'Ranked dashboard', feedback: 'Pass feedback', correction: 'Fact correction · Leila',
  preview: 'Preference preview', approved: 'After approval', dismissed: 'After dismissal',
  compare: 'Compare Daniel and Tomas', profile: 'Profile & Preferences', intake: 'Intake · conflicting sources',
  offline: 'Intake · offline', review: 'Interactive candidate workspace',
};
type Screen = keyof typeof screens;
const documents = import.meta.glob<string>('./*.html', { eager: true, query: '?raw', import: 'default' });
const platforms = { 'Shaadi.com': 'https://www.shaadi.com/', 'Jeevansathi.com': 'https://www.jeevansathi.com/' };
function isScreen(value: unknown): value is Screen {
  return typeof value === 'string' && Object.hasOwn(screens, value);
}

export function MatchmakerScreen() {
  const [screen, setScreen] = useState<Screen>('dashboard');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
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
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    function navigate(event: MessageEvent) {
      if (frame.current && event.source === frame.current.contentWindow && isScreen(event.data?.cairnScreen)) {
        setScreen(event.data.cairnScreen);
      }
    }
    window.addEventListener('message', navigate);
    return () => window.removeEventListener('message', navigate);
  }, []);
  const page = useMemo(() => {
    const body = documents[`./${screen}.html`];
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${screens[screen]}</title><style>${styles}</style></head>${body.replace('</body>', () => `<script>${controls}</script></body>`)}</html>`;
  }, [screen]);

  return <main className="flex h-dvh flex-col bg-background text-foreground">
    <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border py-2 pl-24 pr-4 text-sm [-webkit-app-region:drag]">
      <strong>Cairn</strong>
      {(browserOpen || screen !== 'dashboard' || agentsOpen) && <Button variant="outline" size="sm" disabled={opening} className="[-webkit-app-region:no-drag]" onClick={() => { setBrowserOpen(false); setAgentsOpen(false); setScreen('dashboard'); setError(''); }}>Back to dashboard</Button>}
      {Object.entries(platforms).map(([name, url]) => <Button key={name} variant="outline" size="sm" disabled={opening} className="[-webkit-app-region:no-drag]" onClick={() => void openPlatform(url)}>Open {name}</Button>)}
      {!browserOpen && <Button variant={agentsOpen ? 'default' : 'outline'} size="sm" className="ml-auto [-webkit-app-region:no-drag]" onClick={() => setAgentsOpen((open) => !open)}>{agentsOpen ? 'Live agents' : 'Try live agents'}</Button>}
      {!browserOpen && !agentsOpen && <label className="flex items-center gap-2 [-webkit-app-region:no-drag]">Demo screen
        <NativeSelect value={screen} onChange={e => { if (isScreen(e.target.value)) setScreen(e.target.value); }}>
          {Object.entries(screens).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </NativeSelect>
      </label>}
    </header>
    {error && <p role="alert" className="px-4 py-1 text-destructive">{error}</p>}
    {browserOpen ? <BrowserPane onClose={() => setBrowserOpen(false)} matchmakerAutoCapture /> : agentsOpen ? <MatchmakerAgentsPanel /> : <iframe ref={frame} key={screen} title={`Cairn: ${screens[screen]}`} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={page} className="block min-h-0 w-full flex-1 border-0" />}
    <footer className="border-t border-border px-4 py-1 text-xs text-muted-foreground">{browserOpen ? 'Live website. Sign in directly; opt in to automatically capture supported profile pages for local parsing.' : agentsOpen ? 'Live Gemma analysis uses the selected Ollama model. Compatibility scoring and ranking remain unconnected.' : 'Fictional profiles. Gemma, scoring, imports and saving are simulated. Dimmed controls are illustrative.'}</footer>
  </main>;
}
