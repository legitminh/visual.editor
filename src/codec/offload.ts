import { decodeImage, encodePng } from './png';
import type { CodecRequest, CodecResponse } from './worker';
import type { RGBAImage, TiledSurface } from '../raster/surface';

/**
 * A few workers for PNG encoding and decoding, so saving and opening large layers does not freeze the page
 * (and layers are processed in parallel). Where workers are unavailable (Node, old webviews) or fail to start,
 * the same work runs on the calling thread.
 */
type Pending = { resolve: (response: CodecResponse) => void; reject: (error: Error) => void };
interface Slot { worker: Worker; busy: number }
let slots: Slot[] | undefined, broken = false, sequence = 0;
const pending = new Map<number, Pending>();

function pool(): Slot[] | undefined {
  if (broken || typeof Worker === 'undefined') return undefined;
  if (slots) return slots;
  try {
    const count = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));
    slots = Array.from({ length: count }, () => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), slot = { worker, busy: 0 };
      worker.onmessage = ({ data }: MessageEvent<CodecResponse>) => {
        const task = pending.get(data.id);
        if (!task) return;
        pending.delete(data.id); slot.busy--;
        if ('error' in data) task.reject(new Error(data.error)); else task.resolve(data);
      };
      // A worker that cannot load: everything falls back to this thread, including what it was given.
      worker.onerror = () => { broken = true; for (const s of slots ?? []) s.worker.terminate(); slots = undefined; for (const task of pending.values()) task.reject(new Error('codec worker unavailable')); pending.clear(); };
      return slot;
    });
    return slots;
  } catch { broken = true; return undefined; }
}

type Request = CodecRequest extends infer R ? R extends CodecRequest ? Omit<R, 'id'> : never : never;
function run(request: Request, transfer: Transferable[] = []) {
  const workers = pool();
  if (!workers) return undefined;
  const slot = workers.reduce((a, b) => (b.busy < a.busy ? b : a)), id = ++sequence;
  slot.busy++;
  return new Promise<CodecResponse>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    slot.worker.postMessage({ ...request, id } as CodecRequest, transfer);
  });
}

/** `encodePng` of `read()` in a worker. `read` gives a fresh image each call: its pixels are handed to the worker. */
export async function encodePngOffThread(read: () => RGBAImage): Promise<Uint8Array> {
  const image = read(), { width, height, data } = image;
  const buffer = (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer) as ArrayBuffer;
  const task = run({ type: 'encode', width, height, data: buffer }, [buffer]);
  if (!task) return encodePng(image);
  try { return (await task as { bytes: Uint8Array }).bytes; }
  // The pixels went to a worker that failed: read them again and encode here.
  catch { return encodePng(read()); }
}

/** Decode a layer file at `x, y` into `surface` (written as one change). Falls back to the platform decoder on this thread. */
export async function decodeInto(surface: TiledSurface, blob: Blob, x: number, y: number) {
  const task = run({ type: 'decode', blob, x, y });
  if (task) {
    try {
      const result = await task as { tiles: [number, ArrayBuffer][] };
      surface.adopt(result.tiles.map(([key, buffer]) => [key, new Uint8ClampedArray(buffer)]));
      return;
    } catch { /* decoded below */ }
  }
  surface.write(x, y, await decodeImage(blob));
  surface.prune();
}
