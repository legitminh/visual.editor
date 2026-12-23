import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KRITA_BASIC_PACK, packRecord, pointInPolygon, radiusAt, RasterStroke, TiledSurface, tipLevels, tipOf, DEFAULT_ZOOM, emptyWorld, InputController, layerRecord, matchArea, growMask, packOp, parseWorld, ROOT, sanitizeOp, sanitizeRecord, serializeWorld, simplify, SizeGrid, traceMask, WorldEditor, WorldStore, WorldView, betweenPoses, type StrokeRecord, type WorldOp } from '../src/index';

const near = (a: number, b: number, by = 1e-6) => assert.ok(Math.abs(a - b) <= by, `${a} is not near ${b}`);
function setup() {
  const store = new WorldStore(), view = new WorldView(), editor = new WorldEditor(store, view);
  view.resize(800, 600);
  return { store, view, editor };
}
function draw(editor: WorldEditor, points: [number, number][], pressure = 1) {
  assert.ok(editor.begin(points[0][0], points[0][1], pressure));
  for (const [x, y] of points.slice(1)) editor.move(x, y, pressure);
  editor.end();
}
const strokes = (store: WorldStore) => store.all().filter((record): record is StrokeRecord => record.kind === 'stroke');

test('drawing is stored relative to its start, sized as it looked, and undone as one step', () => {
  const { store, view, editor } = setup(), sent: WorldOp[][] = [];
  editor.onops = (ops) => sent.push(ops);
  editor.setTools({ tool: 'brush', size: 8, pressure: false });
  view.pose = { x: 1e6, y: -1e6, zoom: 4096, angle: 0 };
  draw(editor, [[400, 300], [450, 300], [500, 300], [500, 400]]);
  const [stroke] = strokes(store);
  near(stroke.x, 1e6, 1e-3); near(stroke.size, 8 / 4096);
  assert.deepEqual(stroke.points.slice(0, 3), [0, 0, 1]);
  near(stroke.points.at(-3)!, 100 / 4096, 1e-4);
  assert.equal(stroke.points.length, 9, 'straight parts keep only their ends');
  assert.equal(sent.length, 1);
  assert.ok(editor.undo()); assert.equal(strokes(store).length, 0);
  assert.ok(editor.redo()); assert.equal(strokes(store).length, 1);
  assert.equal(sent.length, 3, 'undo and redo are sent like any edit');
});

test('objects are worlds: opened, drawn in, moved and deleted with everything inside', () => {
  const { store, view, editor } = setup();
  const id = editor.addObject('tree', 400 + DEFAULT_ZOOM * 3, 300)!;
  near(store.object(id)!.x, 3);
  editor.patchObject(id, { scale: 2 });
  assert.equal(editor.objectAt(400 + DEFAULT_ZOOM * 3.9, 300)?.id, id, 'scaled bounds are hit');
  assert.equal(editor.objectAt(400, 300), undefined);
  editor.open(id); view.pose = editor.poseFor(id);
  const [u, v] = editor.toLocal(id, 400, 300)!; near(u, 0); near(v, 0);
  const right = editor.toLocal(id, 500, 300)!; assert.ok(right[0] > 0); near(right[1], 0, 1e-6);
  editor.setTools({ tool: 'line' });
  draw(editor, [[400, 300], [500, 300]]);
  assert.equal(store.ownerOf(strokes(store)[0]), id);
  const inner = editor.addObject('leaf')!;
  editor.open(inner); assert.ok(editor.close()); assert.equal(editor.active, id); editor.close(); assert.equal(editor.close(), false);
  assert.ok(editor.grab(id, ...screen(view, 3, 0))); editor.move(...screen(view, 5, 1), 1); editor.end();
  near(store.object(id)!.x, 5, 1e-6); near(store.object(id)!.y, 1, 1e-6);
  editor.undo(); near(store.object(id)!.x, 3);
  const before = serializeWorld(store);
  editor.remove(id); assert.equal(strokes(store).length, 0); assert.equal(store.object(inner), undefined);
  editor.undo(); assert.equal(serializeWorld(store), before, 'undoing a delete restores the whole subtree');
});
function screen(view: WorldView, x: number, y: number): [number, number] { const p = view.project({ x, y }, 0, 0); return [p.x, p.y]; }

