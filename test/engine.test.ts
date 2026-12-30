import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDocument, serializeDocument, TiledSurface, RasterStroke, defaultBrush, TILE, encodePng, decodePng, VisualEditor,
  DEFAULT_COMPRESSION, simplifyStroke, simplifyTolerance, strokeInPolygon, importBrush, serializeBrush, parseBrush, kritaBasicFiles, InputController, fromPointerEvents, type RawPointer, History, polygonMask,
  parseVector, serializeVector, VectorLayerData, readPngText, isFolder, ROOT_ID, type BlendMode, type LayerEntry, type DocFolder, type Folder
} from '../src/index';

const alphaAt = (surface: TiledSurface, x: number, y: number) => surface.read({ x, y, width: 1, height: 1 }).data[3];

test('document syntax round-trips, keeps notes, and supports the compact domain operator', () => {
  const text = `my sketch notes
\\image_editor_config[
  width=800
  height=600
  palette=#112233 #ffffff
]
\\image_editor_brushes[app.asset/editor.visual/brushes/basic-1.vbrush, "odd, name.vbrush"]
\\image_editor_raster[sketch.bg.png, 10, -4, name=Background]
\\image_editor_vector[sketch.ink.svg, 0, 0, opacity=0.5, hidden]
`;
  const doc = parseDocument(text);
  assert.equal(doc.config.width, 800);
  assert.deepEqual(doc.config.palette, ['#112233', '#ffffff']);
  assert.deepEqual(doc.brushes, ['app.asset/editor.visual/brushes/basic-1.vbrush', 'odd, name.vbrush']);
  assert.equal(doc.layers.length, 2);
  const background = doc.layers[0] as LayerEntry;
  assert.deepEqual([background.x, background.y, background.name], [10, -4, 'Background']);
  assert.equal(doc.layers[1].visible, false); assert.equal(doc.layers[1].opacity, 0.5);
  assert.deepEqual(doc.notes, ['my sketch notes']);
  const again = parseDocument(serializeDocument(doc));
  assert.deepEqual(again, doc);
  const compact = serializeDocument(doc, { compact: true });
  assert.match(compact, /\\image_editor\[\\c\[/);
  assert.deepEqual(parseDocument(compact), doc);
});

test('wash painting caps coverage at opacity, undo swaps tiles, eraser removes pixels', () => {
  const surface = new TiledSurface(), history = new History();
  const stroke = new RasterStroke(surface, defaultBrush({ size: 20, opacity: 0.5, spacing: 0.05 }), '#ff0000', false);
  for (let x = 10; x <= 300; x += 3) stroke.add({ x, y: 50, pressure: 1 });
  for (let x = 300; x >= 10; x -= 3) stroke.add({ x, y: 50, pressure: 1 });
  history.push(stroke.finish()!);
  assert.equal(alphaAt(surface, 150, 50), 128, 'overlapping dabs do not exceed stroke opacity');
  assert.ok([...surface.tiles.keys()].length >= 3, 'stroke spans several tiles');
  history.undo(); assert.equal(alphaAt(surface, 150, 50), 0); assert.equal(surface.tiles.size, 0);
  history.redo(); assert.equal(alphaAt(surface, 150, 50), 128);
  const eraser = new RasterStroke(surface, defaultBrush({ size: 30 }), '#000000', true);
  eraser.add({ x: 150, y: 50, pressure: 1 }); history.push(eraser.finish()!);
  assert.equal(alphaAt(surface, 150, 50), 0); assert.equal(alphaAt(surface, 250, 50), 128);
  history.undo(); assert.equal(alphaAt(surface, 150, 50), 128);
});

test('selection clip limits painting', () => {
  const surface = new TiledSurface();
  const clip = polygonMask([[0, 0], [100, 0], [100, 100], [0, 100]])!;
  const stroke = new RasterStroke(surface, defaultBrush({ size: 10 }), '#000000', false, undefined, clip);
  for (let x = 50; x <= 150; x += 2) stroke.add({ x, y: 50, pressure: 1 });
  stroke.finish();
  assert.equal(alphaAt(surface, 60, 50), 255); assert.equal(alphaAt(surface, 120, 50), 0);
});

test('history drops the oldest frames beyond its frame limit', () => {
  const history = new History({ frames: 2, bytes: Infinity }); let value = 0;
  for (let i = 1; i <= 3; i++) { const from = value, to = i; value = to; history.push({ label: 'set', bytes: 1, undo: () => { value = from; }, redo: () => { value = to; } }); }
  history.undo(); history.undo(); assert.equal(value, 1); assert.equal(history.canUndo, false);
});

test('PNG encode/decode round-trip with text chunks', async () => {
  const data = new Uint8ClampedArray(5 * 3 * 4).map((_, i) => (i * 37) % 256);
  const png = await encodePng({ width: 5, height: 3, data }, { preset: '<Preset name="x"/>' });
  const decoded = await decodePng(png);
  assert.deepEqual([...decoded.data], [...data]);
  assert.equal((await readPngText(png)).preset, '<Preset name="x"/>');
});

test('editor saves cropped raster layers and vector layers, reports missing layers, and reopens', async () => {
  const editor = VisualEditor.create('sketch', 400, 300);
  assert.equal(editor.layers.length, 1);
  editor.setState({ brushSize: 12 });
  editor.beginStroke(100, 100, 1, 'brush'); editor.strokeTo(200, 120, 1); editor.endStroke();
  const ink = editor.addLayer('vector', 'Ink')!;
  editor.beginStroke(50, 50, 0.5, 'brush'); editor.strokeTo(80, 60, 1); editor.endStroke();
  assert.equal(ink.vector!.strokes.length, 1);
  const saved = await editor.save();
  editor.markSaved(saved);
  assert.equal(editor.dirty, false);
  assert.deepEqual(saved.files.map((file) => file.name), ['sketch.layer-1.png', 'sketch.ink.svg']);
  assert.match(saved.main, /\\image_editor_raster\[sketch\.layer-1\.png, 9\d, 9\d/);
  const files = new Map(saved.files.map((file) => [file.name, new Blob([file.data as BlobPart])]));
  const reopened = await VisualEditor.open(saved.main + '\\image_editor_raster[gone.png, 0, 0]\n', { read: async (name) => files.get(name) }, { base: 'sketch' });
  assert.equal(reopened.layers.length, 3);
  assert.deepEqual(reopened.missingLayers.map((layer) => layer.entry.file), ['gone.png']);
  assert.equal(reopened.layers[0].raster!.read({ x: 150, y: 110, width: 1, height: 1 }).data[3], 255);
  assert.equal(reopened.layers[1].vector!.strokes.length, 1);
  // Vector eraser removes whole strokes.
  reopened.setActiveLayer(reopened.layers[1].id);
  reopened.beginStroke(65, 55, 1, 'eraser'); reopened.endStroke();
  assert.equal(reopened.layers[1].vector!.strokes.length, 0);
  reopened.undo(); assert.equal(reopened.layers[1].vector!.strokes.length, 1);
});

test('reference photographs persist separately and never enter the flattened image', async () => {
  const editor = VisualEditor.create('study', 100, 80);
  const before = [...editor.flatten(undefined, '#ffffff').data];
  const reference = editor.addReference({ blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), width: 640, height: 480,
    name: 'mountain', source: 'openverse', creator: 'example artist', license: 'CC BY 4.0', landing: 'https://example.test/mountain' });
  editor.updateReference(reference.entry.id, { x: 0.25, y: 0.4, scale: 1.5 });
  assert.deepEqual([...editor.flatten(undefined, '#ffffff').data], before);
  const saved = await editor.save();
  assert.equal(saved.files.find((file) => file.kind === 'reference')?.name, 'study.mountain.png');
  assert.match(saved.main, /\\image_editor_reference\[study\.mountain\.png, id=ref-[^,]+, width=640, height=480, x=0\.25, y=0\.4, scale=1\.5/);
  const files = new Map(saved.files.map((file) => [file.name, new Blob([file.data as BlobPart])]));
  const reopened = await VisualEditor.open(saved.main, { read: async (name) => files.get(name) }, { base: 'study' });
  assert.equal(reopened.references.length, 1);
  assert.deepEqual(reopened.activeReference?.entry, reference.entry);
  assert.equal(reopened.activeReference?.blob?.size, 3);
  // Reference panes are shown and hidden by the host, not chosen as a tool: older documents open on the brush.
  assert.equal(parseDocument(saved.main.replace(/tool=\w+/, 'tool=reference')).state.tool, 'brush');
  reopened.removeReference(reference.entry.id);
  assert.equal(reopened.references.length, 0);
});

test('lasso clears and transforms raster pixels as single undoable operations', () => {
  const editor = VisualEditor.create('t', 300, 200), surface = editor.activeLayer!.raster!;
  surface.write(0, 0, { width: 300, height: 200, data: new Uint8ClampedArray(300 * 200 * 4).fill(255) });
  editor.lasso([[100, 50], [200, 50], [200, 150], [100, 150]]);
  assert.ok(editor.clearSelection());
  assert.equal(alphaAt(surface, 150, 100), 0); assert.equal(alphaAt(surface, 99, 100), 255);
  editor.undo(); assert.equal(alphaAt(surface, 150, 100), 255);
  editor.lasso([[100, 50], [200, 50], [200, 150], [100, 150]]);
  editor.beginTransform(); editor.setTransform({ x: 150, y: 50, width: 100, height: 100 }); editor.commitTransform();
  assert.equal(alphaAt(surface, 120, 100), 0); assert.equal(alphaAt(surface, 240, 100), 255);
  editor.undo(); assert.equal(alphaAt(surface, 120, 100), 255);
});

test('layer operations are undoable and persisted in the main file', async () => {
  const editor = VisualEditor.create('doc', 100, 100);
  const second = editor.addLayer('raster', 'Top')!;
  editor.updateLayer(second.id, { visible: false, opacity: 0.25 });
  editor.moveLayer(second.id, -1);
  assert.equal(editor.layers[0].id, second.id);
  const main = (await editor.save()).main;
  assert.match(main, /doc\.top\.png, 0, 0, name=Top, opacity=0\.25, hidden\]\n\\image_editor_raster\[doc\.layer-1\.png/);
  editor.undo(); editor.undo(); editor.undo();
  assert.equal(editor.layers.length, 1);
  editor.redo(); assert.equal(editor.layers.length, 2);
});

test('brush formats import into the engine format', async () => {
  const vbr = await importBrush('Hardness 075.vbr', new TextEncoder().encode('GIMP-VBR\n1.0\nHardness 075\n10.000000\n12.5\n0.75\n1.0\n0.0\n'));
  assert.equal(vbr.size, 25); assert.equal(vbr.hardness, 0.75); assert.equal(vbr.spacing, 0.1);
  const myb = await importBrush('pencil.myb', new TextEncoder().encode(JSON.stringify({ version: 3, settings: {
    radius_logarithmic: { base_value: Math.log(3), inputs: { pressure: [[0, 0], [1, 0.5]] } }, opaque: { base_value: 0.9, inputs: {} },
    hardness: { base_value: 0.6, inputs: {} }, dabs_per_actual_radius: { base_value: 4, inputs: {} } } })));
  assert.ok(Math.abs(myb.size - 6) < 1e-9); assert.equal(myb.sizePressure, true); assert.equal(myb.spacing, 0.125);
  const xml = `<Preset paintopid="paintbrush" name="b) Basic-5 Size"><param name="brush_definition" type="string"><![CDATA[<Brush useAutoSpacing="0" angle="0" spacing="0.08" type="auto_brush"><MaskGenerator diameter="15" ratio="1" hfade="1" vfade="1" type="circle" id="default"/></Brush>]]></param><param name="PressureSize" type="string"><![CDATA[true]]></param><param name="OpacityValue" type="string"><![CDATA[0.9]]></param><param name="CompositeOp" type="string"><![CDATA[normal]]></param></Preset>`;
  const kpp = await importBrush('basic-5.kpp', await encodePng({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, { preset: xml }));
  assert.deepEqual([kpp.name, kpp.size, kpp.sizePressure, kpp.opacity, kpp.spacing, kpp.eraser], ['b) Basic-5 Size', 15, true, 0.9, 0.08, false]);
  const files = kritaBasicFiles();
  assert.ok(files.length >= 12 && files.some((file) => file.name === 'basic-1.vbrush'));
  for (const file of files) assert.deepEqual(parseBrush(file.text), file.brush);
  assert.deepEqual(parseBrush(serializeBrush(kpp)), kpp);
});

test('vector layers serialize to SVG and parse back', () => {
  const layer = new VectorLayerData();
  layer.strokes.push({ id: 'a', points: [1, 2, 0.5, 30, 40, 1], color: '#ff0000', size: 6, minSize: 0.2, sizePressure: true, opacity: 0.8, pressureGamma: 1 });
  const svg = serializeVector(layer, 100, 100);
  assert.match(svg, /<path fill="#ff0000" fill-opacity="0.8"/);
  assert.deepEqual(parseVector(svg).strokes.map(({ id, ...stroke }) => stroke), layer.strokes.map(({ id, ...stroke }) => stroke));
});

test('strokes are simplified at the host\'s compression, stay put when simplified again, and save compactly', () => {
  // A slow, wobbly handwritten loop sampled every quarter pixel, with and without pen pressure.
  const samples: number[] = [];
  for (let i = 0; i <= 4000; i++) {
    const t = i / 4000 * Math.PI * 6;
    samples.push(200 + 60 * Math.cos(t) + t * 8 + Math.sin(i * 1.7) * 0.05, 150 + 40 * Math.sin(t), 0.4 + 0.5 * Math.abs(Math.sin(t / 3)));
  }
  const pen = { id: 'p', points: samples, color: 'currentColor', size: 3, minSize: 1, sizePressure: false, opacity: 1, pressureGamma: 1 };
  const brush = { ...pen, id: 'b', size: 8, minSize: 0.2, sizePressure: true };
  const strong = simplifyStroke(pen), light = simplifyStroke(pen, 0.3);
  assert.ok(strong.points.length < samples.length / 25, `${strong.points.length / 3} samples kept`);
  assert.ok(light.points.length > strong.points.length);
  assert.deepEqual(simplifyStroke(strong).points, strong.points, 'simplifying is idempotent');
  assert.equal(simplifyStroke(pen, 0).points.length, samples.length, 'no compression keeps every sample');
  // Every original sample lies within the tolerance of the simplified line.
  const tolerance = simplifyTolerance(DEFAULT_COMPRESSION, pen.size) + 0.1;
  for (let i = 0; i < samples.length; i += 3) {
    let best = Infinity;
    for (let j = 3; j < strong.points.length; j += 3) {
      const [ax, ay, bx, by] = [strong.points[j - 3], strong.points[j - 2], strong.points[j], strong.points[j + 1]];
      const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((samples[i] - ax) * dx + (samples[i + 1] - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(samples[i] - ax - t * dx, samples[i + 1] - ay - t * dy));
    }
    assert.ok(best <= tolerance, `sample ${i / 3} strays ${best}`);
  }
  const layer = new VectorLayerData();
  layer.strokes.push(pen, brush, { ...pen, id: 'dot', points: [5, 5, 1], opacity: 0.5 });
  const svg = serializeVector(layer, 1024, 512);
  assert.ok(svg.length < 5000, `${svg.length} bytes`);
  const [penBack, brushBack, dotBack] = parseVector(svg).strokes.map(({ id, ...stroke }) => stroke);
  assert.deepEqual(penBack, (({ id, ...stroke }) => stroke)(strong));
  assert.deepEqual(brushBack, (({ id, ...stroke }) => stroke)(simplifyStroke(brush)));
  assert.deepEqual(dotBack.points, [5, 5, 1]);
  assert.equal(dotBack.opacity, 0.5);
  assert.equal(serializeVector(parseVector(svg), 1024, 512), svg, 'saving again changes nothing');
});

test('a lasso selects a simplified straight stroke only when its whole length is inside', () => {
  // A U-shaped lasso: both ends of the crossing line are inside, its middle passes through the notch.
  const lasso: [number, number][] = [[0, 0], [100, 0], [100, 100], [60, 100], [60, 30], [40, 30], [40, 100], [0, 100]];
  const line = (points: number[]) => ({ id: 'l', points, color: '#000000', size: 2, minSize: 1, sizePressure: false, opacity: 1, pressureGamma: 1 });
  assert.equal(strokeInPolygon(line([10, 50, 1, 90, 50, 1]), lasso), false);
  assert.equal(strokeInPolygon(line([10, 10, 1, 90, 10, 1]), lasso), true);
  assert.equal(strokeInPolygon(line([]), lasso), false);
});

test('a finished freehand stroke is simplified at the editor\'s compression', () => {
  const draw = (compression: number) => {
    const editor = VisualEditor.vectorPage('page', 400, 400, []);
    editor.compression = compression;
    editor.beginStroke(10, 10, 1, 'brush');
    for (let i = 1; i <= 400; i++) editor.strokeTo(10 + i * 0.5, 10 + i * 0.25, 1);
    editor.endStroke();
    return editor.layers[0].vector!.strokes[0].points.length / 3;
  };
  assert.equal(draw(DEFAULT_COMPRESSION), 2, 'a straight line keeps its ends');
  assert.equal(draw(0), 401);
});

test('input: two-finger tap undoes, three-finger tap redoes, palm touches after pen are ignored, second finger cancels stroke', () => {
  const log: string[] = [];
  const input = new InputController({ strokeBegin: () => log.push('begin'), strokeEnd: () => log.push('end'), strokeCancel: () => log.push('cancel'), undo: () => log.push('undo'), redo: () => log.push('redo'), pinch: (phase) => log.push(`pinch-${phase}`) });
  const event = (id: number, kind: RawPointer['kind'], phase: RawPointer['phase'], time: number, x = 10): RawPointer => ({ id, kind, phase, x, y: 10, pressure: 0.5, buttons: phase === 'up' ? 0 : 1, button: 0, time });
  input.handle(event(1, 'touch', 'down', 0)); input.handle(event(2, 'touch', 'down', 10));
  input.handle(event(1, 'touch', 'up', 50)); input.handle(event(2, 'touch', 'up', 60));
  assert.deepEqual(log, ['begin', 'cancel', 'pinch-begin', 'pinch-end', 'undo']);
  log.length = 0;
  for (const id of [1, 2, 3]) input.handle(event(id, 'touch', 'down', 1000 + id));
  for (const id of [1, 2, 3]) input.handle(event(id, 'touch', 'up', 1100 + id));
  assert.ok(log.includes('redo'));
  log.length = 0;
  input.handle(event(9, 'pen', 'down', 2000)); input.handle(event(9, 'pen', 'up', 2050));
  input.handle(event(4, 'touch', 'down', 2100)); input.handle(event(4, 'touch', 'up', 2150));
  assert.deepEqual(log, ['begin', 'end']);
});

test('TILE is 128 so renderer and history agree', () => assert.equal(TILE, 128));

test('vector lasso selects only strokes fully inside and moves them', () => {
  const editor = VisualEditor.create('v', 300, 200);
  const layer = editor.addLayer('vector', 'Ink')!;
  editor.beginStroke(20, 20, 1, 'brush'); editor.strokeTo(60, 20, 1); editor.endStroke();   // fully inside
  editor.beginStroke(80, 20, 1, 'brush'); editor.strokeTo(200, 20, 1); editor.endStroke();  // crosses the lasso
  const selection = editor.lasso([[0, 0], [100, 0], [100, 50], [0, 50]]);
  assert.equal(selection?.strokeIds?.size, 1);
  assert.ok(editor.beginTransform());
  editor.setTransform({ x: selection!.rect.x + 100, y: selection!.rect.y + 100, width: selection!.rect.width, height: selection!.rect.height });
  editor.commitTransform();
  const [moved, other] = layer.vector!.strokes.slice().sort((a, b) => b.points[1] - a.points[1]);
  assert.ok(Math.abs(moved.points[1] - 120) < 0.5 && Math.abs(other.points[1] - 20) < 0.5);
  editor.undo();
  assert.ok(layer.vector!.strokes.every((stroke) => Math.abs(stroke.points[1] - 20) < 0.5));
});

test('transform sessions rotate, shear and crop or keep off-canvas content; all-layers moves every layer', async () => {
  const { rotateQuad, moveCorner, translateQuad } = await import('../src/index');
  const editor = VisualEditor.create('t', 200, 200), surface = editor.activeLayer!.raster!;
  surface.write(20, 90, { width: 160, height: 20, data: new Uint8ClampedArray(160 * 20 * 4).fill(255) }); // horizontal bar
  assert.ok(editor.beginTransformSession());
  editor.setTransformQuad(rotateQuad(editor.transform!.quad, Math.PI / 2));
  assert.equal(editor.transformOutsideCanvas(), false);
  editor.commitTransformSession();
  assert.equal(alphaAt(surface, 100, 30), 255, 'bar is vertical after rotating');
  assert.equal(alphaAt(surface, 30, 100), 0);
  editor.undo(); assert.equal(alphaAt(surface, 30, 100), 255);
  // Perspective: pull one corner out; the quad stays convex.
  editor.beginTransformSession();
  const q = editor.transform!.quad;
  assert.ok(editor.setTransformQuad(moveCorner(q, 2, [q[2][0] + 30, q[2][1] + 40])));
  assert.equal(editor.setTransformQuad(moveCorner(q, 2, [q[0][0] - 10, q[0][1] - 10])), false, 'self-intersecting quads are rejected');
  editor.cancelTransformSession(); assert.equal(alphaAt(surface, 30, 100), 255);
  // Move half the bar past the right edge and crop it.
  editor.beginTransformSession(); editor.setTransformQuad(translateQuad(editor.transform!.quad, 100, 0));
  assert.equal(editor.transformOutsideCanvas(), true);
  editor.commitTransformSession(false);
  assert.equal(surface.bounds()!.x + surface.bounds()!.width, 200, 'cropped to the canvas');
  editor.undo();
  editor.beginTransformSession(); editor.setTransformQuad(translateQuad(editor.transform!.quad, 100, 0)); editor.commitTransformSession(true);
  assert.equal(surface.bounds()!.x + surface.bounds()!.width, 280, 'kept outside the canvas');
  editor.undo();
  // All layers.
  const top = editor.addLayer('raster', 'Top')!;
  top.raster!.write(0, 0, { width: 10, height: 10, data: new Uint8ClampedArray(400).fill(255) });
  assert.ok(editor.beginTransformSession(true));
  assert.equal(editor.transform!.targets.length, 2);
  editor.setTransformQuad(translateQuad(editor.transform!.quad, 0, 50)); editor.commitTransformSession();
  assert.equal(alphaAt(top.raster!, 5, 55), 255); assert.equal(alphaAt(surface, 100, 145), 255);
});

test('input: a pen sample with no pressure reading holds the stroke pressure instead of jumping', () => {
  const pressures: number[] = [];
  const input = new InputController({ strokeBegin: (p) => pressures.push(p.pressure), strokeMove: (p) => pressures.push(p.pressure), strokeEnd: (p) => pressures.push(p.pressure) });
  const pen = (phase: RawPointer['phase'], pressure: number, x: number, buttons = 1): RawPointer => ({ id: 1, kind: 'pen', phase, x, y: 0, pressure, buttons, button: 0, time: x });
  input.handle(pen('down', 0, 0));       // some pens report no pressure on down
  input.handle(pen('move', 0.1, 1));
  input.handle(pen('move', 0, 2));       // dropped/coalesced sample
  input.handle(pen('move', 0.12, 3));
  input.handle(pen('up', 0, 4, 0));
  assert.equal(pressures[0], 0, 'a stroke without an initial reading starts light');
  assert.ok(pressures.every((p) => p <= 0.12 + 1e-9), `no dab jumps above the real pressure: ${pressures.join(', ')}`);
  assert.ok(input.drawing === false);
});

test('input: coalesced samples inherit buttons so a mid-stroke sample never ends the stroke', () => {
  const log: string[] = [];
  const input = new InputController({ strokeBegin: () => log.push('begin'), strokeMove: () => log.push('move'), strokeEnd: () => log.push('end') });
  const dom = (x: number, buttons: number, pressure: number, coalesced: object[] = []) => ({ pointerId: 1, pointerType: 'pen', clientX: x, clientY: 0, pressure, buttons, button: -1, timeStamp: x,
    getCoalescedEvents: () => coalesced }) as unknown as PointerEvent;
  input.handle({ id: 1, kind: 'pen', phase: 'down', x: 0, y: 0, pressure: 0.3, buttons: 1, button: 0, time: 0 });
  const samples = fromPointerEvents(dom(3, 1, 0.3, [dom(1, 0, 0), dom(2, 0, 0.3), dom(3, 1, 0.3)]), { left: 0, top: 0 }, 'move');
  assert.equal(samples.length, 3);
  for (const sample of samples) input.handle(sample);
  assert.deepEqual(log, ['begin', 'move', 'move', 'move']);
  assert.ok(input.drawing);
  assert.equal(fromPointerEvents(dom(4, 1, 0.3), { left: 0, top: 0 }, 'move').length, 1, 'events without coalesced samples still count');
});

test('recent colors record only colors that were drawn with', () => {
  const editor = VisualEditor.create('recent', 200, 100);
  for (const color of ['#111111', '#222222', '#333333']) editor.setState({ color });
  assert.deepEqual(editor.state.recentColors, []);
  editor.beginStroke(10, 10, 1, 'brush'); editor.strokeTo(60, 20, 1); editor.endStroke();
  assert.deepEqual(editor.state.recentColors, ['#333333']);
  editor.setState({ color: '#444444' });
  editor.beginStroke(10, 50, 1, 'eraser'); editor.strokeTo(60, 50, 1); editor.endStroke();
  assert.deepEqual(editor.state.recentColors, ['#333333']);
  editor.beginStroke(10, 80, 1, 'brush'); editor.cancelStroke();
  assert.deepEqual(editor.state.recentColors, ['#333333']);
  editor.beginStroke(10, 80, 1, 'brush'); editor.strokeTo(60, 80, 1); editor.endStroke();
  assert.deepEqual(editor.state.recentColors, ['#444444', '#333333']);
});

test('layer blend modes persist and flatten like Canvas 2D', async () => {
  const doc = parseDocument('\\image_editor_raster[a.png, 0, 0, blend=multiply]\n\\image_editor_raster[b.png, 0, 0, blend=bogus]\n');
  assert.equal(doc.layers[0].blend, 'multiply'); assert.equal(doc.layers[1].blend, undefined);
  const pixel = (r: number, g: number, b: number, a = 255) => ({ width: 1, height: 1, data: new Uint8ClampedArray([r, g, b, a]) });
  const editor = VisualEditor.fromImages('blend', 1, 1, [{ name: 'base', visible: true, opacity: 1, image: pixel(200, 100, 50) }, { name: 'top', visible: true, opacity: 1, image: pixel(128, 255, 0) }]);
  const top = editor.layers[1];
  const flat = (blend: BlendMode) => { editor.updateLayer(top.id, { blend }); return [...editor.flatten().data]; };
  assert.deepEqual(flat('normal'), [128, 255, 0, 255]);
  assert.deepEqual(flat('multiply'), [100, 100, 0, 255]);
  assert.deepEqual(flat('screen'), [228, 255, 50, 255]);
  assert.deepEqual(flat('add'), [255, 255, 50, 255]);
  assert.deepEqual(flat('darken'), [128, 100, 0, 255]);
  assert.deepEqual(flat('lighten'), [200, 255, 50, 255]);
  assert.deepEqual(flat('difference'), [72, 155, 50, 255]);
  assert.deepEqual(flat('overlay'), [200, 200, 0, 255]);
  assert.match(editor.serialize(), /blend=overlay/);
  editor.updateLayer(top.id, { blend: 'normal' });
  assert.equal(top.entry.blend, undefined);
  editor.undo(); assert.equal(top.entry.blend, 'overlay');
  // Over a transparent backdrop every mode shows the layer itself.
  const lone = VisualEditor.fromImages('lone', 1, 1, [{ name: 'top', visible: true, opacity: 1, blend: 'multiply', image: pixel(10, 20, 30) }]);
  assert.deepEqual([...lone.flatten().data], [10, 20, 30, 255]);
});

test('eyedropper samples active-layer or composited display color and persists its source', () => {
  const pixel = (rgba: number[]) => ({ width: 1, height: 1, data: new Uint8ClampedArray(rgba) });
  const editor = VisualEditor.fromImages('pick', 1, 1, [
    { name: 'base', visible: true, opacity: 1, image: pixel([255, 0, 0, 255]) },
    { name: 'top', visible: true, opacity: 0.5, image: pixel([0, 0, 255, 255]) }
  ], { document: true });
  const hex = (data: Uint8ClampedArray) => `#${[data[0], data[1], data[2]].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  const all = hex(editor.flatten().data), layer = hex(editor.flattenNode(editor.activeNode!).data);
  assert.notEqual(all, layer);
  assert.equal(editor.sampleColor(0, 0), all);
  assert.equal(editor.sampleColor(0, 0, 'layer'), layer);
  editor.setState({ eyedropper: 'layer' });
  assert.equal(editor.pickColor(0, 0), layer);
  assert.equal(editor.state.color, layer);
  assert.deepEqual(editor.state.recentColors, []);
  const reopened = parseDocument(editor.serialize());
  assert.equal(reopened.state.tool, 'brush');
  assert.equal(reopened.state.eyedropper, 'layer');
  // The eyedropper is a momentary brush ability, not a tool: older documents left on it open on the brush.
  assert.equal(parseDocument(editor.serialize().replace('tool=brush', 'tool=eyedropper')).state.tool, 'brush');
  assert.equal(editor.sampleColor(-1, 0), undefined);
});

test('a reference crop is a saved view of the whole image, cleared by a new image', async () => {
  const editor = VisualEditor.create('view', 100, 80);
  const reference = editor.addReference({ blob: new Blob([new Uint8Array([1])], { type: 'image/png' }), width: 400, height: 200, name: 'photo' });
  editor.updateReference(reference.entry.id, { view: { x: 0.25, y: 0.1, width: 0.5, height: 0.6 } });
  assert.deepEqual(reference.entry.width, 400);
  const saved = await editor.save();
  assert.match(saved.main, /view=0\.25 0\.1 0\.5 0\.6/);
  assert.deepEqual(parseDocument(saved.main).references[0].view, { x: 0.25, y: 0.1, width: 0.5, height: 0.6 });
  editor.updateReference(reference.entry.id, { view: { x: 0, y: 0, width: 1, height: 1 } });
  assert.equal(editor.references[0].entry.view, undefined);
  editor.updateReference(reference.entry.id, { view: { x: 0.9, y: 0, width: 0.5, height: 2 } });
  assert.deepEqual(editor.references[0].entry.view, { x: 0.5, y: 0, width: 0.5, height: 1 });
  editor.replaceReference(reference.entry.id, { blob: new Blob([new Uint8Array([2])], { type: 'image/png' }), width: 10, height: 10 });
  assert.equal(editor.references[0].entry.view, undefined);
});

test('layer effects preview without changing pixels, then apply as one undo step', () => {
  const editor = VisualEditor.fromImages('fx', 100, 100, [{ name: 'square', visible: true, opacity: 1, x: 40, y: 40, image: { width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4).map((_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0) } }]);
  const layer = editor.layers[0], surface = layer.raster!, at = (x: number, y: number) => [...surface.read({ x, y, width: 1, height: 1 }).data];
  assert.ok(editor.previewEffects(layer.id, [{ kind: 'blur', radius: 9 }]));
  assert.ok(editor.flatten().data[(50 * 100 + 38) * 4 + 3] > 0, 'the preview is drawn');
  assert.equal(at(38, 50)[3], 0, 'preview leaves the layer unchanged');
  editor.previewEffects(layer.id); assert.equal(editor.flatten().data[(50 * 100 + 38) * 4 + 3], 0);

  assert.ok(editor.applyEffect(layer.id, { kind: 'blur', radius: 9 }));
  assert.ok(at(38, 50)[3] > 0 && at(38, 50)[3] < 255, 'blur spreads past the edge');
  assert.deepEqual(at(50, 50).slice(0, 3), [255, 0, 0], 'blur keeps colour (premultiplied)');
  editor.undo(); assert.equal(at(38, 50)[3], 0); assert.equal(at(50, 50)[3], 255);

  editor.applyEffect(layer.id, { kind: 'stroke', width: 3, color: '#0000ff', opacity: 1 });
  assert.deepEqual(at(38, 50), [0, 0, 255, 255]); assert.equal(at(35, 50)[3], 0); assert.deepEqual(at(50, 50), [255, 0, 0, 255]);
  editor.undo();

  editor.applyEffect(layer.id, { kind: 'shadow', x: 10, y: 10, blur: 0, color: '#000000', opacity: 0.5 });
  assert.deepEqual(at(65, 65), [0, 0, 0, 128]); assert.deepEqual(at(50, 50), [255, 0, 0, 255]); assert.equal(at(35, 35)[3], 0);
  editor.undo();

  editor.applyEffect(layer.id, { kind: 'color', brightness: 0, contrast: 0, saturation: -100, hue: 0 });
  const grey = at(50, 50); assert.equal(grey[0], grey[1]); assert.equal(grey[1], grey[2]);
  editor.undo();
  editor.applyEffect(layer.id, { kind: 'color', brightness: 0, contrast: 0, saturation: 0, hue: 120 });
  { const [r, g, b] = at(50, 50); assert.ok(g > 80 && r < 20 && b < 20, 'hue +120° turns red green'); }
  editor.undo(); assert.deepEqual(at(50, 50), [255, 0, 0, 255]);
});

const solid = (width: number, height: number, rgba: number[]) => ({ width, height, data: new Uint8ClampedArray(width * height * 4).map((_, i) => rgba[i % 4]) });

test('folders nest in the main file with live effects, in full and compact syntax', () => {
  const text = `\\image_editor_config[width=100, height=100]
\\image_editor_raster[doc.base.png, 0, 0, name=Base]
\\image_editor_folder[sky, blend=multiply, opacity=0.5, \\image_editor_effect[shadow, x=4, y=-2, blur=3, color=#112233, opacity=0.25], [
  \\image_editor_raster[doc.a.png, 0, 0, \\image_editor_effect[blur, radius=6]]
  \\image_editor_folder[name="inner, deep", hidden, []]
  \\image_editor_vector[doc.b.svg, 0, 0, blend=screen]
]]
`;
  const doc = parseDocument(text);
  assert.equal(doc.layers.length, 2);
  const sky = doc.layers[1] as DocFolder;
  assert.deepEqual([sky.kind, sky.name, sky.blend, sky.opacity], ['folder', 'sky', 'multiply', 0.5]);
  assert.deepEqual(sky.effects, [{ kind: 'shadow', x: 4, y: -2, blur: 3, color: '#112233', opacity: 0.25 }]);
  assert.deepEqual(sky.children.map((child) => child.kind), ['raster', 'folder', 'vector']);
  assert.deepEqual((sky.children[0] as LayerEntry).effects, [{ kind: 'blur', radius: 6 }]);
  const inner = sky.children[1] as DocFolder;
  assert.deepEqual([inner.name, inner.visible, inner.children.length], ['inner, deep', false, 0]);
  const full = serializeDocument(doc);
  assert.match(full, /\\image_editor_folder\[name=sky, opacity=0\.5, blend=multiply, \\image_editor_effect\[shadow, x=4, y=-2, blur=3, color=#112233, opacity=0\.25\], \[\n  \\image_editor_raster\[doc\.a\.png, 0, 0, \\image_editor_effect\[blur, radius=6\]\]\n  \\image_editor_folder\[name="inner, deep", hidden, \[\]\]\n/);
  assert.deepEqual(parseDocument(full).layers, doc.layers);
  const compact = serializeDocument(doc, { compact: true });
  assert.match(compact, /\\f\[name=sky, .*\\e\[shadow/);
  assert.deepEqual(parseDocument(compact).layers, doc.layers);
});

test('a folder composites its children on their own, then blends as one layer', () => {
  const editor = VisualEditor.fromImages('tree', 1, 1, [
    { name: 'base', visible: true, opacity: 1, image: solid(1, 1, [200, 100, 50, 255]) },
    { name: 'a', visible: true, opacity: 1, image: solid(1, 1, [128, 255, 0, 255]) },
    { name: 'b', visible: true, opacity: 1, image: solid(1, 1, [255, 255, 255, 255]) }
  ]);
  const [, a, b] = editor.layers;
  const folder = editor.enfolder(a.id)!;
  assert.ok(editor.relocate(b.id, folder.id));
  assert.deepEqual(folder.children.map((child) => child.id), [a.id, b.id], 'relocating into a folder puts the layer on top');
  // Inside the folder, b multiplies a only; the base below the folder is not involved.
  editor.updateLayer(b.id, { blend: 'multiply' });
  assert.deepEqual([...editor.flatten().data], [128, 255, 0, 255]);
  editor.updateLayer(folder.id, { blend: 'multiply' });
  assert.deepEqual([...editor.flatten().data], [100, 100, 0, 255]);
  editor.updateLayer(folder.id, { visible: false });
  assert.deepEqual([...editor.flatten().data], [200, 100, 50, 255]);
  editor.undo(); editor.undo(); editor.undo();
  assert.equal(folder.entry.blend, undefined); assert.equal(b.entry.blend, undefined);
  assert.equal(editor.beginStroke(0, 0, 1, 'brush'), true, 'layers inside a visible folder can be painted'); editor.cancelStroke();
  editor.updateLayer(folder.id, { locked: true });
  editor.setActiveLayer(b.id);
  assert.equal(editor.beginStroke(0, 0, 1, 'brush'), false, 'a locked folder locks its children');
});

test('relocate, en-folder and de-folder reshape the tree and undo as single steps', () => {
  const editor = VisualEditor.create('doc', 10, 10);
  const one = editor.layers[0], two = editor.addLayer('raster', 'two')!, three = editor.addLayer('raster', 'three')!;
  const ids = () => JSON.stringify(editor.root.map(function shape(node): unknown { return isFolder(node) ? { [node.entry.name!]: node.children.map(shape) } : node.entry.name; }));
  assert.equal(ids(), '["Layer 1","two","three"]');
  assert.ok(editor.relocate(three.id, one.id, 'moved'));
  assert.equal(ids(), '[{"folder 1":["Layer 1","three"]},"two"]', 'picking a layer makes a folder in its place; the moved layer is on top');
  editor.undo(); assert.equal(ids(), '["Layer 1","two","three"]');
  editor.redo();
  const folder = editor.root[0] as Folder;
  assert.ok(editor.relocate(two.id, one.id, 'target'));
  assert.equal(ids(), '[{"folder 1":[{"folder 2":["two","Layer 1"]},"three"]}]');
  assert.equal(editor.relocate(folder.id, two.id), false, 'a folder cannot move into itself');
  assert.ok(editor.defolder(three.id));
  assert.equal(ids(), '[{"folder 1":[{"folder 2":["two","Layer 1"]}]},"three"]');
  assert.ok(editor.moveLayer(three.id, -1));
  assert.equal(ids(), '["three",{"folder 1":[{"folder 2":["two","Layer 1"]}]}]');
  const wrap = editor.enfolder(three.id)!;
  assert.equal(ids(), '[{"folder 3":["three"]},{"folder 1":[{"folder 2":["two","Layer 1"]}]}]');
  assert.ok(editor.relocate(wrap.id, undefined));
  assert.equal(ids(), '[{"folder 1":[{"folder 2":["two","Layer 1"]}]},{"folder 3":["three"]}]', 'root as the parent puts it on top');
  assert.equal(editor.removeLayer(folder.id), true);
  assert.equal(ids(), '[{"folder 3":["three"]}]');
  assert.equal(editor.removeLayer(wrap.id), false, 'the last layer cannot be deleted');
  const main = editor.serialize();
  assert.match(main, /\\image_editor_folder\[name=folder 3, \[\n  \\image_editor_raster\[doc\.three\.png/);
  for (let i = 0; i < 7; i++) editor.undo();
  assert.equal(ids(), '["Layer 1","two","three"]');
});

test('live effects are drawn from the main file, on layers and folders, and reopen identically', async () => {
  const editor = VisualEditor.fromImages('fx', 60, 60, [{ name: 'square', visible: true, opacity: 1, x: 20, y: 20, image: solid(20, 20, [255, 0, 0, 255]) }]);
  const layer = editor.layers[0];
  editor.updateLayer(layer.id, { effects: [{ kind: 'stroke', width: 3, color: '#0000ff', opacity: 1 }] });
  const at = (x: number, y: number) => [...editor.flatten({ x, y, width: 1, height: 1 }).data];
  assert.deepEqual(at(18, 30), [0, 0, 255, 255]); assert.deepEqual(at(30, 30), [255, 0, 0, 255]);
  assert.deepEqual([...layer.raster!.read({ x: 18, y: 30, width: 1, height: 1 }).data], [0, 0, 0, 0], 'pixels stay untouched');
  const folder = editor.enfolder(layer.id)!;
  editor.updateLayer(folder.id, { effects: [{ kind: 'shadow', x: 10, y: 0, blur: 0, color: '#000000', opacity: 1 }] });
  assert.deepEqual(at(50, 30), [0, 0, 0, 255], 'the folder shadow follows the stroked child');
  editor.persistState = true;
  const reopened = await VisualEditor.open(editor.serialize(), { read: async () => undefined }, { base: 'fx' });
  assert.deepEqual((reopened.root[0] as Folder).entry.effects, folder.entry.effects);
  assert.deepEqual((reopened.root[0] as Folder).children[0].entry.effects, layer.entry.effects);
  editor.updateLayer(layer.id, { effects: [] });
  assert.equal(layer.entry.effects, undefined);
});

test('the root folder is selectable but fixed; folders transform their layers; names are trimmed; folding is saved', () => {
  const editor = VisualEditor.fromImages('root', 100, 100, [
    { name: '  a  ', visible: true, opacity: 1, x: 10, y: 10, image: solid(10, 10, [255, 0, 0, 255]) },
    { name: 'b', visible: true, opacity: 1, x: 10, y: 50, image: solid(10, 10, [0, 0, 255, 255]) },
    { name: 'outside', visible: true, opacity: 1, x: 80, y: 80, image: solid(10, 10, [0, 255, 0, 255]) }
  ]);
  editor.persistState = true;
  const [a, b, outside] = editor.layers;
  assert.equal(a.entry.name, 'a');
  assert.deepEqual(editor.outline().map(({ node, depth }) => [node.entry.name, depth]), [['root', 0], ['outside', 1], ['b', 1], ['a', 1]]);
  editor.setActiveLayer(ROOT_ID);
  assert.equal(editor.activeNode!.id, ROOT_ID); assert.equal(editor.activeLayer, undefined);
  assert.equal(editor.beginStroke(5, 5, 1, 'brush'), false, 'folders have no brush');
  for (const refused of [editor.removeLayer(ROOT_ID), editor.moveLayer(ROOT_ID, -1), editor.enfolder(ROOT_ID), editor.relocate(ROOT_ID, a.id), editor.updateLayer(ROOT_ID, { opacity: 0.5 })]) assert.ok(!refused);
  const added = editor.addFolder()!;
  assert.equal(editor.root.at(-1), added, 'adding with the root active puts it on top');
  editor.relocate(a.id, added.id); editor.relocate(b.id, added.id);
  editor.updateLayer(added.id, { name: '   ' });
  assert.equal(added.entry.name, undefined, 'a blank name means unnamed');
  editor.updateLayer(added.id, { name: '  sky ' });
  assert.equal(added.entry.name, 'sky');

  // Transforming a folder moves every layer inside it, and nothing else.
  editor.setActiveLayer(added.id);
  assert.ok(editor.beginTransformSession());
  assert.deepEqual(editor.transform!.targets.map((target) => target.layer.id).sort(), [a.id, b.id].sort());
  editor.setTransformQuad([[20, 10], [30, 10], [30, 60], [20, 60]].map(([x, y]) => [x + 10, y]) as never);
  editor.commitTransformSession();
  assert.equal(a.raster!.read({ x: 35, y: 15, width: 1, height: 1 }).data[3], 255);
  assert.equal(b.raster!.read({ x: 35, y: 55, width: 1, height: 1 }).data[3], 255);
  assert.equal(outside.raster!.read({ x: 85, y: 85, width: 1, height: 1 }).data[3], 255);
  editor.undo();
  // A folder's lasso selects a region across its layers.
  assert.ok(editor.lasso([[0, 0], [50, 0], [50, 30], [0, 30]]));
  assert.ok(editor.clearSelection());
  assert.equal(a.raster!.read({ x: 15, y: 15, width: 1, height: 1 }).data[3], 0);
  assert.equal(b.raster!.read({ x: 15, y: 55, width: 1, height: 1 }).data[3], 255);
  editor.undo();

  const steps = editor.history.size;
  assert.ok(editor.setFolded(added.id, true));
  assert.equal(editor.history.size, steps, 'folding is not an undo step');
  assert.deepEqual(editor.outline().map(({ node }) => node.entry.name), ['root', 'sky', 'outside']);
  assert.equal(editor.outline(true).length, 5);
  assert.match(editor.serialize(), /\\image_editor_folder\[name=sky, folded, \[/);
  assert.equal(parseDocument(editor.serialize()).layers.some((node) => node.kind === 'folder' && node.folded), true);
});

test('export: one folder alone, or the tree as a layer stack with effects applied', () => {
  const editor = VisualEditor.fromImages('out', 20, 20, [
    { name: 'base', visible: true, opacity: 1, image: solid(20, 20, [255, 255, 255, 255]) },
    { name: 'dot', visible: true, opacity: 0.5, x: 5, y: 5, image: solid(2, 2, [255, 0, 0, 255]) }
  ]);
  const [, dot] = editor.layers;
  const folder = editor.enfolder(dot.id)!;
  editor.updateLayer(folder.id, { blend: 'multiply' });
  const alone = editor.flattenNode(folder);
  assert.equal(alone.data[(5 * 20 + 5) * 4 + 3], 128, 'the folder alone keeps its layer opacity');
  assert.equal(alone.data[3], 0, 'and leaves out the layers outside it');
  const stack = editor.exportStack();
  assert.deepEqual(stack.map((node) => [node.name, !!node.children, node.blend]), [['base', false, 'normal'], ['folder 1', true, 'multiply']]);
  assert.deepEqual([stack[1].children![0].x, stack[1].children![0].image!.width, stack[1].children![0].opacity], [5, 2, 0.5]);
  editor.updateLayer(folder.id, { effects: [{ kind: 'stroke', width: 1, color: '#000000', opacity: 1 }] });
  const baked = editor.exportStack()[1];
  assert.equal(baked.children, undefined, 'a folder with effects exports as one layer');
  assert.equal(baked.image!.width, 6);
});

test('an image tree becomes a new visual document, and exportFiles gives every file', async () => {
  const editor = VisualEditor.fromImages('art', 10, 10, [
    { name: 'paper', visible: true, opacity: 1, image: solid(10, 10, [255, 255, 255, 255]) },
    { name: 'group', visible: false, opacity: 0.5, blend: 'screen', children: [{ name: 'ink', visible: true, opacity: 1, x: 2, y: 3, image: solid(2, 2, [0, 0, 0, 255]) }] }
  ], { document: true, existing: ['art.paper.png'] });
  assert.ok(editor.dirty, 'a new document needs its first save');
  const saved = await editor.save();
  assert.deepEqual(saved.files.map((file) => file.name).sort(), ['art.ink.png', 'art.paper-2.png']);
  assert.match(saved.main, /\\image_editor_raster\[art\.paper-2\.png, 0, 0, name=paper\]\n\\image_editor_folder\[name=group, opacity=0\.5, blend=screen, hidden, \[\n  \\image_editor_raster\[art\.ink\.png, 2, 3, name=ink\]\n\]\]/);
  editor.markSaved(saved);
  const exported = await editor.exportFiles();
  assert.equal(exported.main, saved.main);
  assert.equal(exported.files.length, 2);
  assert.ok(!editor.dirty, 'exporting does not change the document');
});

test('highlighter, line and shape draw fixed-width strokes on raster and vector layers, with ink and saved settings', () => {
  const editor = VisualEditor.create('page', 400, 300);
  editor.setState({ shape: 'line' });
  assert.equal(editor.beginStroke(10, 10, 1, 'shape'), true);
  editor.strokeTo(100, 10, 1); assert.ok(editor.endStroke());
  assert.ok(editor.activeLayer!.raster!.read({ x: 50, y: 10, width: 1, height: 1 }).data[3], 'line paints raster pixels');
  editor.setState({ shape: 'rectangle' });
  editor.beginStroke(200, 20, 1, 'shape'); editor.strokeTo(260, 80, 1); assert.ok(editor.endStroke());
  assert.ok(editor.activeLayer!.raster!.read({ x: 200, y: 50, width: 1, height: 1 }).data[3], 'shape paints raster pixels');
  assert.ok(editor.undo());
  assert.equal(editor.activeLayer!.raster!.read({ x: 200, y: 50, width: 1, height: 1 }).data[3], 0, 'raster shape is one undo step');
  editor.addLayer('vector');
  editor.setPaint('shape', { size: 6 });
  editor.setState({ shape: 'line' });
  assert.equal(editor.beginStroke(10, 10, 0.2, 'shape'), true);
  editor.strokeTo(50, 20, 0.5); editor.strokeTo(100, 12, 0.5, true);
  assert.ok(editor.endStroke());
  const vector = editor.activeLayer!.vector!;
  assert.deepEqual(vector.strokes[0].points, [10, 10, 1, 100, 10, 1], 'a snapped line keeps only its two ends');
  assert.equal(vector.strokes[0].color, 'currentColor');
  assert.equal(vector.strokes[0].size, 6);

  editor.setState({ shape: 'square' });
  editor.beginStroke(200, 200, 1, 'shape'); editor.strokeTo(260, 230, 1); editor.endStroke();
  const square = vector.strokes[1].points;
  assert.deepEqual([square[0], square[1], square[6], square[7]], [200, 200, 230, 230], 'a square uses the shorter side');
  editor.beginStroke(5, 5, 1, 'shape');
  assert.equal(editor.endStroke(), false, 'a click with the shape tool draws nothing');
  assert.equal(vector.strokes.length, 2);

  editor.beginStroke(20, 100, 0.1, 'highlighter'); editor.strokeTo(80, 100, 0.1); editor.endStroke();
  const highlight = vector.strokes[2];
  assert.deepEqual([highlight.color, highlight.opacity, highlight.size, highlight.sizePressure], ['#ffd43b', 0.4, 20, false]);

  editor.ink = '#ffffff';
  const pixels = editor.layerPixels(editor.activeLayer!, { x: 50, y: 10, width: 1, height: 1 }).data;
  assert.deepEqual([...pixels.slice(0, 3)], [255, 255, 255], 'ink strokes draw in the ink color');
  assert.deepEqual(editor.state.recentColors, ['#ffd43b'], 'ink is not a recent color');

  const svg = serializeVector(vector, 400, 300);
  assert.match(svg, /<path stroke="currentColor" stroke-width="6" data-brush="min:1" d="M10 10l90 0"\/>/);
  assert.equal(parseVector(svg).strokes[0].color, 'currentColor');
  assert.deepEqual(parseVector(svg).strokes.map((stroke) => [stroke.points, stroke.opacity]), vector.strokes.map((stroke) => [stroke.points, stroke.opacity]));
  const reopened = parseDocument(editor.serialize());
  assert.equal(reopened.state.shape, 'square');
  assert.deepEqual(reopened.state.paints?.shape, { size: 6, opacity: 1, color: 'currentColor' });
  const legacy = parseDocument('\\image_editor_state[tool=line, shape=oval]');
  assert.deepEqual([legacy.state.tool, legacy.state.shape], ['shape', 'line'], 'the old line tool opens as the line shape');
  editor.resizeCanvas(400, 900);
  assert.equal(editor.height, 900);
});

test('the transform tool turns in steps and scales along the selection\'s own directions', async () => {
  const { nextAngle, wrapAngle, growQuad, nudgeQuad, rotateQuad, rectQuad, quadAngle, turnQuad } = await import('../src/index');
  assert.deepEqual([nextAngle(0, 1), nextAngle(10, 1), nextAngle(10, -1), nextAngle(180, 1), nextAngle(-135, -1), nextAngle(0, 3)], [45, 45, 0, -135, 180, 135]);
  assert.deepEqual([nextAngle(10, 1, false), nextAngle(10, .25, false), nextAngle(180, 1, false), wrapAngle(-180), wrapAngle(725)], [11, 10.25, -179, 180, 5]);
  const from = { x: 0, y: 0, width: 100, height: 40 }, close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is ${b}`);
  type Quad = import('../src/index').Quad;
  const size = (q: Quad) => [Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]), Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1])];
  const upright = (q: Quad) => [0, 1].map((side) => Math.max(...q.map((p) => p[side])) - Math.min(...q.map((p) => p[side]))), whole = (value: number) => close(value, Math.round(value));
  const turned = rotateQuad(rectQuad(from), Math.PI / 2);
  close(quadAngle(turned), 90); close(quadAngle(turnQuad(turned, -45)), -45); close(size(turnQuad(turned, -45))[0], 100);
  // Snapped, every step is a tenth of the size at the start, also after others, and there and back is where it was.
  let q = growQuad(from, turned, 'horizontal', 1); close(size(q)[0], 110); close(size(q)[1], 40);
  q = growQuad(from, q, 'horizontal', 1); close(size(q)[0], 120);
  q = growQuad(from, q, 'vertical', -1); close(size(q)[1], 36);
  for (let i = 0; i < 60; i++) q = growQuad(from, q, 'all', -1);
  assert.ok(size(q)[0] >= 1 && size(q)[1] > 0, 'it never vanishes');
  // However it is turned, the box around it is a whole number of pixels, and proportions stay with 'all'.
  for (const angle of [0, 17, 45, 90, 120, -77]) for (const axis of ['all', 'horizontal', 'vertical'] as const) for (const steps of [1, 2, -1, -3]) {
    const start = turnQuad(rectQuad(from), angle), next = growQuad(from, start, axis, steps), box = upright(next), flat = Math.abs(Math.cos(angle * Math.PI / 180)) >= Math.SQRT1_2 - 1e-9;
    whole(axis === 'all' ? Math.max(...box) : box[(axis === 'horizontal') === flat ? 0 : 1]); close(quadAngle(next), quadAngle(start));
    const [w, h] = size(next); assert.ok(steps > 0 ? w * h > 4000 : w * h < 4000, `${angle} ${axis} ${steps}`);
    if (axis === 'all') close(w / h, 2.5); else close(axis === 'horizontal' ? h : w, axis === 'horizontal' ? 40 : 100);
  }
  // Without snapping it is smooth: parts of a step add up, and as many back undo them.
  q = rectQuad(from); for (let i = 0; i < 10; i++) q = growQuad(from, q, 'all', .1, false); close(size(q)[0], 110);
  close(size(growQuad(from, q, 'all', -1, false))[0], 100);
  for (let i = 0; i < 200; i++) q = growQuad(from, q, 'all', -1, false);
  assert.ok(size(q)[0] >= 1, 'nor does it here');
  // Moves go to whole pixels, or freely.
  q = nudgeQuad(turnQuad(rectQuad(from), 30), 1, 0); whole(Math.min(...q.map((p) => p[0]))); close(quadAngle(q), 30);
  assert.deepEqual(nudgeQuad(rectQuad(from), .25, -.5, false)[0], [.25, -.5]);
});

