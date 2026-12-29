/// <reference lib="webworker" />
import { decodePng, encodePng } from './png';
import { TILE, tileKey } from '../raster/surface';

/**
 * PNG work off the main thread: encoding a layer for saving, and decoding a layer file straight into the
 * engine's tiles for opening. See `codec/offload.ts`.
 */
export type CodecRequest =
  | { id: number; type: 'encode'; width: number; height: number; data: ArrayBuffer }
  | { id: number; type: 'decode'; blob: Blob; x: number; y: number };
export type CodecResponse =
  | { id: number; error: string }
  | { id: number; bytes: Uint8Array }
  | { id: number; width: number; height: number; tiles: [number, ArrayBuffer][] };

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** The platform's decoder where workers can draw (as `decodeImage` on the main thread), otherwise the built-in PNG decoder. */
async function decode(blob: Blob) {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      try {
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true })!;
        context.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, data: context.getImageData(0, 0, bitmap.width, bitmap.height).data };
      } finally { bitmap.close(); }
    } catch { /* decoded below */ }
  }
  return decodePng(new Uint8Array(await blob.arrayBuffer()));
}

/** Cut an image placed at `x, y` into tiles, leaving out fully transparent ones. */
function tiles(image: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number) {
  const out: [number, ArrayBuffer][] = [], { width, height, data } = image;
  const tx0 = Math.floor(x / TILE), ty0 = Math.floor(y / TILE), tx1 = Math.floor((x + width - 1) / TILE), ty1 = Math.floor((y + height - 1) / TILE);
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const ox = tx * TILE, oy = ty * TILE, x0 = Math.max(x, ox), x1 = Math.min(x + width, ox + TILE), y0 = Math.max(y, oy), y1 = Math.min(y + height, oy + TILE);
    let tile: Uint8ClampedArray | undefined;
    for (let py = y0; py < y1; py++) {
      const from = ((py - y) * width + (x0 - x)) * 4, row = data.subarray(from, from + (x1 - x0) * 4);
      if (!tile) { let any = false; for (let i = 3; i < row.length; i += 4) if (row[i]) { any = true; break; } if (!any) continue; tile = new Uint8ClampedArray(TILE * TILE * 4); }
      tile.set(row, ((py - oy) * TILE + (x0 - ox)) * 4);
    }
    if (tile) out.push([tileKey(tx, ty), tile.buffer as ArrayBuffer]);
  }
  return out;
}

scope.onmessage = async ({ data: request }: MessageEvent<CodecRequest>) => {
  try {
    if (request.type === 'encode') {
      const bytes = await encodePng({ width: request.width, height: request.height, data: new Uint8ClampedArray(request.data) });
      scope.postMessage({ id: request.id, bytes } satisfies CodecResponse, [bytes.buffer]);
    } else {
      const image = await decode(request.blob), cut = tiles(image, request.x, request.y);
      scope.postMessage({ id: request.id, width: image.width, height: image.height, tiles: cut } satisfies CodecResponse, cut.map(([, buffer]) => buffer));
    }
  } catch (error) {
    scope.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) } satisfies CodecResponse);
  }
};