test('operations that do not fit are refused', () => {
  const store = new WorldStore(), editor = new WorldEditor(store, new WorldView()), a = editor.addObject('a')!;
  editor.open(a); const b = editor.addObject('b')!;
  assert.equal(store.apply([{ put: { ...store.object(a)!, parent: b } }]).done.length, 0, 'no cycles');
  assert.equal(store.apply([{ put: layerRecord('nowhere') }]).done.length, 0);
  assert.equal(store.apply([{ del: ROOT }]).done.length, 0);
  assert.equal(sanitizeOp({ del: ROOT }), undefined);
  assert.equal(sanitizeRecord({ kind: 'stroke', id: 's', parent: 'l', points: [0, NaN, 1] }), undefined);
  assert.equal(sanitizeRecord({ kind: 'stroke', id: 's', parent: 'l', points: 'f0 0', color: 'url(evil)' })?.kind, 'stroke');
  assert.equal((sanitizeRecord({ kind: 'stroke', id: 's', parent: 'l', points: 'f0 0', color: 'url(evil)' }) as StrokeRecord).color, '#202733');
});

test('.world files and packed operations round-trip', () => {
  const { store, editor } = setup();
  editor.setTools({ tool: 'brush' });
  assert.ok(editor.begin(100, 100, 0.2)); for (let i = 1; i < 40; i++) editor.move(100 + i * 5, 100 + Math.sin(i / 3) * 40, 0.2 + i / 60); editor.end();
  editor.patchObject(ROOT, { name: 'a, "quoted" [world]', geometry: 'sphere', radius: 12, stats: 'rules:\n  luck: 3' });
  const id = editor.addObject('box = 1')!; editor.patchObject(id, { stats: 'hp: 10', scale: 0.5 }); editor.addLayer();
  editor.patchLayer(editor.layer!.id, { opacity: 0.5, locked: true, visible: false });
  const text = serializeWorld(store), { records, skipped } = parseWorld(text), copy = new WorldStore(records);
  assert.equal(skipped, 0); assert.equal(serializeWorld(copy), text);
  assert.equal(copy.root.stats, 'rules:\n  luck: 3');
  const [a] = strokes(store), [b] = strokes(copy);
  a.points.forEach((value, i) => near(b.points[i], value, 1 / 64));
  const sent = sanitizeOp(JSON.parse(JSON.stringify(packOp({ put: a }))));
  assert.ok(sent && 'put' in sent && sent.put.kind === 'stroke' && sent.put.points.length === a.points.length);
  assert.throws(() => parseWorld('hello'), /not a world file/);
});

test('the size grid finds items of any size', () => {
  const grid = new SizeGrid(), items = new Map<string, { x: number; y: number; width: number; height: number }>();
  let seed = 7; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 500; i++) { const size = 10 ** (random() * 5 - 2), box = { x: random() * 200 - 100, y: random() * 200 - 100, width: size, height: size * random() }; items.set(`i${i}`, box); grid.set(`i${i}`, box); }
  for (let i = 0; i < 100; i++) grid.delete(`i${i}`);
  const rect = { x: -10, y: 5, width: 20, height: 12 }, found = new Set(grid.query(rect));
  for (const [id, box] of items) if (box.x < rect.x + rect.width && box.x + box.width > rect.x && box.y < rect.y + rect.height && box.y + box.height > rect.y) assert.equal(found.has(id), Number(id.slice(1)) >= 100, id);
});

