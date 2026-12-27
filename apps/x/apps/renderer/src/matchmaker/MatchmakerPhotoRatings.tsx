import { useEffect, useState } from 'react';
import { MATCHMAKER_MIN_RATINGS, type MatchmakerRatingState } from '@x/shared/dist/matchmaker-attractiveness.js';
import { Button } from '@/components/kit/button';
import { Card } from '@/components/kit/card';
import { SectionTitle } from '@/components/kit/page';
import { BadPhotoError, createClipEmbedder } from './clip-embedder';
import { trainInWorker } from './rating-trainer';

const SCORES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const plural = (count: number) => `${count} photo${count === 1 ? '' : 's'}`;

// The same decoder the CLIP worker uses.
async function canDecode(dataUrl: string): Promise<boolean> {
  try {
    (await createImageBitmap(await (await fetch(dataUrl)).blob())).close();
    return true;
  } catch {
    return false;
  }
}

// 2026-12-27: predictions are never shown beside the photo being rated, so they
// cannot steer the ratings the model learns from.
export function MatchmakerPhotoRatings({ active }: { active: boolean }) {
  const [state, setState] = useState<MatchmakerRatingState | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [image, setImage] = useState<{ id: string; dataUrl: string } | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [working, setWorking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [badIds, setBadIds] = useState<string[]>([]);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;
    let live = true;
    void window.ipc.invoke('matchmaker:ratings:get', null)
      .then((next) => { if (live) setState(next); }, (e) => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [active]);

  const photos = state?.photos ?? [];
  const current = photos.find((photo) => photo.id === currentId)
    ?? photos.find((photo) => photo.rating === null && !skipped.includes(photo.id));
  const shownId = current?.id;
  const ratedCount = photos.filter((photo) => photo.rating !== null).length;

  useEffect(() => {
    if (!shownId) return;
    let live = true;
    void window.ipc.invoke('matchmaker:ratings:getPhoto', { photoId: shownId })
      .then((photo) => { if (live) setImage({ id: shownId, dataUrl: photo.dataUrl }); }, (e) => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, [shownId]);

  const broken = shownId !== undefined && badIds.includes(shownId);
  const ready = Boolean(current) && image?.id === shownId && !saving && !broken;

  async function rate(rating: number) {
    if (!current || !ready) return;
    setSaving(true);
    setError('');
    try {
      setState(await window.ipc.invoke('matchmaker:ratings:set', { photoId: current.id, rating }));
      setHistory((items) => [...items, current.id]);
      setCurrentId(null);
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  }

  function skip() {
    if (!current) return;
    setSkipped((ids) => [...ids, current.id]);
    setHistory((items) => [...items, current.id]);
    setCurrentId(null);
  }

  function back() {
    const previous = history.at(-1);
    if (!previous) return;
    setHistory((items) => items.slice(0, -1));
    setSkipped((ids) => ids.filter((id) => id !== previous));
    setCurrentId(previous);
  }

  async function addPhotos(onePerson: boolean) {
    setError('');
    setAdding(true);
    try {
      const result = await window.ipc.invoke('matchmaker:ratings:addPhotos', { onePerson });
      let next = result.state;
      let rejected = 0;
      // A file with the right extension may still not be a readable image.
      for (const photoId of result.addedIds) {
        const { dataUrl } = await window.ipc.invoke('matchmaker:ratings:getPhoto', { photoId });
        if (await canDecode(dataUrl)) continue;
        next = await window.ipc.invoke('matchmaker:ratings:remove', { photoId });
        rejected++;
      }
      setState(next);
      setStatus(`Added ${plural(result.addedIds.length - rejected)}.${rejected ? ` Left out ${plural(rejected)} that could not be opened.` : ''}`);
    } catch (e) {
      setError(message(e));
    } finally {
      setAdding(false);
    }
  }

  async function removePhoto(photoId: string) {
    setError('');
    setConfirmRemoveId(null);
    setSaving(true);
    try {
      setState(await window.ipc.invoke('matchmaker:ratings:remove', { photoId }));
      setHistory((items) => items.filter((id) => id !== photoId));
      setBadIds((ids) => ids.filter((id) => id !== photoId));
      setCurrentId((id) => id === photoId ? null : id);
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  }

  async function train() {
    setWorking(true);
    setError('');
    const embedder = createClipEmbedder((percent) => setStatus(`Downloading the CLIP model (first time only): ${percent}%`));
    try {
      // Unrated photos too, so their people get a predicted score.
      const pending = (await window.ipc.invoke('matchmaker:ratings:get', null)).photos.filter((photo) => !photo.embedded);
      const failed: string[] = [];
      for (const [index, photo] of pending.entries()) {
        setStatus(`Reading photo ${index + 1} of ${pending.length}…`);
        // 2026-12-27: one unreadable photo is reported and skipped, never a
        // reason to stop. A model or storage failure still ends the run.
        let loaded;
        try {
          loaded = await window.ipc.invoke('matchmaker:ratings:getPhoto', { photoId: photo.id, withFaces: true });
        } catch {
          failed.push(photo.id);
          continue;
        }
        let vector;
        try {
          vector = await embedder.embed(loaded.dataUrl, loaded.faces);
        } catch (e) {
          if (!(e instanceof BadPhotoError)) throw e;
          failed.push(photo.id);
          continue;
        }
        await window.ipc.invoke('matchmaker:ratings:saveEmbedding', { photoId: photo.id, vector });
      }
      setBadIds(failed);
      setStatus('Training…');
      const { samples } = await window.ipc.invoke('matchmaker:ratings:getSamples', null);
      setState(await window.ipc.invoke('matchmaker:ratings:saveModel', { model: await trainInWorker(samples) }));
      setStatus('Training finished.');
    } catch (e) {
      setStatus('');
      setError(message(e));
    } finally {
      embedder.close();
      setWorking(false);
    }
  }

  const model = state?.model;
  // A photo deleted since it was flagged has nothing left to remove.
  const unreadable = badIds.filter((id) => photos.some((photo) => photo.id === id));

  return <>
    <Card
      size="lg"
      className="space-y-3"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || !/^[0-9]$/.test(event.key)) return;
        event.preventDefault();
        void rate(event.key === '0' ? 10 : Number(event.key));
      }}
    >
      <div>
        <SectionTitle size="sm">Rate photos</SectionTitle>
        <p className="text-sm text-muted-foreground">Give each photo your own score from 1 to 10. Keys 1–9 work too, and 0 means 10. Ratings stay on this computer. Add photos of adults only.</p>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">{ratedCount} of {photos.length} rated</span>
        <Button variant="outline" size="sm" disabled={working || adding} onClick={() => void addPhotos(false)}>Add photos of different people</Button>
        <Button variant="outline" size="sm" disabled={working || adding} onClick={() => void addPhotos(true)}>Add photos of one person</Button>
        <Button variant="outline" size="sm" disabled={!history.length || saving} onClick={back}>Back</Button>
      </div>
      <p className="text-xs text-muted-foreground">Add one person's photos together, so the reported error is measured on people the model has not seen.</p>
      {state && !current && <p className="text-sm text-muted-foreground">{photos.length ? 'No photos left to rate.' : 'No clear photos yet. Add some, or import profiles with photos.'}</p>}
      {current && <>
        {broken
          ? <p className="text-sm text-destructive">This photo cannot be opened. Remove it or skip it.</p>
          : image && image.id === shownId
            ? <img src={image.dataUrl} alt="Photo to rate" className="mx-auto max-h-[55vh] rounded-xs object-contain" onError={() => setBadIds((ids) => [...ids, image.id])} />
            : <p className="text-sm text-muted-foreground">Loading photo…</p>}
        <div role="group" aria-label="Your score" className="flex flex-wrap justify-center gap-1">
          {SCORES.map((score) => <Button key={score} size="sm" variant={current.rating === score ? 'default' : 'outline'} aria-pressed={current.rating === score} disabled={!ready} onClick={() => void rate(score)}>{score}</Button>)}
          <Button variant="outline" size="sm" disabled={saving} onClick={skip}>Skip</Button>
          {confirmRemoveId === current.id
            ? <Button variant="destructive" size="sm" disabled={working || saving} onClick={() => void removePhoto(current.id)}>Confirm remove</Button>
            : <Button variant="outline" size="sm" disabled={working || saving} onClick={() => setConfirmRemoveId(current.id)}>Remove from rating</Button>}
        </div>
      </>}
    </Card>

    <Card size="lg" className="space-y-3">
      <SectionTitle size="sm">Predicted scores</SectionTitle>
      <p className="text-sm text-muted-foreground">Train after rating at least {MATCHMAKER_MIN_RATINGS} photos, and again after adding more ratings or profiles. These scores do not affect compatibility rankings.</p>
      <Button size="sm" disabled={working || ratedCount < MATCHMAKER_MIN_RATINGS} onClick={() => void train()}>{working ? 'Working…' : 'Train and score'}</Button>
      {status && <p role="status" className="text-sm">{status}</p>}
      {unreadable.length > 0 && <div className="space-y-1">
        <p role="alert" className="text-sm text-destructive">{plural(unreadable.length)} could not be opened and {unreadable.length === 1 ? 'was' : 'were'} left out.</p>
        <Button variant="outline" size="sm" disabled={working || saving} onClick={() => { void (async () => { for (const id of unreadable) await removePhoto(id); })(); }}>Remove unreadable photos</Button>
      </div>}
      {model && <p className="text-sm">
        Trained on {model.ratedCount} photos. On held-out people, it was off by {model.error.toFixed(1)} points on average; always guessing your average would be off by {model.baselineError.toFixed(1)}. This is only as reliable as the grouping: the same person added separately, or also saved as a profile, makes it look better than it is.
        {model.error >= model.baselineError * 0.9 && ' It is not yet much better than guessing, so rate more photos.'}
      </p>}
      {state && state.scores.length > 0 && <ol className="space-y-1">
        {state.scores.map((score) => <li key={score.candidateId} className="flex justify-between gap-3 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]">{score.name}</span>
          <span className="shrink-0 text-muted-foreground">
            {[score.rated !== null && `You: ${score.rated.toFixed(1)}`, score.predicted !== null && `Predicted: ${score.predicted.toFixed(1)}`].filter(Boolean).join(' · ')}
          </span>
        </li>)}
      </ol>}
    </Card>
  </>;
}
