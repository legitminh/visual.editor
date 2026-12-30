# visual.editor architecture and work plan

## Goal

A sketching engine that is as fast as Krita, Photoshop or Procreate and runs on every platform, used inside Notework and as a standalone image editor. Native apps are built with Tauri's webview, so the engine uses no Node APIs and no particular UI framework. The host app owns UI and storage. The engine owns the document, pixels, strokes, history, input interpretation and rendering.

```
            ┌──────────── host (Notework, standalone app, Tauri shell) ────────────┐
            │  UI widgets · file IO (OPFS, FS Access, GitHub) · brush storage       │
            └───────▲───────────────▲───────────────────▲──────────────────▲───────┘
   RawPointer       │  LayerIO      │  save() files     │  on(change)      │ canvas
            ┌───────┴──┐  ┌─────────┴────────┐  ┌───────┴────────┐  ┌──────┴────────┐
            │  input/  │  │     editor.ts    │  │   document/    │  │    render/    │
            │controller│─▶│ (command facade) │─▶│ model + syntax │  │   canvas2d    │
            │  view    │  └──┬─────┬──────┬──┘  └────────────────┘  └──────▲────────┘
            └──────────┘     │     │      │                                │ dirty tiles
                    ┌────────▼┐ ┌──▼────┐ ┌▼────────┐                       │
                    │ raster/ │ │vector/│ │ history │───────────────────────┘
                    │ tiles,  │ │strokes│ │ (swap)  │
                    │ paint   │ └───────┘ └─────────┘
                    └─────────┘    brush/ (engine params, presets, importers)
```

## Document model (`src/document`)

A visual document is a **page folder**. The main file `name.visual` is plain text. Each layer is its own asset beside it, so it shows up in a file tree and can be opened, versioned or replaced on its own.

```
\image_editor_config[width=1920, height=1080, history=100, history_mb=256, palette=#202733 #ffffff …]
\image_editor_state[tool=brush, color=#202733, brush=app.asset/editor.visual/brushes/basic-6-details.vbrush, brush_size=6, eraser=…, eraser_size=40, layer=1, recent=#…]
\image_editor_brushes[app.asset/editor.visual/brushes/basic-1.vbrush, …]
\image_editor_raster[sketch.background.png, 0, 0, name=Background]
\image_editor_folder[name=Sky, blend=multiply, \image_editor_effect[shadow, x=8, y=8, blur=8, color=#000000, opacity=0.5], [
  \image_editor_raster[sketch.clouds.png, 0, 0, name=Clouds]
  \image_editor_vector[sketch.ink.svg, 0, 0, name=Ink, opacity=0.8, \image_editor_effect[blur, radius=2]]
]]
```

* Lines lower in the file are drawn on top, inside every folder too.
* Layers form a tree. `\image_editor_folder[…]` ends with a bracketed list of its children (layers or folders, one per line). A folder draws as one layer: its children are composited on their own, so their blend modes only mix with what is below them inside the folder, and the result is blended into the folder's parent.
* The root folder (`ROOT_ID`) is the whole document. It can be selected, so adding goes to the top and a transform moves every layer, but it is never moved, edited or deleted. Selecting any folder lassoes and transforms the layers inside it; folders have no brush.
* A folder's `folded` flag collapses it in layer pickers. Names never keep leading or trailing spaces.
* `flattenNode` exports one folder on its own; `exportStack` gives the tree for layered formats such as OpenRaster, with live effects applied to the pixels.
* `fromImages` builds an editor from an image tree (layers and folders, such as ORA groups). With `document: true` it is a new visual document whose layer files are named after it, ready to save. `exportFiles` returns the text and every layer file without saving, for a zip of the document folder.
* Layer arguments: `file, top_left_x, top_left_y`; folder arguments start with an optional plain name. Both take optional `name=`, `opacity=`, `blend=`, `hidden`, `locked` and any number of `\image_editor_effect[kind, …]` live effects (`blur` radius; `stroke` width, color, opacity; `shadow` x, y, blur, color, opacity; `color` brightness, contrast, saturation, hue), applied in order when drawn. Everything that affects how the document looks is in this file, so it redraws the same anywhere.
* `\image_editor[\c[…]\s[…]\b[…]\r[…]\v[…]\f[…]]` is the compact domain operator (`\e[…]` for effects). Both forms parse to the same model, and `serializeDocument(doc, { compact: true })` writes the compact one.
* Arguments are separated by commas or newlines, so any command can span lines. Use `"quotes"` for values that contain commas or brackets.
* Text that isn't an editor command (comments, notes) is kept at the top of the file.
* `\image_editor_config` holds the document's configuration: canvas size, history limits, palette. `\image_editor_state` records the user's choices (tool, colour, brushes, sizes, active layer, recent colours), so reopening a document picks up where the user left off.
* The host decides how layer references resolve. Notework resolves them relative to the main file first, then by graph path or name.