test('⌘ switches snapping when it is tapped alone, and inverts it while it is held', async () => {
  const { SnapKey } = await import('../src/keyflow/snap-key');
  const seen: string[] = [], key = new SnapKey({ hold: (held) => seen.push(held ? 'held' : 'free'), toggle: () => seen.push('switch') }, 30), took = () => seen.splice(0).join(' ');
  key.down(); key.up(); assert.equal(took(), 'held free switch');
  key.down(); key.up(true); assert.equal(took(), 'held free');
  key.down(); await new Promise((done) => setTimeout(done, 50)); key.up(); assert.equal(took(), 'held free');
  // Another key makes it a shortcut.
  const page = new EventTarget(), stop = key.watch(page as Window); (globalThis as { KeyboardEvent?: unknown }).KeyboardEvent ??= class extends Event { key = 'z'; };
  key.down(); page.dispatchEvent(new Event('keydown')); key.up(); assert.equal(took(), 'held free');
  stop(); key.down(); page.dispatchEvent(new Event('keydown')); key.up(); assert.equal(took(), 'held free switch');
});

test('content that fills the canvas is inside it again after turning there and back', async () => {
  const { turnQuad } = await import('../src/index');
  const editor = VisualEditor.create('t', 397, 203), surface = editor.activeLayer!.raster!;
  surface.write(0, 0, { width: 397, height: 203, data: new Uint8ClampedArray(397 * 203 * 4).fill(255) });
  assert.ok(editor.beginTransformSession());
  editor.setTransformQuad(turnQuad(editor.transform!.quad, 45)); assert.equal(editor.transformOutsideCanvas(), true);
  for (const angle of [90, 135, 45, 0]) editor.setTransformQuad(turnQuad(editor.transform!.quad, angle));
  assert.equal(editor.transformOutsideCanvas(), false);
});

