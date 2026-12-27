import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchmakerPhotoRatings } from './MatchmakerPhotoRatings';
import { BadPhotoError } from './clip-embedder';

const { embed } = vi.hoisted(() => ({ embed: vi.fn() }));
vi.mock('./clip-embedder', () => ({
  BadPhotoError: class extends Error {},
  createClipEmbedder: () => ({ embed, close: () => undefined }),
}));
vi.mock('./rating-trainer', () => ({ trainInWorker: async () => ({}) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('rates the shown photo by key and moves on, hiding predictions while rating', async () => {
  const ratings: Record<string, number> = {};
  const state = () => ({
    photos: ['a.png', 'b.png'].map((id) => ({ id, rating: ratings[id] ?? null, embedded: false })),
    scores: [],
    model: null,
  });
  const invoke = vi.fn(async (channel: string, args: { photoId: string; rating: number }) => {
    if (channel === 'matchmaker:ratings:get') return state();
    if (channel === 'matchmaker:ratings:getPhoto') return { dataUrl: `data:image/png;base64,${args.photoId}`, faces: [] };
    if (channel === 'matchmaker:ratings:set') { ratings[args.photoId] = args.rating; return state(); }
    throw new Error(`Unexpected IPC channel: ${channel}`);
  });
  vi.stubGlobal('ipc', { invoke });
  const app = render(<MatchmakerPhotoRatings active />);
  const photo = await app.findByAltText('Photo to rate');
  expect(photo).toHaveAttribute('src', 'data:image/png;base64,a.png');
  fireEvent.keyDown(photo, { key: '0' });
  await waitFor(() => expect(app.getByAltText('Photo to rate')).toHaveAttribute('src', 'data:image/png;base64,b.png'));
  expect(invoke).toHaveBeenCalledWith('matchmaker:ratings:set', { photoId: 'a.png', rating: 10 });
  expect(app.getByText('1 of 2 rated')).toBeInTheDocument();
  fireEvent.click(app.getByRole('button', { name: 'Back' }));
  expect(await app.findByRole('button', { name: '10', pressed: true })).toBeInTheDocument();
  expect(app.getByRole('button', { name: 'Train and score' })).toBeDisabled();
});

it('skips a photo CLIP cannot decode and still trains on the rest', async () => {
  const state = () => ({
    photos: Array.from({ length: 30 }, (_, i) => ({ id: `${i}.png`, rating: 5, embedded: i > 1 })),
    scores: [],
    model: null,
  });
  const invoke = vi.fn(async (channel: string, args: { photoId?: string }) => {
    if (channel === 'matchmaker:ratings:getPhoto') return { dataUrl: args.photoId!, faces: [] };
    if (channel === 'matchmaker:ratings:getSamples') return { samples: [] };
    if (channel === 'matchmaker:ratings:saveEmbedding') return { ok: true };
    return state();
  });
  vi.stubGlobal('ipc', { invoke });
  embed.mockImplementation(async (dataUrl: string) => {
    if (dataUrl === '0.png') throw new BadPhotoError('This photo cannot be opened.');
    return [1];
  });
  const app = render(<MatchmakerPhotoRatings active />);
  const button = app.getByRole('button', { name: 'Train and score' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await app.findByText('Training finished.')).toBeInTheDocument();
  expect(app.getByRole('alert')).toHaveTextContent('1 photo could not be opened');
  expect(invoke).toHaveBeenCalledWith('matchmaker:ratings:saveEmbedding', { photoId: '1.png', vector: [1] });
  expect(invoke).toHaveBeenCalledWith('matchmaker:ratings:saveModel', expect.anything());
  fireEvent.click(app.getByRole('button', { name: 'Remove unreadable photos' }));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('matchmaker:ratings:remove', { photoId: '0.png' }));
});
