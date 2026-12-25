import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, RotateCw, X } from 'lucide-react'

// Custom element provided by electron-chrome-extensions (injected via the
// preload script): a row of extension action icons for the given session
// partition, with popup handling built in. Type names resolve against the
// react module's own scope inside this augmentation.
declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'browser-action-list': import('react').DetailedHTMLProps<
        import('react').HTMLAttributes<HTMLElement>,
        HTMLElement
      > & {
        partition?: string
        alignment?: string
      }
    }
  }
}

import type { DisplayMediaRequest, DisplayMediaSource, HttpAuthRequest } from '@x/shared/dist/browser-control.js'
import { isMatchmakerJeevansathiViewerUrl, matchmakerSourceFromProfileUrl } from '@x/shared/dist/matchmaker.js'

import { BrowserTabRail } from '@/components/browser-pane/browser-tab-rail'
import { closeOtherBrowserTabs } from '@/components/browser-pane/browser-tab-actions'
import { toast } from '@/components/kit/toast'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/kit/dialog'
import { Checkbox, Input } from '@/components/kit/input'
import { cn } from '@/lib/utils'
import { PaneHeader, Spinner } from '@/components/kit/page'

/**
 * Embedded browser pane.
 *
 * Renders a transparent placeholder div whose bounds are reported to the
 * main process via `browser:setBounds`. The actual browsing surface is an
 * Electron WebContentsView layered on top of the renderer by the main
 * process — this component only owns the chrome (tabs, address bar, nav
 * buttons) and the sizing/visibility lifecycle.
 */

interface BrowserTabState {
  id: string
  url: string
  title: string
  favicon: string | null
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
}

interface BrowserState {
  activeTabId: string | null
  tabs: BrowserTabState[]
}

const EMPTY_STATE: BrowserState = {
  activeTabId: null,
  tabs: [],
}

const BLOCKING_OVERLAY_SLOTS = new Set([
  'alert-dialog-content',
  'context-menu-content',
  'context-menu-sub-content',
  'dialog-content',
  'dropdown-menu-content',
  'dropdown-menu-sub-content',
  'hover-card-content',
  'popover-content',
  'select-content',
  'sheet-content',
  // The dock's ⌥Tab switcher and Chats/Spaces flyouts (custom overlays, not
  // Radix) — they stamp data-slot/data-state themselves (see dock-sidebar).
  'dock-overlay',
])

interface BrowserPaneProps {
  onClose: () => void
  forceHidden?: boolean
  matchmakerAutoCapture?: boolean
}

const getActiveTab = (state: BrowserState) =>
  state.tabs.find((tab) => tab.id === state.activeTabId) ?? null

const isVisibleOverlayElement = (el: HTMLElement) => {
  const style = window.getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false
  }
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

const hasBlockingOverlay = (doc: Document) => {
  const openContent = doc.querySelectorAll<HTMLElement>('[data-slot][data-state="open"]')
  return Array.from(openContent).some((el) => {
    const slot = el.dataset.slot
    if (!slot || !BLOCKING_OVERLAY_SLOTS.has(slot)) return false
    return isVisibleOverlayElement(el)
  })
}

/**
 * Credential prompt for HTTP basic/proxy auth challenges raised by pages in
 * the embedded browser. Rendered as a regular app dialog: BrowserPane already
 * hides the native WebContentsView whenever a dialog overlay is open, so the
 * prompt is never obscured by the page that triggered it.
 */
