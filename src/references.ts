import { normalizeView, type ReferenceEntry, type ReferenceSource } from './document/model';

/** A non-exported reference photograph and its persisted viewport settings. */
export interface ReferenceAsset {
  entry: ReferenceEntry;
  blob?: Blob;
  missing: boolean;
  error?: string;
  version: number;
  savedVersion: number;
}
export interface NewReference {
  blob: Blob;
  width: number;
  height: number;
  name?: string;
  source?: ReferenceSource;
  creator?: string;
  license?: string;
  landing?: string;
}
export type ReferencePatch = Partial<Pick<ReferenceEntry, 'x' | 'y' | 'scale' | 'name' | 'view'>>;

/** What the reference panes work on: a `VisualEditor`, or a `ReferenceShelf` where the drawing is not a document. */
export interface ReferenceHost {
  readonly references: readonly ReferenceAsset[];
  readonly activeReference: ReferenceAsset | undefined;
  on(listener: (change: string) => void): () => void;
  addReference(reference: NewReference): ReferenceAsset;
  replaceReference(id: string, reference: NewReference): ReferenceAsset | undefined;
  updateReference(id: string, patch: ReferencePatch): boolean;
  selectReference(id: string): boolean;
  removeReference(id: string): boolean;
}

/** The references of a host, and the id of the selected one. */
interface ReferenceHolder { references: ReferenceAsset[]; state: { reference?: string } }
let sequence = 0;

export function addReferenceTo(holder: ReferenceHolder, file: string, reference: NewReference) {
  let id: string;
  do id = `ref-${(++sequence).toString(36)}`; while (holder.references.some((item) => item.entry.id === id));
  const entry: ReferenceEntry = { id, file, width: reference.width, height: reference.height,
    x: 0.68, y: 0.08, scale: 1, ...(reference.name ? { name: reference.name } : {}),
    ...(reference.source ? { source: reference.source } : {}), ...(reference.creator ? { creator: reference.creator } : {}),
    ...(reference.license ? { license: reference.license } : {}), ...(reference.landing ? { landing: reference.landing } : {}) };
  const asset: ReferenceAsset = { entry, blob: reference.blob, missing: false, version: 1, savedVersion: 0 };
  holder.references.push(asset); holder.state.reference = id;
  return asset;
}
export function replaceReferenceIn(holder: ReferenceHolder, id: string, reference: NewReference) {
  const asset = holder.references.find((item) => item.entry.id === id);
  if (!asset) return undefined;
  const { view: _view, ...entry } = asset.entry;
  asset.entry = { ...entry, width: reference.width, height: reference.height,
    ...(reference.name ? { name: reference.name } : {}), ...(reference.source ? { source: reference.source } : {}),
    creator: reference.creator, license: reference.license, landing: reference.landing };
  asset.blob = reference.blob; asset.missing = false; asset.error = undefined; asset.version++;
  holder.state.reference = id;
  return asset;
}
export function updateReferenceIn(holder: ReferenceHolder, id: string, patch: ReferencePatch) {
  const asset = holder.references.find((item) => item.entry.id === id);
  if (!asset) return false;
  const { view: _view, ...entry } = asset.entry, view = 'view' in patch ? normalizeView(patch.view) : asset.entry.view;
  const { view: _patchView, ...rest } = patch;
  asset.entry = { ...entry, ...rest, ...(view ? { view } : {}),
    ...(patch.x === undefined ? {} : { x: Math.max(0, Math.min(1, patch.x)) }),
    ...(patch.y === undefined ? {} : { y: Math.max(0, Math.min(1, patch.y)) }),
    ...(patch.scale === undefined ? {} : { scale: Math.max(0.2, Math.min(8, patch.scale)) }) };
  return true;
}
export function selectReferenceIn(holder: ReferenceHolder, id: string) {
  if (!holder.references.some((reference) => reference.entry.id === id)) return false;
  holder.state.reference = id; return true;
}
export function removeReferenceFrom(holder: ReferenceHolder, id: string) {
  const index = holder.references.findIndex((reference) => reference.entry.id === id);
  if (index < 0) return false;
  holder.references.splice(index, 1);
  if (holder.state.reference === id) holder.state.reference = holder.references[Math.min(index, holder.references.length - 1)]?.entry.id;
  return true;
}

/**
 * Reference photographs apart from any document, for a host such as a shared world, where they belong to the person
 * looking and not to the drawing. The host keeps them: save `references` after a change, and give them back here.
 */
export class ReferenceShelf implements ReferenceHost {
  readonly references: ReferenceAsset[];
  private state: { reference?: string };
  private listeners = new Set<(change: string) => void>();
  constructor(references: readonly ReferenceAsset[] = []) { this.references = [...references]; this.state = { reference: references[0]?.entry.id }; }
  private get holder() { return { references: this.references, state: this.state }; }
  get activeReference() { return this.references.find((reference) => reference.entry.id === this.state.reference) ?? this.references[0]; }
  on(listener: (change: string) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  private changed<T>(result: T) { if (result) for (const listener of this.listeners) listener('references'); return result; }
  addReference(reference: NewReference) { return this.changed(addReferenceTo(this.holder, reference.name ?? 'reference', reference)); }
  replaceReference(id: string, reference: NewReference) { return this.changed(replaceReferenceIn(this.holder, id, reference)); }
  updateReference(id: string, patch: ReferencePatch) { return this.changed(updateReferenceIn(this.holder, id, patch)); }
  selectReference(id: string) { return this.changed(selectReferenceIn(this.holder, id)); }
  removeReference(id: string) { return this.changed(removeReferenceFrom(this.holder, id)); }
}