test('the paint bucket traces an area with a hole and refuses an open one', () => {
  const width = 80, height = 60, data = new Uint8ClampedArray(width * height * 4);
  const box = (x0: number, y0: number, x1: number, y1: number) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (x === x0 || x === x1 || y === y0 || y === y1) data[(y * width + x) * 4 + 3] = 255; };
  box(10, 10, 60, 50); box(25, 20, 40, 35);
  const image = { width, height, data }, hit = matchArea(image, 15, 15);
  assert.equal(hit.open, false); assert.equal(matchArea(image, 2, 2).open, true);
  const rings = traceMask(hit.mask, width, height);
  assert.equal(rings.length, 2); assert.ok(rings.every((ring) => ring.length < 12), 'straight sides stay simple');
  assert.ok(growMask(hit.mask, width, height, 1)[12 * width + 10], 'grows under the line');
  const { store, view, editor } = setup(); view.resize(width, height); editor.setTools({ tool: 'fill', color: '#ff0000' });
  assert.equal(editor.fillAt(2, 2, image), 'open'); assert.equal(editor.fillAt(15, 15, image), 'filled');
  const [fill] = strokes(store);
  assert.ok(fill.fill && fill.breaks?.length === 1);
  assert.equal(editor.strokesAt(fill.parent, 15, 15, 0).length, 1); assert.equal(editor.strokesAt(fill.parent, 32, 28, 0).length, 0, 'the hole is not filled');
});

test('screen and world maps are inverses in every geometry', () => {
  for (const geometry of ['plane', 'sphere', 'space'] as const) {
    const view = new WorldView(); view.resize(800, 600); view.setGeometry(geometry, 10);
    view.pose = { x: 3, y: 4, zoom: 40, angle: 0.4, height: 3, pitch: -0.5 };
    for (const [sx, sy] of [[400, 300], [470, 380], [250, 420]]) {
      const at = view.locate(sx, sy)!, back = view.project({ x: at[0], y: at[1] }, 0, 0); near(back.x, sx, 1e-6); near(back.y, sy, 1e-6);
      const chart = { x: 2.5, y: 4.5 }, p = view.toChart(chart, sx, sy)!, again = view.project(chart, ...p); near(again.x, sx, 1e-6); near(again.y, sy, 1e-6);
    }
    const pose = view.pose; near(pose.x, 3); near(pose.y, 4); near(pose.angle, 0.4);
  }
});

test('zooming keeps the point under the pointer; a globe rolls all the way round', () => {
  const view = new WorldView(); view.resize(800, 600);
  const before = view.locate(100, 50)!; view.zoomBy(7, 100, 50); const after = view.locate(100, 50)!;
  near(before[0], after[0]); near(before[1], after[1]);
  view.home(); view.setGeometry('sphere', 10);
  for (let i = 0; i < 400; i++) view.pan(0, 2 * Math.PI * 10 * view.zoom / 400);
  near(view.pose.x, 0, 0.05); near(view.pose.y, 0, 0.05);
  const place = view.matrix({ x: 0.1, y: 0.1 })!, exact = view.project({ x: 0.1, y: 0.1 }, place.reach, 0);
  near(place.m[0] * place.reach + place.m[4], exact.x, 0.6);
  const half = betweenPoses({ x: 0, y: 0, zoom: 1, angle: 0 }, { x: 100, y: 0, zoom: 100, angle: 1 }, 1); near(half.x, 100); near(half.zoom, 100);
});

test('pen-only input pans with the mouse and draws with the pen', () => {
  let begun = 0, panned = 0;
  const input = new InputController({ strokeBegin: () => begun++, pan: () => panned++ }, { penOnly: true });
  const event = { id: 1, x: 0, y: 0, pressure: 0.5, buttons: 1, button: 0, time: 1000 };
  input.handle({ ...event, kind: 'mouse', phase: 'down' }); input.handle({ ...event, kind: 'mouse', phase: 'move', x: 5 }); input.handle({ ...event, kind: 'mouse', phase: 'up' });
  assert.deepEqual([begun, panned], [0, 1]);
  input.handle({ ...event, kind: 'pen', phase: 'down' }); assert.equal(begun, 1);
});

test('simplify keeps ends and corners', () => {
  assert.deepEqual(simplify([0, 0, 1, 1, 0.01, 1, 2, 0, 1, 2, 2, 1], 0.1), [0, 0, 1, 2, 0, 1, 2, 2, 1]);
  assert.equal(new WorldStore(emptyWorld('x')).root.name, 'x');
});

