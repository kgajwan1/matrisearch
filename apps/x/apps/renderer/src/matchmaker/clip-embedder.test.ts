import { afterEach, expect, it, vi } from 'vitest';
import { createClipEmbedder } from './clip-embedder';

afterEach(() => vi.unstubAllGlobals());

it('rejects instead of hanging when the worker failed before the first photo', async () => {
  const workers: Array<{ onerror?: (event: { message: string }) => void }> = [];
  vi.stubGlobal('Worker', class {
    onerror?: (event: { message: string }) => void;
    constructor() { workers.push(this); }
    postMessage() {}
    terminate() {}
  });
  const embedder = createClipEmbedder(() => undefined);
  workers[0].onerror?.({ message: 'chunk missing' });
  await expect(embedder.embed('data:', [])).rejects.toThrow('chunk missing');
});