test('filled shapes paint their inside on raster and vector layers, and save as filled areas', () => {
  const editor = VisualEditor.create('page', 200, 200);
  editor.setState({ shape: 'rectangle', shapeFill: true });
  editor.beginStroke(20, 20, 1, 'shape'); editor.strokeTo(80, 80, 1); editor.strokeTo(100, 100, 1); assert.ok(editor.endStroke());
  const raster = editor.activeLayer!.raster!;
  assert.ok(alphaAt(raster, 60, 60), 'the middle is painted');
  assert.equal(alphaAt(raster, 110, 110), 0, 'an earlier, larger drag leaves nothing behind');
  assert.ok(editor.undo()); assert.equal(alphaAt(raster, 60, 60), 0, 'one undo step');
  editor.addLayer('vector');
  editor.beginStroke(20, 20, 1, 'shape'); editor.strokeTo(100, 60, 1); assert.ok(editor.endStroke());
  const vector = editor.activeLayer!.vector!, shape = vector.strokes[0];
  assert.deepEqual([shape.fill, shape.size, shape.points.length / 3], [true, 0, 4]);
  assert.ok(editor.layerPixels(editor.activeLayer!, { x: 60, y: 40, width: 1, height: 1 }).data[3], 'flattened, the inside is filled');
  const again = parseVector(serializeVector(vector, 200, 200)).strokes[0];
  assert.deepEqual([again.fill, again.points], [true, shape.points]);
  assert.match(editor.serialize(), /shape_fill=true/);
  editor.setState({ shape: 'line' });
  editor.beginStroke(10, 150, 1, 'shape'); editor.strokeTo(150, 150, 1); editor.endStroke();
  assert.equal(vector.strokes[1].fill, undefined, 'lines are never filled');
});