test('an object is placed and scaled by its own center, wherever its drawing is', () => {
  const { store, view, editor } = setup(), id = editor.addObject('off center')!, layer = store.layersOf(id)[0].id, parent = store.object(id)!.parent!;
  store.apply([{ put: { kind: 'stroke', id: 'far', parent: layer, order: 1, x: 5, y: 2, step: 0.1, color: '#000000', size: 1, opacity: 1, points: [0, 0, 1, 10, 0, 1] } as unknown as StrokeRecord }]);
  assert.ok(store.bounds(id).x + store.bounds(id).width > 5, 'its drawing is off to the side');
  editor.patchObject(id, { x: 3, y: -1 });
  const center = () => { const [sx, sy] = screen(view, 3, -1), at = editor.toLocal(id, sx, sy)!; near(at[0], 0); near(at[1], 0); };
  center(); editor.patchObject(id, { scale: 2.5 }); center();
  view.pose = editor.centerPose(id); { const at = editor.toLocal(id, 400, 300)!; near(at[0], 0); near(at[1], 0); } near(view.pose.x, 3); near(view.pose.y, -1);
  const before = view.pose, origin = editor.centerPose(parent); assert.deepEqual(view.pose, before, 'looking up a camera does not move it'); near(origin.x, 0); near(origin.y, 0);
});

test('changing parents keeps an object where and as large as it is', () => {
  for (const geometry of ['plane', 'sphere'] as const) {
    const { store, view, editor } = setup(); store.apply([{ put: { ...store.root, geometry } }]); view.setGeometry(geometry, store.root.radius); view.home();
    const a = editor.addObject('a', 430, 310)!, b = editor.addObject('b', 380, 290)!;
    editor.patchObject(a, { scale: 3 }); editor.patchObject(b, { scale: 0.5 });
    const seen = () => { const frame = editor.frameOf(b)!, p = view.project(frame.chart, frame.m[4], frame.m[5]); return [p.x, p.y, editor.pixelsPerUnit(b)]; }, before = seen(), first = store.object(b);
    const same = () => seen().forEach((value, i) => near(value, before[i], 1e-3));
    assert.ok(editor.reparent(b, a)); assert.equal(store.object(b)!.parent, a); near(store.object(b)!.scale, 0.5 / 3); same();
    assert.equal(editor.reparent(a, b), false, 'not into something inside it'); assert.equal(editor.reparent(a, a), false);
    assert.ok(editor.reparent(b, ROOT)); assert.equal(store.object(b)!.parent, ROOT); near(store.object(b)!.scale, 0.5); same();
    editor.undo(); editor.undo(); assert.deepEqual(store.object(b), first);
  }
});

test('an object may be moved by whoever may edit it, and nesting stays within its limit', () => {
  const { store, view, editor } = setup(), a = editor.addObject('a')!, b = editor.addObject('b', 700, 300)!;
  editor.may = (object) => object === a;
  assert.ok(editor.grab(a, 400, 300)); editor.move(...screen(view, 1, 1), 1); editor.end(); near(store.object(a)!.x, 1);
  assert.equal(editor.grab(b, 700, 300), false);
  const chain = (top: string, length: number) => { let last = top; for (let i = 0; i < length; i++) { store.apply([{ put: { ...store.object(a)!, id: `${top}-${i}`, parent: last } }]); last = `${top}-${i}`; } return last; };
  const deep = chain(a, 20); chain(b, 15);
  assert.equal(editor.reparent(b, deep), false); assert.ok(editor.reparent(b, `${a}-5`));
});