Raster layer files are PNGs cropped to their content. The crop offset is written as `x, y`, so a layer can be bigger than the canvas or offset from it. Vector layer files are SVGs any viewer can open, kept small so long handwritten documents stay well under a megabyte. A finished stroke keeps only the samples its shape needs: Ramer–Douglas–Peucker over position and pen radius, at a strength the host sets with `VisualEditor.compression` (0 keeps every sample, 1 is strongest; `DEFAULT_COMPRESSION` is 0.9), and saving simplifies at the same strength, which leaves already simplified strokes unchanged. Each stroke is one `<path>` with only its non-default brush settings in `data-brush`:

- A fixed-width stroke is its stroked centre line (`stroke`, `stroke-width`, round caps and joins from the group). The path data is an absolute move then relative lines, which are also its samples.
- A pressure stroke is its filled outline, one closed path per run of overlapping sample circles (miter points where they stay within a tenth of a pixel of the round join, new runs at sharper joints, all wound alike for the nonzero rule). Its samples are in `data-samples`: the first absolute, the rest relative (x, y, pressure).

Coordinates are written to a tenth of a pixel, stroke ids exist only in memory, and files with absolute `data-points` from earlier versions still open.

## Raster engine (`src/raster`)

* **Sparse 128 px tiles** (`TiledSurface`) hold straight-alpha RGBA8 in `Uint8ClampedArray`s. Missing tiles are transparent, layers are unbounded, and empty tiles are pruned. Each tile has a version number, so the renderer uploads only the tiles that changed.
* **Indirect ("wash") painting** works like Krita's. Dabs build a per-stroke coverage mask using alpha-darken: coverage moves toward the dab opacity at the flow rate. Each touched pixel is then recomposited from its pre-stroke value, so overlapping dabs never go past the stroke's opacity. The pre-stroke tile copies are reused as the undo record.
* **Undo by swapping.** A `TileRecorder` keeps one copy per touched tile. Undo and redo swap that copy with the live tile, so a history frame never holds more than one copy of a tile. History is capped by frame count (`history=`) and by memory (`history_mb=`).
* A lasso selection is a scanline polygon mask. It clips painting and can be cleared, or lifted and then moved or resized with bilinear resampling. Each of these is one undo step.

Measured on one CPU core in Node: 38 µs per input sample with an 8 px brush and 264 µs with a 200 px soft brush. Both are well within a 120 Hz frame budget.

* **Layer effects** (`raster/effects.ts`): blur, outside stroke, drop shadow and colour correction, computed on the CPU so every webview gives the same pixels. Live effects on layers and folders are rendered by `effectImage` and cached until the node, its pixels or its children change. `previewEffects` shows an edited list without saving it; `applyEffect` writes one effect into a raster layer's pixels (for flat formats that cannot keep live effects).

## Vector engine (`src/vector`)

Strokes store their samples and brush parameters. The outline is drawn as consistently wound circles plus tangent quads filled with the nonzero rule, so translucent strokes don't darken where they overlap themselves. The eraser removes whole strokes. Lasso selects whole strokes, which can then be moved, scaled or deleted.

Paint tools (`src/vector/shapes.ts`) draw fixed-width strokes. Vector layers keep their editable
stroke geometry; raster layers paint the same geometry into pixels through the raster stroke engine:

* `highlighter`: a freehand stroke, by default 20 px, yellow and 40% opaque.
* `shape`: line, square, rectangle, circle or oval (`state.shape`), dragged from corner to corner and stored as a closed polyline, so it saves, erases and selects like any stroke. A line keeps its two ends; with `snap` (Shift) its angle snaps to 45° steps. A shape with no area is discarded. With `state.shapeFill` (`shape_fill=true`) a shape other than a line is its inside alone: a filled area on vector layers, filled pixels on raster layers. Lines were a tool of their own; `tool=line` opens as the line shape.

Filled areas are vector strokes with `fill` (and `breaks` where each ring after the first starts): closed rings filled even-odd, with no outline. A vector layer file writes each as `<path fill-rule="evenodd" data-fill="1" d="M…Z…"/>`; `outlinePath` and `fillRule` give hosts their path and rule.

The paint bucket (`fillAt`) finds the area around a point whose color is alike on the whole picture as shown (or an `image` the host gives), so lines on any layer bound it. On a raster layer it paints the current color at the brush opacity over the area and under the soft edges around it, inside any selection; on a vector layer it traces the area into a filled area below the strokes around it, and refuses (`open`) an area that runs off the canvas. Either is one undo step.

