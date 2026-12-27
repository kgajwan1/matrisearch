import { useRef, useState } from 'react';
import { matchmakerJeevansathiShareIdentity, matchmakerSourceFromProfileUrl } from '@x/shared/dist/matchmaker.js';
import { Button } from '@/components/kit/button';
import { BrowserPane } from '@/components/browser-pane/BrowserPane';
import { MatchmakerAgentsPanel } from './MatchmakerAgentsPanel';

const platforms = { 'Shaadi.com': 'https://www.shaadi.com/', 'Jeevansathi.com': 'https://www.jeevansathi.com/' };

export function MatchmakerScreen() {
  const [browserOpen, setBrowserOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const [shareImportStatus, setShareImportStatus] = useState('');
  const [sharing, setSharing] = useState(false);
  // 2026-12-27: at most one share-link tab; a failed one stays open for sign-in.
  const shareTabRef = useRef<string | null>(null);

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

  // Import and send share this one tab.
  async function openProfileTab(url: string) {
    const tab = await window.ipc.invoke('browser:newTab', { url });
    if (!tab.ok || !tab.tabId) throw new Error(tab.error || 'Could not open the profile tab.');
    // Closed only after the new tab exists: the browser keeps its last tab.
    if (shareTabRef.current) await window.ipc.invoke('browser:closeTab', { tabId: shareTabRef.current });
    shareTabRef.current = tab.tabId;
    setBrowserOpen(true);
    return tab.tabId;
  }

  async function closeProfileTab(tabId: string) {
    const closed = await window.ipc.invoke('browser:closeTab', { tabId });
    if (closed.ok) shareTabRef.current = null;
    setBrowserOpen(false);
  }

  async function sendRequest(profileUrl: string, candidateId: string) {
    setShareImportStatus('Opening the profile to send your request. Keep the browser open.');
    setSharing(true);
    try {
      const tabId = await openProfileTab(profileUrl);
      const { status } = await window.ipc.invoke('matchmaker:candidates:sendRequest', { tabId, candidateId });
      // Any other outcome stays on the profile so it can be checked.
      if (status === 'sent' || status === 'already-sent') await closeProfileTab(tabId);
      setShareImportStatus({
        sent: 'Request sent.',
        'already-sent': 'A request was already sent to this profile.',
        'upgrade-required': 'The site requires a paid plan to connect with this profile. Nothing was sent.',
        'not-found': 'No send button was found. Nothing was sent; check the page.',
        unconfirmed: 'The send button was clicked, but the site did not confirm it. Check the page before trying again.',
      }[status]);
    } catch (err) {
      setShareImportStatus(err instanceof Error ? err.message : 'Could not send the request.');
    } finally {
      setSharing(false);
    }
  }

  async function importShareLink(shareUrl: string, replace = false) {
    setShareImportStatus('Opening and importing profile. Keep the browser open until it finishes.');
    // 2026-12-27: the capture needs the browser view on screen, so the ways out
    // of it are blocked until the import settles.
    setSharing(true);
    try {
      // Checked before a tab opens; the main process checks again before saving.
      const source = matchmakerSourceFromProfileUrl(shareUrl);
      const shaadi = source?.kind === 'shaadi';
      const reference = shaadi ? source.reference : matchmakerJeevansathiShareIdentity(shareUrl);
      const store = await window.ipc.invoke('matchmaker:candidates:get', null);
      if (!replace && store.candidates.some((candidate) => candidate.source.reference === reference)) {
        setShareImportStatus('Profile already saved.');
        return { status: 'already-saved' as const, store };
      }
      const tab = await openProfileTab(shareUrl);
      // 2026-12-27: a Shaadi link is the profile page itself, so it uses the same capture as auto-import.
      const result = shaadi
        ? { status: replace ? 'updated' as const : 'imported' as const, store: (await window.ipc.invoke('matchmaker:candidates:importBrowserProfile', { tabId: tab, expectedUrl: shareUrl, ...(replace ? { replace } : {}) })).store }
        : await window.ipc.invoke('matchmaker:candidates:importJeevansathiShare', { tabId: tab, shareUrl, ...(replace ? { replace } : {}) });
      await closeProfileTab(tab);
      setShareImportStatus({ imported: 'Profile imported.', updated: 'Profile re-imported. Analyze it again.', 'already-saved': 'Profile already saved.' }[result.status]);
      return result;
    } catch (err) {
      setShareImportStatus(err instanceof Error ? err.message : 'Could not import the profile.');
      throw err;
    } finally {
      setSharing(false);
    }
  }

  return <main className="flex h-dvh flex-col bg-background text-foreground">
    <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border py-2 pl-24 pr-4 text-sm [-webkit-app-region:drag]">
      <strong>Matchmaker</strong>
      {browserOpen && <Button variant="outline" size="sm" disabled={opening || sharing} className="[-webkit-app-region:no-drag]" onClick={() => setBrowserOpen(false)}>Back to Matchmaker</Button>}
      {Object.entries(platforms).map(([name, url]) => <Button key={name} variant="outline" size="sm" disabled={opening || sharing} className="[-webkit-app-region:no-drag]" onClick={() => void openPlatform(url)}>Open {name}</Button>)}
    </header>
    {error && <p role="alert" className="px-4 py-1 text-destructive">{error}</p>}
    {shareImportStatus && <p role="status" className="px-4 py-1 text-sm">{shareImportStatus}</p>}
    {browserOpen && <BrowserPane onClose={() => { if (!sharing) setBrowserOpen(false); }} matchmakerAutoCapture={!sharing} />}
    {/* Hidden, not unmounted (2026-12-25): opening a profile must not discard unsaved drafts. */}
    <div hidden={browserOpen} className={browserOpen ? undefined : 'contents'}>
      <MatchmakerAgentsPanel active={!browserOpen} onOpenProfile={(url) => void openPlatform(url)} onImportShareLink={importShareLink} onSendRequest={sendRequest} />
    </div>
    <footer className="border-t border-border px-4 py-1 text-xs text-muted-foreground">Candidate text and source screenshots stay in the local Matchmaker store. Local Gemma interprets profile evidence.</footer>
  </main>;
}