test('with snapping on, moved objects and shapes go to grid intersections of the open object', () => {
  const { store, view, editor } = setup(), near2 = (at: number[], to: number[]) => at.forEach((value, i) => near(value, to[i], 1e-6)), id = editor.addObject('a', 417, 309)!;
  const at = () => { const { x, y } = store.object(id)!; return [x, y]; };
  const drag = (dx: number, dy: number) => { assert.ok(editor.grab(id, 417, 309)); editor.move(417 + dx, 309 + dy, 1); editor.end(); };
  drag(60, 0); near(at()[0], 77 / DEFAULT_ZOOM, 1e-6); editor.undo();
  editor.setTools({ snap: true }); assert.equal(editor.gridGap, 1);
  // A unit is a unit at any zoom.
  { const pose = view.pose; for (const zoom of [0.5, 8, 64, 700, 9000]) { view.pose = { ...pose, zoom }; assert.equal(editor.gridGap, 1); assert.deepEqual(editor.snapped([2.4, -7.6]), [2, -8]); } view.pose = pose; }
  drag(60, 70); assert.deepEqual(at(), [1, 1]);
  // Shapes: both ends, whichever way the view is turned.
  const box = () => { const stroke = strokes(store).at(-1)!, b = store.strokeBox(stroke), half = stroke.size / 2; return [b.x + half, b.y + half, b.x + b.width - half, b.y + b.height - half]; };
  editor.setTools({ tool: 'shape', shape: 'rectangle', filled: true }); draw(editor, [[395, 310], [520, 440]]);
  { const [x0, y0, x1, y1] = box(); near2([x0, y0, x1, y1], [0, 0, 2, 2]); }
  view.pose = { ...view.pose, angle: 0.4 }; draw(editor, [[...screen(view, -3.2, 1.1)], [...screen(view, -0.9, 3.8)]]); near2(box(), [-3, 1, -1, 4]);
  editor.setTools({ snap: false }); draw(editor, [[...screen(view, 0.3, 0.3)], [...screen(view, 1.3, 0.8)]]); assert.ok(Math.abs(box()[0] % 1) > 0.05);
  // A shape smaller than the grid leaves nothing.
  editor.setTools({ snap: true }); { const count = strokes(store).length; draw(editor, [[...screen(view, 5.1, 5.1)], [...screen(view, 5.3, 5.3)]]); assert.equal(strokes(store).length, count); }
  // Inside an object, which is one unit across, the grid has ten squares to the unit, at any zoom too.
  editor.open(id); view.pose = editor.poseFor(id); for (const zoom of [view.zoom / 50, view.zoom, view.zoom * 50]) { view.pose = { ...view.pose, zoom }; assert.equal(editor.gridGap, 0.1); assert.deepEqual(editor.snapped([0.27, -0.04]), [0.3, 0]); }
});

test('objects belong to a layer of their parent, above its strokes and below the layers over it', () => {
  const { store, editor } = setup(), ground = store.layersOf(ROOT)[0].id, a = editor.addObject('a')!;
  assert.equal(store.object(a)!.layer, ground);
  editor.addLayer(); const sky = editor.layer!.id, b = editor.addObject('b')!, c = editor.addObject('c')!; assert.equal(store.object(b)!.layer, sky);
  const shown = () => store.shownObjects(ROOT).map((item) => item.name).join('');
  assert.equal(shown(), 'abc'); assert.equal(editor.objectAt(400, 300)?.id, c);
  editor.shift(b, true); assert.equal(shown(), 'acb'); assert.equal(editor.shift(a, true), false, 'only among objects of its layer');
  editor.shift(sky, false); assert.equal(shown(), 'cba'); assert.equal(editor.objectAt(400, 300)?.id, a); editor.undo();
  editor.patchLayer(sky, { visible: false }); assert.equal(shown(), 'a'); assert.equal(editor.objectAt(400, 300)?.id, a); editor.undo();
  editor.patchLayer(ground, { locked: true }); assert.equal(editor.grab(a, 400, 300), false); editor.undo(); assert.ok(editor.grab(a, 400, 300)); editor.cancel();
  assert.ok(editor.setLayer(a, sky)); assert.equal(shown(), 'cba'); assert.equal(editor.setLayer(a, 'nowhere'), false);
  const copy = new WorldStore(parseWorld(serializeWorld(store)).records); assert.equal(copy.shownObjects(ROOT).map((item) => item.name).join(''), 'cba'); assert.equal(copy.object(b)!.layer, sky);
  // Without its layer an object is on top; a new parent means one of its layers.
  editor.remove(sky); assert.equal(store.layerFor(store.object(b)!)!.id, ground); assert.equal(shown().length, 3);
  assert.ok(editor.reparent(b, a)); assert.equal(store.object(b)!.layer, store.layersOf(a)[0].id);
});