`editor.ruler` lays a ruler (`src/ruler/ruler.ts`) on the canvas: straight (1:16), circle or ellipse, placed, sized and turned in document pixels. Freehand strokes (brush, eraser, highlighter) cannot go inside it: a `RulerGuide` puts the pen's tip on the edge, offset by the tip's radius at that pressure (`tipRadius`), and a straight ruler keeps the pen on the side it met until it leaves. Rulers are never saved.

`ViewTransform.mirrored` is the flip: the host shows the canvas mirrored (a CSS `scaleX(-1)`), while the renderer and the document stay as they are. `fromViewport` and `toViewport` include the mirror, for pointers and overlays.

The eyedropper is a momentary ability of the drawing tools, not a tool of its own: a host arms it,
samples with `sampleColor` while the pointer is down (to preview the color), and gives the last color
to the brush or paint tool on release, which is active again. It samples either the composited
output of all layers (the default) or the active layer/folder output (`state.eyedropper`).
`sampleColor` is read-only; `pickColor` also makes the sampled color the brush color.

Reference photographs are never exported. Each keeps its whole image; `x`, `y` and `scale` place and size its pane, and an optional `view` (`view=x y w h`, normalized) is the part shown, so cropping is reversible. `updateReference(id, { view })` sets it (the whole image clears it), and `replaceReference` shows a new image whole.

Each paint tool keeps its own size, opacity and color in `state.paints` (`highlighter=20 0.4 #ffd43b` and `shape_paint=3 1 currentColor` in the main file). The color `currentColor` (`INK`) is the host's ink: strokes keep it in their files, and the renderer resolves it through `editor.ink`, so a host can make it follow its theme.

`VisualEditor.vectorPage(base, width, height, strokes)` builds an editor holding a single vector layer and no main file. Hosts use it to edit a plain vector SVG as a page; `resizeCanvas` grows or shrinks the page without adding an undo step.

## Transform (`src/transform`)