test('the bucket fills the area around a point, bounded by lines on any layer', () => {
  const editor = VisualEditor.create('page', 120, 120);
  editor.setState({ shape: 'rectangle', color: '#000000' });
  editor.beginStroke(20, 20, 1, 'shape'); editor.strokeTo(100, 100, 1); editor.endStroke();
  editor.addLayer('raster');
  editor.setState({ color: '#ff0000', brushOpacity: 1 });
  assert.equal(editor.fillAt(60, 60), 'filled');
  const fill = editor.activeLayer!.raster!;
  assert.ok(alphaAt(fill, 60, 60), 'inside is filled');
  assert.equal(alphaAt(fill, 5, 5), 0, 'outside the lines is not');
  assert.ok(editor.undo()); assert.equal(alphaAt(fill, 60, 60), 0);
  editor.addLayer('vector');
  assert.equal(editor.fillAt(5, 5), 'open', 'a vector fill needs a closed area');
  assert.equal(editor.fillAt(60, 60), 'filled');
  const stroke = editor.activeLayer!.vector!.strokes[0];
  assert.equal(stroke.fill, true);
  assert.ok(editor.layerPixels(editor.activeLayer!, { x: 60, y: 60, width: 1, height: 1 }).data[3]);
  assert.equal(editor.layerPixels(editor.activeLayer!, { x: 5, y: 5, width: 1, height: 1 }).data[3], 0);
});