test('brush kinds: a stroke keeps its tip, and its outlines match the dabs of the raster brush', () => {
  const { store, editor } = setup(), kinds = KRITA_BASIC_PACK.filter((brush) => !brush.eraser);
  for (const brush of kinds) {
    editor.setTools({ tool: 'brush', brush, size: 40, opacity: 1 }); editor.begin(100, 100, 0.6); editor.move(200, 100, 0.6); editor.end();
    const stroke = strokes(store).at(-1)!; assert.deepEqual(stroke.tip, tipOf(brush), brush.name); assert.deepEqual(sanitizeRecord(JSON.parse(JSON.stringify(packRecord(stroke)))), stroke);
    if (!stroke.tip) continue;
    // Across the middle of a straight stroke, compared with dabs at the same pressure.
    const size = 40, surface = new TiledSurface(), raster = new RasterStroke(surface, { ...brush, opacity: 1 }, '#000000', false, size);
    raster.add({ x: 40, y: 100, pressure: 0.6 }); raster.add({ x: 260, y: 100, pressure: 0.6 }); raster.finish();
    const radius = radiusAt({ ...stroke, size }, 0.6), levels = tipLevels(stroke.tip, stroke.pressureGamma, [[40, 100, radius, 0.6, 260, 100, radius, 0.6]], 48);
    for (let i = 1; i < levels.length; i++) assert.ok(levels[i].coverage > levels[i - 1].coverage);
    for (let y = 80; y < 120; y++) {
      const inside = levels.filter(({ outlines }) => outlines.some(({ circles, quads }) => quads.some((quad) => pointInPolygon(150.5, y + 0.5, [[quad[0], quad[1]], [quad[2], quad[3]], [quad[4], quad[5]], [quad[6], quad[7]]])) || circles.some(([cx, cy, r]) => brush.ratio === 1 && Math.hypot(150.5 - cx, y + 0.5 - cy) < r)));
      const image = surface.read({ x: 150, y, width: 1, height: 1 }), drawn = inside.at(-1)?.coverage ?? 0, dabs = image.data[3] / 255, edge = Math.abs(Math.abs(y + 0.5 - 100) - radius * (brush.ratio < 1 ? Math.hypot(Math.SQRT1_2, Math.SQRT1_2 * brush.ratio) : 1)) < 1.5;
      if (!edge) assert.ok(Math.abs(drawn - dabs) < 0.08, `${brush.name} at ${y}: ${drawn} for ${dabs}`);
    }
  }
  const copy = new WorldStore(parseWorld(serializeWorld(store)).records); assert.deepEqual(strokes(copy).map((item) => item.tip), strokes(store).map((item) => item.tip));
  // Without pressure a pen makes even strokes, and lines and shapes never have a tip.
  const pencil = kinds.find((brush) => brush.name.includes('Pencil-2'))!; editor.setTools({ brush: pencil, pressure: false }); editor.begin(100, 100, 0.3); editor.move(200, 100, 0.4); editor.end();
  { const stroke = strokes(store).at(-1)!; assert.equal(stroke.points[2], 1); assert.equal(stroke.sizePressure, false); assert.equal(stroke.tip!.opacityPressure, undefined); }
  editor.setTools({ tool: 'line' }); draw(editor, [[100, 100], [200, 150]]); assert.equal(strokes(store).at(-1)!.tip, undefined);
  // Nonsense from outside is put in range or left out.
  const raw = packRecord(strokes(store)[0]); assert.equal((sanitizeRecord({ ...raw, tip: 'soft' }) as StrokeRecord).tip, undefined);
  assert.deepEqual((sanitizeRecord({ ...raw, tip: { hardness: -4, flow: NaN, ratio: 0, angle: 1e9, spacing: 0 } }) as StrokeRecord).tip, { hardness: 0, flow: 1, spacing: 0.02, ratio: 0.05, angle: 360 });
});