`beginTransformSession(allLayers)` lifts the content to transform. That is the lasso-selected pixels, or the vector strokes lying entirely inside the lasso; with no selection it is the whole active layer, and with `allLayers` it is every editable layer. The session keeps a corner quad. Helpers edit that quad and `setTransformQuad` applies the result: `translateQuad`, `moveCorner` (stretch/shear, which gives a projective map), `moveEdge` (scale along one axis), `rotateQuad`, `scaleQuad`, `turnQuad` (to an angle, as `quadAngle` reads it), `stretchQuad` (along the quad's own directions) `growQuad` (steps larger or smaller) and `nudgeQuad` (a move). With snapping `growQuad` steps by a tenth of the selection as it was and makes the upright box around it a whole number of pixels, along its longer side or the side that a stretch changes most; without, it scales smoothly by any part of a step. `stepScale` and `fitScale` are the same for editors with other units. Self-intersecting quads are rejected.

* **Raster pixels** are warped through the inverse homography with bilinear sampling. The renderer previews affine quads on the GPU (`setTransform`) and uses a cached CPU warp for perspective quads.
* **Vector strokes** are mapped point by point, with stroke width scaled by the quad's area ratio.
* `transformOutsideCanvas()` reports content past the canvas edges. `commitTransformSession(keepOutside)` either keeps that content (layers are unbounded) or crops it to the canvas. The whole session is one undo step.

## Brushes (`src/brush`)

* The engine's brush is a Krita-style pixel brush with a generated tip: size, minimum size, pressure for size, opacity and flow, hardness, spacing, ratio, angle, smoothing, pressure gamma and eraser mode. It is stored in `.vbrush` files using the same plaintext syntax (`\visual_brush[…]`).
* Importers:
  * Krita `.kpp`: the PNG `preset` text chunk is read and mapped from the paintbrush auto-tip.
  * GIMP `.vbr`: versions 1.0 and 1.5.
  * MyPaint `.myb`: JSON v3.
* `KRITA_BASIC_PACK` is a set of everyday presets (Basic 1–6, Pencil, Ink, Marker, Airbrush, Erasers) whose parameters approximate Krita's defaults.
* Brush storage belongs to the host. The engine only keeps `reference → Brush` (`editor.addBrush(ref, brush)`) and writes the references to `\image_editor_brushes`.

## Worlds (`src/world`)

A world is an unbounded vector document made of objects, for hosts such as frame.world. It is separate from `VisualEditor` documents and shares their strokes, shapes and input.

* **Records** (`model.ts`): objects, layers and strokes are small immutable records that refer to their parent by id. The world is the root object, and every object is a world of its own; only its placement record says where it sits in its parent. Every object has its own center at (0, 0), as the world has its origin: the placement says where that center is, and the object scales around it (`WorldEditor.centerPose` looks at it). Each object is on one layer of its parent (`layer`): above that layer's strokes, below the layers over it, and hidden, faded and locked with it. Its `angle` turns it around that center. Each has a grid of its own from that center (`gridPower`), and with `tools.snap` moved objects, lines and shapes go to its intersections. `WorldEditor.reparent` moves one into another object without moving it in the world. An edit is a list of `put`/`del` operations, which `WorldStore.apply` checks and returns the inverse of, so undo, multiplayer and storage all use the same thing. `sanitizeOp` cleans input from outside.
* **Precision**: a stroke's points are relative to its own start and stored in steps fitted to the zoom it was drawn at, so drawing works a million units out and inside an object the size of a pixel. Brush sizes are chosen in screen pixels.
* **`.world` files** (`text.ts`) use the same command syntax as `.visual` files.
* **Geometry** (`view.ts`): every item lives in a chart, a flat patch around its anchor. `WorldView` maps charts to the screen for the infinite `plane`, the `sphere` (distances from the anchor are true, so nothing stretches at the poles; its grid is a wrapped cube of equal-angle squares, `globe.ts`) and `space` (a ground plane with upright objects, view only for now). The records are the same for all three.
* **Rendering** (`render.ts`): layers keep a grid per power-of-two stroke size, so only what is on the screen and larger than half a pixel is drawn. Constant-width lines are drawn as one canvas line instead of an outline. The finished scene is cached; a stroke in progress is drawn over it.
* **Paint bucket** (`vector/trace.ts`): the area is found on the picture on the screen, traced into rings and stored as an even-odd filled outline placed under the lines around it.

`visual.editor/world` exports only the parts without a screen, for servers and workers.

## Input (`src/input`)

`InputController` takes `RawPointer` events, which DOM pointer events, Tauri or native touch can all be converted into, and emits stroke begin, move, end and cancel, plus pan, pinch, undo (two-finger tap) and redo (three-finger tap). It also handles:

* palm rejection after pen contact
* stylus-only mode, where one finger pans
* pan mode (space bar or middle button)
* recovery when a release event is lost: a new contact finishes the earlier stroke instead of cancelling it
* smoothing

`ViewTransform` handles conversion between screen and document coordinates, plus fit, clamped panning and zooming around a point.

## Renderer (`src/render`)

`CanvasRenderer` keeps a backing canvas per raster layer and uploads only the tiles that changed (`putImageData`). On each animation frame it walks the layer tree and composites it into a canvas the size of the viewport under one transform; a folder gets its own group canvas when something in it blends or it is translucent, and nodes with live effects are drawn from the editor's cached CPU result. Zooming and panning never touch layer pixels. Vector layers are drawn from cached `Path2D`s, and translucent or blended vector layers are composited through a scratch canvas. Layer blend modes (`blend=multiply` in the main file) use Canvas 2D composite operations; over a transparent background the stack is drawn on an isolated group canvas first, so layers blend with each other and not with the checkerboard. `flatten` applies the same W3C blend formulas on the CPU. With the `page` option there is no checkerboard or canvas border, and `pageColor` fills the area under the page; a host scrolls the page itself.

## Work plan

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Engine core: document syntax, tiles, wash brush, history, vector layers, lasso, PNG codec, input, Canvas2D renderer, Krita basic pack, brush importers, unit tests, framework-free demo | **done (this MVP)** |
| 1 | Notework integration: `.visual` page folders, layer assets in the file tree, missing-layer notices, raw text view, brush library at `app.asset/editor.visual/brushes`, brush and eraser editors (size, colour wheel HSV/RGB, palette, brush type), state saved in the main file, existing images open through the engine | **done (this MVP)** |
| 2 | Speed: run the brush in a Worker over `SharedArrayBuffer` tiles. Move the compositor to WebGL2 with tiles as texture atlases. Predict pointer input with `getPredictedEvents` to cut perceived latency | next |
| 3 | Painting features: textured and image tips (`.kpp` embedded tips, `.gbr`, `.abr`), blend modes, layer groups, clipping masks, smudge and blur engines, ruler and stabiliser modes | next |
| 4 | Selection and transform: rotate and free transform, magic wand, selection feathering, copy and paste between layers and apps | next |
| 5 | Native: Tauri shell with direct file IO, Apple Pencil hover/azimuth via native touch bridge, optional Rust/WASM tile kernels (SIMD) | later |
| 6 | Interop: full ORA groups and blend modes, PSD import, Krita `.kra` import | later |

Run the checks with `pnpm check` (types) and `pnpm test` (Node unit tests). To try the demo, run `npx esbuild demo/main.ts --bundle --format=esm --outfile=demo/main.js`, then serve the `demo/` folder.
