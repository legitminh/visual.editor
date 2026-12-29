import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TiledSurface, TileRecorder, TILE, tileKey, blendPixels, VisualEditor, encodePngOffThread, decodePng, BLEND_MODES } from '../src/index';

test('bounds finds the exact edges of content from the outermost tiles, whatever the tile order', () => {
  const surface = new TiledSurface();
  const dot = (x: number, y: number) => surface.write(x, y, { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) });
  assert.equal(surface.bounds(), undefined);
  dot(700, 40); dot(-3, 900); dot(130, 129); dot(1000, -260);
  // Empty tiles (a stroke that was erased) do not count.
  surface.ensure(tileKey(20, 20));
  assert.deepEqual(surface.bounds(), { x: -3, y: -260, width: 1004, height: 1161 });
  const only = new TiledSurface(); only.ensure(tileKey(1, 1));
  assert.equal(only.bounds(), undefined);
});

test('restoring captured tiles tells listeners every restored tile, and adopted tiles count as one change', () => {
  const surface = new TiledSurface(), seen: number[][] = [];
  surface.write(0, 0, { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) });
  surface.onChange((keys) => seen.push([...keys]));
  const recorder = new TileRecorder(surface);
  recorder.captureRect({ x: 0, y: 0, width: TILE * 2, height: 1 });
  recorder.restore();
  assert.deepEqual(seen.at(-1)?.sort(), [tileKey(0, 0), tileKey(1, 0)].sort());
  const version = surface.version;
  surface.adopt([[tileKey(3, 3), new Uint8ClampedArray(TILE * TILE * 4).fill(9)], [tileKey(4, 3), new Uint8ClampedArray(TILE * TILE * 4)]]);
  assert.equal(surface.version, version + 1);
  assert.deepEqual(seen.at(-1), [tileKey(3, 3), tileKey(4, 3)]);
});

test('the normal blend fast path gives the same pixels as the general formula', () => {
  const src = new Uint8ClampedArray([200, 40, 10, 128, 0, 0, 255, 255, 90, 90, 90, 0, 255, 255, 255, 30]);
  const below = new Uint8ClampedArray([10, 200, 30, 255, 50, 60, 70, 80, 1, 2, 3, 4, 0, 0, 0, 0]);
  const out = below.slice();
  blendPixels(out, src, 'normal', 0.7);
  for (let i = 0; i < out.length; i += 4) {
    const sa = src[i + 3] / 255 * 0.7, da = below[i + 3] / 255;
    if (!sa) { assert.deepEqual([...out.subarray(i, i + 4)], [...below.subarray(i, i + 4)]); continue; }
    const outA = sa + da * (1 - sa);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(out[i + c] - (src[i + c] * sa + below[i + c] * da * (1 - sa)) / outA) <= 1);
    assert.equal(out[i + 3], Math.round(outA * 255));
  }
  // Every mode still composites over transparency as plain source-over.
  for (const mode of BLEND_MODES) {
    if (mode === 'add') continue;
    const clear = new Uint8ClampedArray(4); blendPixels(clear, new Uint8ClampedArray([100, 150, 200, 255]), mode);
    assert.deepEqual([...clear], [100, 150, 200, 255], mode);
  }
});

test('a vector layer converts to a raster layer that looks the same, as one undo step', () => {
  const editor = VisualEditor.create('doc', 200, 100);
  const ink = editor.addLayer('vector', 'ink')!;
  editor.updateLayer(ink.id, { opacity: 0.5, blend: 'multiply' });
  editor.setState({ color: '#ff0000', brushSize: 8 });
  editor.beginStroke(20, 50, 1, 'brush'); editor.strokeTo(180, 50, 1); editor.endStroke();
  const before = editor.flatten();
  const raster = editor.rasterizeLayer(ink.id)!;
  assert.ok(raster.raster && !raster.vector);
  assert.equal(editor.activeLayerId, raster.id);
  assert.deepEqual([raster.entry.kind, raster.entry.name, raster.entry.opacity, raster.entry.blend], ['raster', 'ink', 0.5, 'multiply']);
  assert.match(raster.entry.file, /\.png$/);
  assert.deepEqual([...editor.flatten().data], [...before.data]);
  assert.ok(editor.isLayerDirty(raster));
  // A raster layer has nothing to convert.
  assert.equal(editor.rasterizeLayer(raster.id), undefined);
  editor.undo();
  assert.equal(editor.layers.at(-1), ink);
  assert.ok(editor.layers.at(-1)!.vector);
  editor.redo();
  assert.equal(editor.layers.at(-1), raster);
});

test('saving encodes every changed raster layer (off the main thread where workers exist) into PNGs that decode to the layer', async () => {
  const editor = VisualEditor.create('doc', 300, 300);
  editor.beginStroke(10, 10, 1, 'brush'); editor.strokeTo(290, 290, 1); editor.endStroke();
  editor.addLayer('raster', 'second');
  editor.beginStroke(290, 10, 1, 'brush'); editor.strokeTo(10, 290, 1); editor.endStroke();
  const saved = await editor.save();
  const rasters = saved.files.filter((file) => file.kind === 'raster');
  assert.equal(rasters.length, 2);
  for (const [index, layer] of editor.layers.entries()) {
    const bounds = layer.raster!.bounds()!, image = await decodePng(rasters[index].data as Uint8Array);
    assert.deepEqual([image.width, image.height], [bounds.width, bounds.height]);
    assert.deepEqual([...image.data], [...layer.raster!.read(bounds).data]);
  }
  const encoded = await encodePngOffThread(() => ({ width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 4]) }));
  assert.deepEqual([...(await decodePng(encoded)).data], [1, 2, 3, 4]);
});
