# visual.editor

A cross-platform engine for layered sketching. Raster and vector layers live in one document. The engine has a plaintext document model, a Krita-style brush engine, tiled undo history, input gesture handling and a Canvas2D compositor. It uses no framework and no Node APIs, so it runs in browsers, workers, Tauri webviews and Node.

It's designed so that a host app ([Notework](https://github.com/legitminh/notework), or a standalone image editor) only has to provide UI and file IO.

```ts
import { VisualEditor, ViewTransform, CanvasRenderer, InputController, fromPointerEvent } from 'visual.editor';

const editor = await VisualEditor.open(mainText, { read: (ref) => loadBlob(ref) }, { base: 'sketch' });
const view = new ViewTransform(editor.width, editor.height);
const renderer = new CanvasRenderer(canvasElement, editor, view);
const input = new InputController({
  strokeBegin: (p) => editor.beginStroke(...view.toDocument(p.x, p.y), p.pressure, 'brush'),
  strokeMove: (p) => editor.strokeTo(...view.toDocument(p.x, p.y), p.pressure),
  strokeEnd: () => editor.endStroke(),
  undo: () => editor.undo(), redo: () => editor.redo()
});
const { main, files, versions } = await editor.save(); // write files, then editor.markSaved({ main, versions })
```

Documents look like this (lower lines are drawn on top):

```
\image_editor_config[width=1920, height=1080, history=100, palette=#202733 #ffffff]
\image_editor_state[tool=brush, color=#202733, brush=brushes/basic-1.vbrush, brush_size=8]
\image_editor_brushes[brushes/basic-1.vbrush]
\image_editor_raster[sketch.background.png, 0, 0, name=Background]
\image_editor_vector[sketch.ink.svg, 0, 0, name=Ink]
```

See [docs/architecture.md](docs/architecture.md) for the design and the work plan.

## Optional Keyflow UI

The engine stays framework-free. Svelte applications can opt into the shared drawing UI without adding it to clients that only import `visual.editor`:

```svelte
<script lang="ts">
  import { ReferenceIcon, ReferenceTool } from 'visual.editor/keyflow';
  let tool: { toggle(): void }, visible = $state<boolean>();
</script>

<button aria-label="reference" onclick={() => tool.toggle()}><ReferenceIcon /></button>
<div class="viewport"><canvas></canvas><ReferenceTool bind:this={tool} bind:visible {editor} /></div>
```

`ToolPane` is the pane of a tool's options, shared by every editor: it opens over the host's `<div class="drawing-bar">` toolbar, holds a `<div class="tool-stream">` of options, and opens with `enter()` or `bind:open` (`persistent` keeps it open while drawing). `SidePane` is a pane beside the canvas that leaves the toolbar in use. Both keep one rule, decided by Keyflow and never by the host: an exit on top always, and one after the content if and only if the pane scrolls.

`TransformTools` is the toolbar of the transform tool. The host shows it in place of its other tools and applies what it asks for: `onturn(angle)`, `onsize(axis, steps)`, `onmove(right, down)`, `onsnap()`, `onreset()` and `onexit()` (Escape, which keeps the result). Its keys are fixed: `h` and `l` turn, `k` `i` `o` make larger and `j` `u` `y` smaller (all, horizontal, vertical), and `w` `a` `s` `d` move. A tap is one step; held, an action goes on ever faster, and turning goes round without end. With `snap`, steps are whole: `nextAngle` goes by 45°, and `growQuad` and `nudgeQuad` keep the box around the selection on whole pixels. Without it a hold is smooth. A `SnapKey` makes ⌘ (Ctrl elsewhere) switch snapping when it is tapped alone, and invert it while it is held: call its `down` and `up` from the `HoldLayer keys="mod"` that also has undo and redo.

`ColorPalette` (palette, recent colors and the `ColorWheel` setter), `BrushTypes` (four recent types, then all behind …) and `BrushConfigure` (a brush's hardness, flow, spacing, smoothing, min size, roundness, angle and pen pressure) are the options every brush panel shows in its `tool-stream`, in Keyflow's interface language. `SlotIcon` is a brush on the toolbar. Their buttons are `Control`, a Keyflow button with an accessible name, a tooltip and a pressed state; a host whose buttons do more gives its own with `setControl`. Use these instead of copying them, so the editors stay the same.

`RulerTool` lays the ruler on the drawing, in document space: clear glass with a refracting edge, dragged to move, pinched to turn and size, sized by its handles, tapped (or chosen by its keypath) to open its config. The host shows `RulerBar` in its toolbar while `editing`, as with `TransformTools`: kind (straight, circle, ellipse), `h` and `l` turn (held, faster), a turning slider and an angle box, `j` and `k` size, size boxes, and hide. Bind `ruler` to both. `ToolIcon` holds the drawing toolbars' icons, so every editor shows the same ones.

`ReferenceTool` floats reference photographs over the viewport as frameless panes. Each image is a Keyflow button with its keypath to its left; choosing it (or its keypath) opens its config. An image keeps its aspect, starts with its longer side at 12 grid cells, and can be dragged anywhere and resized by its corner, pinch or wheel; positions and sizes persist. The config holds hold-to-repeat smaller/larger, default size, crop, replace, delete, view source, and import or search for new images. Cropping never changes the image: it saves a view of it (`view` on the reference), and inward arrows at each edge's midpoint move that edge, hold to repeat, wrapping back to the image's edge when they meet the opposite one; reset returns to the whole image. With no images, a small tools pane offers import (or photo drop) and search; search opens its own pane, a Keyflow `PanesBrowser` of Openverse or Wikimedia Commons results. `toggle()` (and bindable `visible`) shows or hides every pane. Search selections retain their creator, licence and source link. `EyedropperIcon` is a pipette whose glass shows its `color` prop, so a toolbar button can show the brush color and, while sampling, the color under the pointer. `editor` is a `VisualEditor`, or a `ReferenceShelf` where the drawing is not a document (frame.world's shared worlds): the shelf holds the references in memory and the host saves them. The host must already mount Keyflow and import its stylesheet. Svelte and `@legitminh/keyflow` are optional peers, so importing only the engine never pulls the UI into a static build.

## Develop

```sh
pnpm install
pnpm check   # type-check
pnpm test    # unit tests (node:test + tsx)
```

To develop it alongside Notework, link the two checkouts as siblings. Notework depends on `link:../visual.editor` and Vite compiles this package's TypeScript sources directly, so edits show up immediately.

## License

MIT