test('strokes cannot go inside the ruler and trace its edge instead', async () => {
  const { RulerGuide, normalizeRuler } = await import('../src/index');
  const ruler = normalizeRuler({ kind: 'straight', x: 100, y: 100, rx: 80, ry: 1, angle: 0 });
  assert.equal(ruler.ry, 5, 'a straight ruler is 1:16');
  const guide = new RulerGuide(ruler);
  assert.deepEqual(guide.constrain(50, 80, 2), [50, 80], 'outside, the pen is free');
  assert.deepEqual(guide.constrain(60, 100, 2), [60, 93], 'inside, it rests on the edge it met, its tip touching');
  assert.deepEqual(guide.constrain(70, 120, 2), [70, 93], 'past the middle, it stays on that side');
  assert.deepEqual(guide.constrain(70, 130, 2), [70, 93]);
  assert.deepEqual(guide.constrain(190, 100, 2), [190, 100], 'beyond the end it is free again');
  const circle = new RulerGuide(normalizeRuler({ kind: 'circle', x: 0, y: 0, rx: 10, ry: 3, angle: 30 }));
  const [cx, cy] = circle.constrain(3, 4, 0);
  assert.ok(Math.abs(Math.hypot(cx, cy) - 10) < 1e-9 && Math.abs(cy / cx - 4 / 3) < 1e-9, 'a circle pushes the pen out along its radius');
  const editor = VisualEditor.create('page', 200, 200);
  editor.addLayer('vector');
  editor.ruler = { kind: 'straight', x: 100, y: 100, rx: 80, ry: 5, angle: 0 };
  editor.setState({ brushSize: 4 });
  editor.beginStroke(20, 80, 1, 'brush'); editor.strokeTo(60, 100, 1); editor.strokeTo(120, 110, 1); editor.endStroke();
  const points = editor.activeLayer!.vector!.strokes[0].points;
  for (let i = 3; i < points.length; i += 3) assert.ok(points[i + 1] <= 95 + 1e-6, `point ${points[i]},${points[i + 1]} stays out of the ruler`);
  editor.ruler = undefined;
});