function BrowserHttpAuthDialog({
  request,
  onSubmit,
  onCancel,
}: {
  request: HttpAuthRequest
  onSubmit: (username: string, password: string) => void
  onCancel: () => void
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  // Basic auth allows an empty username (token-style `curl -u :TOKEN`), so the
  // only invalid submission is fully empty. The server decides the rest.
  const canSubmit = username.length > 0 || password.length > 0

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    onSubmit(username, password)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Sign in</DialogTitle>
          <DialogDescription>
            {request.isProxy
              ? `The proxy ${request.host} requires a username and password.`
              : `${request.host} requires a username and password.`}
            {request.realm ? ` (${request.realm})` : ''}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <Input
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              Sign in
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Source picker for getDisplayMedia() requests raised by pages in the
 * embedded browser (e.g. Google Meet "Present now"). Mirrors Chrome's share
 * dialog: pick a screen or window, optionally include system audio (screens
 * only — loopback capture is system-wide, so it isn't offered per-window).
 */
function BrowserScreenSharePickerDialog({
  request,
  onSubmit,
  onCancel,
}: {
  request: DisplayMediaRequest
  onSubmit: (sourceId: string, audio: boolean) => void
  onCancel: () => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [shareAudio, setShareAudio] = useState(false)

  const screens = request.sources.filter((source) => source.kind === 'screen')
  const windows = request.sources.filter((source) => source.kind === 'window')
  const selected = request.sources.find((source) => source.id === selectedId) ?? null
  const audioAvailable = selected?.kind === 'screen'

  const renderSources = (sources: DisplayMediaSource[]) => (
    <div className="grid grid-cols-3 gap-2">
      {sources.map((source) => (
        <RowButton
          key={source.id}
          type="button"
          onClick={() => setSelectedId(source.id)}
          selected={source.id === selectedId}
          className="flex min-w-0 flex-col gap-1.5 p-1.5"
        >
          <div className="flex h-20 items-center justify-center overflow-hidden rounded-xs bg-muted">
            {source.thumbnailDataUrl ? (
              <img
                src={source.thumbnailDataUrl}
                alt=""
                className="max-h-full max-w-full object-contain"
              />
            ) : null}
          </div>
          <div className="flex min-w-0 items-center gap-1">
            {source.appIconDataUrl ? (
              <img src={source.appIconDataUrl} alt="" className="size-3.5 shrink-0" />
            ) : null}
            <span className="truncate text-sm text-foreground">{source.name}</span>
          </div>
        </RowButton>
      ))}
    </div>
  )

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Share your screen</DialogTitle>
          <DialogDescription>
            Choose what to share with this site.
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto pr-1">
          {screens.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-muted-foreground">Screens</span>
              {renderSources(screens)}
            </div>
          )}
          {windows.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-muted-foreground">Windows</span>
              {renderSources(windows)}
            </div>
          )}
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <label
            className={cn(
              'flex items-center gap-2 text-sm',
              audioAvailable ? 'text-foreground' : 'text-ink-faint',
            )}
          >
            <Checkbox
              checked={audioAvailable && shareAudio}
              disabled={!audioAvailable}
              onChange={(e) => setShareAudio(e.target.checked)}
            />
            Also share system audio
          </label>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!selected}
              onClick={() => {
                if (!selected) return
                onSubmit(selected.id, audioAvailable && shareAudio)
              }}
            >
              Share
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function BrowserPane({ onClose, forceHidden = false, matchmakerAutoCapture = false }: BrowserPaneProps) {
  const [state, setState] = useState<BrowserState>(EMPTY_STATE)
  const [addressValue, setAddressValue] = useState('')
  const [autoCaptureEnabled, setAutoCaptureEnabled] = useState(() => localStorage.getItem('matchmaker:autoCapture') === '1')
  const [crawling, setCrawling] = useState(false)
  const [crawlProgress, setCrawlProgress] = useState<{ phase: 'collecting' | 'capturing'; saved: number; skipped: number; target: number } | null>(null)
  const [authQueue, setAuthQueue] = useState<HttpAuthRequest[]>([])
  const [displayMediaQueue, setDisplayMediaQueue] = useState<DisplayMediaRequest[]>([])
  // The vertical-tabs rail: starts collapsed, opens on an explicit click on
  // the edge strip, and the choice sticks per machine — the same persisted
  // pattern as the Spaces rail (see spaces-view.tsx).
  const [railOpen, setRailOpen] = useState(() => localStorage.getItem('browser:railOpen') === '1')

  const activeTabIdRef = useRef<string | null>(null)
  const capturedProfileUrlsRef = useRef(new Set<string>())
  const addressFocusedRef = useRef(false)
  const viewportRef = useRef<HTMLDivElement>(null)
  const lastBoundsRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const viewVisibleRef = useRef(false)

  const activeTab = getActiveTab(state)

  useEffect(() => {
    if (!matchmakerAutoCapture || !autoCaptureEnabled || !activeTab || activeTab.loading) return
    const source = matchmakerSourceFromProfileUrl(activeTab.url)
    if (!source || capturedProfileUrlsRef.current.has(activeTab.url)) return

    capturedProfileUrlsRef.current.add(activeTab.url)
    // 2026-12-24: a capture run drives this tab itself; importing the same page
    // at once makes both attach the debugger and fail. The run saves the PNG.
    if (crawling) return
    void window.ipc.invoke('matchmaker:candidates:importBrowserProfile', { tabId: activeTab.id })
      .then(() => toast.success(`${source.label.replace(' profile screenshot', '')} profile captured`))
      .catch((error) => {
        capturedProfileUrlsRef.current.delete(activeTab.url)
        toast.error(error instanceof Error ? error.message : 'Could not capture the profile screenshot')
      })
  }, [activeTab, autoCaptureEnabled, matchmakerAutoCapture, crawling])

  // 2026-12-24: the Jeevansathi Matches viewer never changes URL as you swipe,
  // so the effect above cannot see new profiles there. While Auto-import is on
  // and that page is open, ask the main process every 3 s which card is showing;
  // it saves a card it has not seen and ignores the rest. One error toast per
  // distinct message, so a persistent failure does not repeat every poll.
  const viewerTabId = matchmakerAutoCapture && autoCaptureEnabled && activeTab && !activeTab.loading
    && isMatchmakerJeevansathiViewerUrl(activeTab.url) ? activeTab.id : null
  useEffect(() => {
    if (!viewerTabId || crawling) return
    let lastError = ''
    // One id per run of this effect: cleanup tells the main process to drop any
    // capture of this run that is still in its delay or OCR.
    const sessionId = crypto.randomUUID()
    const report = (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Could not capture the profile card'
      if (message !== lastError) toast.error(message)
      lastError = message
    }
    const poll = () => {
      // invoke() can throw before returning a promise (e.g. a stale preload that
      // does not know the channel); an effect must never let that reach React.
      try {
        void window.ipc.invoke('matchmaker:candidates:importJeevansathiViewer', { tabId: viewerTabId, sessionId })
          .then((result) => {
            lastError = ''
            if (result.status === 'imported') toast.success('Jeevansathi profile captured')
          })
          .catch(report)
      } catch (error) {
        report(error)
      }
    }
    poll()
    const timer = setInterval(poll, 3000)
    return () => {
      clearInterval(timer)
      try {
        void window.ipc.invoke('matchmaker:candidates:stopJeevansathiViewer', { sessionId }).catch(() => undefined)
      } catch { /* a stale preload has nothing to stop */ }
    }
  }, [viewerTabId, crawling])

  // 2026-12-24: capture-only run over the profile links on the current results
  // page; screenshots land in ~/Downloads/Matchmaker.
  useEffect(() => window.ipc.on('matchmaker:crawl:progress', (progress) => setCrawlProgress(progress)), [])

  const runCrawl = useCallback(async () => {
    setCrawling(true)
    setCrawlProgress({ phase: 'collecting', saved: 0, skipped: 0, target: 25 })
    try {
      const r = await window.ipc.invoke('matchmaker:crawl:run', { cap: 25 })
      const summary = `Saved ${r.saved} screenshot${r.saved === 1 ? '' : 's'} to ${r.folder}${r.skipped ? ` (${r.skipped} already saved)` : ''}.`
      if (r.stoppedBecause === 'blocked' || r.stoppedBecause === 'error') toast.error(`${r.message ?? 'Stopped.'} ${summary}`)
      else toast.success(summary)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Capture run failed')
    } finally {
      setCrawling(false)
      setCrawlProgress(null)
    }
  }, [])

  const applyState = useCallback((next: BrowserState) => {
    const previousActiveTabId = activeTabIdRef.current
    activeTabIdRef.current = next.activeTabId
    setState(next)

    const nextActiveTab = getActiveTab(next)
    if (!addressFocusedRef.current || next.activeTabId !== previousActiveTabId) {
      setAddressValue(nextActiveTab?.url ?? '')
    }
  }, [])

  useEffect(() => {
    const cleanup = window.ipc.on('browser:didUpdateState', (incoming) => {
      applyState(incoming as BrowserState)
    })

    void window.ipc.invoke('browser:getState', null).then((initial) => {
      applyState(initial as BrowserState)
    })

    return cleanup
  }, [applyState])

  // Mirror of authQueue for the unmount handler, which must read the latest
  // queue without re-subscribing on every change.
  const authQueueRef = useRef<HttpAuthRequest[]>([])
  useEffect(() => {
    authQueueRef.current = authQueue
  }, [authQueue])

  useEffect(() => {
    const offRequest = window.ipc.on('browser:httpAuthRequest', (incoming) => {
      setAuthQueue((queue) => [...queue, incoming as HttpAuthRequest])
    })
    // Main resolved a challenge on its own (timeout, or its tab/window was
    // destroyed) — drop the corresponding dialog so it can't linger over an
    // unrelated page with a submit that would no-op.
    const offResolved = window.ipc.on('browser:httpAuthResolved', (incoming) => {
      const { requestId } = incoming as { requestId: string }
      setAuthQueue((queue) => queue.filter((request) => request.requestId !== requestId))
    })
    return () => {
      offRequest()
      offResolved()
      // Cancel anything still pending so the main-process login callbacks and
      // timers are freed immediately instead of waiting out the timeout.
      for (const request of authQueueRef.current) {
        void window.ipc.invoke('browser:httpAuthResponse', { requestId: request.requestId })
      }
    }
  }, [])

  const respondToAuth = useCallback(
    (requestId: string, credentials: { username: string; password: string } | null) => {
      setAuthQueue((queue) => queue.filter((request) => request.requestId !== requestId))
      // Omit username to cancel; include it (even empty) to submit.
      void window.ipc.invoke(
        'browser:httpAuthResponse',
        credentials
          ? { requestId, username: credentials.username, password: credentials.password }
          : { requestId },
      )
    },
    [],
  )

  const activeAuthRequest = authQueue[0] ?? null

  // Same lifecycle as the auth queue: push on request, prune on main-side
  // resolution (timeout / window teardown), cancel leftovers on unmount so
  // the main-process callbacks and timers are freed immediately.
  const displayMediaQueueRef = useRef<DisplayMediaRequest[]>([])
  useEffect(() => {
    displayMediaQueueRef.current = displayMediaQueue
  }, [displayMediaQueue])

  useEffect(() => {
    const offRequest = window.ipc.on('browser:displayMediaRequest', (incoming) => {
      setDisplayMediaQueue((queue) => [...queue, incoming as DisplayMediaRequest])
    })
    const offResolved = window.ipc.on('browser:displayMediaResolved', (incoming) => {
      const { requestId } = incoming as { requestId: string }
      setDisplayMediaQueue((queue) => queue.filter((request) => request.requestId !== requestId))
    })
    return () => {
      offRequest()
      offResolved()
      for (const request of displayMediaQueueRef.current) {
        void window.ipc.invoke('browser:displayMediaResponse', { requestId: request.requestId })
      }
    }
  }, [])

  const respondToDisplayMedia = useCallback(
    (requestId: string, choice: { sourceId: string; audio: boolean } | null) => {
      setDisplayMediaQueue((queue) => queue.filter((request) => request.requestId !== requestId))
      // Omit sourceId to cancel; include it to share the chosen source.
      void window.ipc.invoke(
        'browser:displayMediaResponse',
        choice
          ? { requestId, sourceId: choice.sourceId, audio: choice.audio }
          : { requestId },
      )
    },
    [],
  )

  const activeDisplayMediaRequest = displayMediaQueue[0] ?? null

  const setViewVisible = useCallback((visible: boolean) => {
    if (viewVisibleRef.current === visible) return
    viewVisibleRef.current = visible
    void window.ipc.invoke('browser:setVisible', { visible })
  }, [])

  const measureBounds = useCallback(() => {
    const el = viewportRef.current
    if (!el) return null

    const zoomFactor = Math.max(window.electronUtils.getZoomFactor(), 0.01)
    const rect = el.getBoundingClientRect()
    const chatSidebar = el.ownerDocument.querySelector<HTMLElement>('[data-chat-sidebar-root]')
    const chatSidebarRect = chatSidebar?.getBoundingClientRect()
    const clampedRightCss = chatSidebarRect && chatSidebarRect.width > 0
      ? Math.min(rect.right, chatSidebarRect.left)
      : rect.right

    // `getBoundingClientRect()` is reported in zoomed CSS pixels. Electron's
    // native view bounds are in unzoomed window coordinates, so convert back
    // using the renderer zoom factor before calling into the main process.
    const left = Math.ceil(rect.left * zoomFactor)
    const top = Math.ceil(rect.top * zoomFactor)
    const right = Math.floor(clampedRightCss * zoomFactor)
    const dock = el.ownerDocument.querySelector<HTMLElement>('[data-assistant-dock]')
    const bottom = Math.floor(Math.min(rect.bottom, dock?.getBoundingClientRect().top ?? rect.bottom) * zoomFactor)
    const width = right - left
    const height = bottom - top

    if (width <= 0 || height <= 0) return null

    return {
      x: left,
      y: top,
      width,
      height,
    }
  }, [])

  const pushBounds = useCallback((bounds: { x: number; y: number; width: number; height: number }) => {
    const last = lastBoundsRef.current
    if (
      last &&
      last.x === bounds.x &&
      last.y === bounds.y &&
      last.width === bounds.width &&
      last.height === bounds.height
    ) {
      return bounds
    }
    lastBoundsRef.current = bounds
    void window.ipc.invoke('browser:setBounds', bounds)
    return bounds
  }, [])

  const syncView = useCallback(() => {
    if (forceHidden) {
      lastBoundsRef.current = null
      setViewVisible(false)
      return null
    }

    const doc = viewportRef.current?.ownerDocument
    if (doc && hasBlockingOverlay(doc)) {
      lastBoundsRef.current = null
      setViewVisible(false)
      return null
    }

    const bounds = measureBounds()
    if (!bounds) {
      lastBoundsRef.current = null
      setViewVisible(false)
      return null
    }
    pushBounds(bounds)
    setViewVisible(true)
    return bounds
  }, [forceHidden, measureBounds, pushBounds, setViewVisible])

  useEffect(() => {
    syncView()
  }, [activeTab?.id, activeTab?.loading, activeTab?.url, syncView])

  useEffect(() => {
    let cancelled = false
    const rafId = requestAnimationFrame(() => {
      if (cancelled) return
      syncView()
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(rafId)
      lastBoundsRef.current = null
      // Force the hide, bypassing the ref-equality guard: an earlier hide
      // request may have been lost while the ref already reads hidden — the
      // native view must never outlive this pane.
      viewVisibleRef.current = false
      void window.ipc.invoke('browser:setVisible', { visible: false })
    }
  }, [setViewVisible, syncView])

  useEffect(() => {
    const el = viewportRef.current
    if (!el) return

    const sidebarInset = el.closest<HTMLElement>('[data-slot="sidebar-inset"]')
    const chatSidebar = el.ownerDocument.querySelector<HTMLElement>('[data-chat-sidebar-root]')
    const documentElement = el.ownerDocument.documentElement

    let pendingRaf: number | null = null
    const schedule = () => {
      if (pendingRaf !== null) return
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = null
        syncView()
      })
    }

    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    if (sidebarInset) ro.observe(sidebarInset)
    if (chatSidebar) ro.observe(chatSidebar)
    ro.observe(documentElement)

    return () => {
      if (pendingRaf !== null) cancelAnimationFrame(pendingRaf)
      ro.disconnect()
    }
  }, [syncView])

  useEffect(() => {
    const doc = viewportRef.current?.ownerDocument
    if (!doc?.body) return

    let pendingRaf: number | null = null
    const schedule = () => {
      if (pendingRaf !== null) return
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = null
        syncView()
      })
    }

    const observer = new MutationObserver(schedule)
    observer.observe(doc.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state', 'style', 'hidden', 'aria-hidden', 'open'],
    })

    return () => {
      if (pendingRaf !== null) cancelAnimationFrame(pendingRaf)
      observer.disconnect()
    }
  }, [syncView])

  const handleNewTab = useCallback(() => {
    void window.ipc.invoke('browser:newTab', {}).then((res) => {
      const result = res as { ok: boolean; error?: string }
      if (!result.ok && result.error) {
        console.error('browser:newTab failed', result.error)
      }
    })
  }, [])

  const handleSwitchTab = useCallback((tabId: string) => {
    void window.ipc.invoke('browser:switchTab', { tabId })
  }, [])

  const handleCloseTab = useCallback((tabId: string) => {
    void window.ipc.invoke('browser:closeTab', { tabId })
  }, [])

  const handleCloseOtherTabs = useCallback((tabId: string) => {
    void closeOtherBrowserTabs(tabId).catch((error) => {
      toast.error(error instanceof Error ? error.message : 'Could not close browser tabs')
    })
  }, [])

  const handleReloadTab = useCallback((tabId: string) => {
    void window.ipc.invoke('browser:reload', { tabId }).catch(() => toast.error('Could not reload tab'))
  }, [])

  const handleDuplicateTab = useCallback((url: string) => {
    void window.ipc.invoke('browser:newTab', { url }).then((result) => {
      if (!result.ok) toast.error(result.error ?? 'Could not duplicate tab')
    }).catch(() => toast.error('Could not duplicate tab'))
  }, [])

  const toggleRail = useCallback(() => {
    const next = !railOpen
    localStorage.setItem('browser:railOpen', next ? '1' : '0')
    setRailOpen(next)
  }, [railOpen])

  const handleSubmitAddress = useCallback((e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = addressValue.trim()
    if (!trimmed) return
    void window.ipc.invoke('browser:navigate', { url: trimmed }).then((res) => {
      const result = res as { ok: boolean; error?: string }
      if (!result.ok && result.error) {
        console.error('browser:navigate failed', result.error)
      }
    })
  }, [addressValue])

  const handleBack = useCallback(() => {
    void window.ipc.invoke('browser:back', null)
  }, [])

  const handleForward = useCallback(() => {
    void window.ipc.invoke('browser:forward', null)
  }, [])

  const handleReload = useCallback(() => {
    void window.ipc.invoke('browser:reload', null)
  }, [])

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background">
      <BrowserTabRail
        tabs={state.tabs}
        activeTabId={state.activeTabId}
        open={railOpen}
        onTogglePin={toggleRail}
        onSwitchTab={handleSwitchTab}
        onCloseTab={handleCloseTab}
        onCloseOtherTabs={handleCloseOtherTabs}
        onReloadTab={handleReloadTab}
        onDuplicateTab={handleDuplicateTab}
        onNewTab={handleNewTab}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PaneHeader className="field-on-ground gap-1 bg-sidebar px-2">
          <IconButton
            type="button"
            onClick={handleBack}
            disabled={!activeTab?.canGoBack}
            label="Back"
          >
            <ArrowLeft />
          </IconButton>
          <IconButton
            type="button"
            onClick={handleForward}
            disabled={!activeTab?.canGoForward}
            label="Forward"
          >
            <ArrowRight />
          </IconButton>
          <IconButton
            type="button"
            onClick={handleReload}
            disabled={!activeTab}
            label="Reload"
          >
            {activeTab?.loading ? (
              <Spinner size="md" />
            ) : (
              <RotateCw />
            )}
          </IconButton>
          <form onSubmit={handleSubmitAddress} className="flex-1 min-w-0">
            <Input
              type="text"
              size="sm"
              value={addressValue}
              onChange={(e) => setAddressValue(e.target.value)}
              onFocus={(e) => {
                addressFocusedRef.current = true
                e.currentTarget.select()
              }}
              onBlur={() => {
                addressFocusedRef.current = false
                setAddressValue(activeTab?.url ?? '')
              }}
              placeholder="Enter URL or search..."
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
            />
          </form>
          {matchmakerAutoCapture && (
            <label className="flex shrink-0 items-center gap-1 text-xs" title="Capture supported profile pages you visit and parse them with local Gemma.">
              <Checkbox
                aria-label="Automatically capture Matchmaker profile pages"
                checked={autoCaptureEnabled}
                onChange={(event) => {
                  const enabled = event.target.checked
                  localStorage.setItem('matchmaker:autoCapture', enabled ? '1' : '0')
                  setAutoCaptureEnabled(enabled)
                }}
              />
              Auto-import profiles
            </label>
          )}
          {matchmakerAutoCapture && (
            <Button
              type="button"
              className="shrink-0"
              tooltip="On Shaadi.com, goes through your New Matches and My Matches and saves a full-page screenshot of up to 25 new profiles to Downloads/Matchmaker. Elsewhere, uses the profile links on the current page. Stops at captchas or login pages."
              onClick={() => { if (crawling) void window.ipc.invoke('matchmaker:crawl:stop', null); else void runCrawl() }}
            >
              {crawling
                ? `Stop · ${crawlProgress?.phase === 'collecting' ? 'finding profiles…' : `${crawlProgress?.saved ?? 0} / ${crawlProgress?.target ?? 25}`}`
                : 'Capture 25 profiles'}
            </Button>
          )}
          <browser-action-list
            partition="persist:rowboat-browser"
            alignment="bottom right"
            className="ml-1 flex shrink-0 items-center"
          />
          <IconButton
            type="button"
            onClick={onClose}
            className="ml-1 shrink-0"
            label="Close browser"
          >
            <X />
          </IconButton>
        </PaneHeader>

        <div
          ref={viewportRef}
          className="relative min-h-0 min-w-0 flex-1"
          data-browser-viewport
        />
      </div>

      {activeAuthRequest && (
        <BrowserHttpAuthDialog
          key={activeAuthRequest.requestId}
          request={activeAuthRequest}
          onSubmit={(username, password) =>
            respondToAuth(activeAuthRequest.requestId, { username, password })
          }
          onCancel={() => respondToAuth(activeAuthRequest.requestId, null)}
        />
      )}

      {!activeAuthRequest && activeDisplayMediaRequest && (
        <BrowserScreenSharePickerDialog
          key={activeDisplayMediaRequest.requestId}
          request={activeDisplayMediaRequest}
          onSubmit={(sourceId, audio) =>
            respondToDisplayMedia(activeDisplayMediaRequest.requestId, { sourceId, audio })
          }
          onCancel={() => respondToDisplayMedia(activeDisplayMediaRequest.requestId, null)}
        />
      )}
    </div>
  )
}
