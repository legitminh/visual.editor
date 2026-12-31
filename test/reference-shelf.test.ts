import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReferenceShelf, VisualEditor, type ReferenceHost } from '../src/index';

const photo = (name: string) => ({ blob: new Blob([name]), width: 40, height: 20, name });
/** The panes work the same on a document's references and on a shelf's. */
for (const [kind, make] of [['shelf', () => new ReferenceShelf()], ['document', () => VisualEditor.create('sketch', 10, 10)]] as [string, () => ReferenceHost][])
  test(`references are added, changed, selected and removed in a ${kind}`, () => {
    const host = make(); let changes = 0; const off = host.on(() => changes++);
    const cat = host.addReference(photo('cat')), dog = host.addReference(photo('dog'));
    assert.equal(host.activeReference, dog);
    assert.ok(host.updateReference(cat.entry.id, { x: 2, scale: 100, view: { x: 0, y: 0, width: .5, height: 1 } }));
    assert.deepEqual([cat.entry.x, cat.entry.scale, cat.entry.view?.width], [1, 8, .5]);
    host.replaceReference(cat.entry.id, photo('cow'));
    assert.deepEqual([host.activeReference?.entry.name, cat.entry.view, cat.version], ['cow', undefined, 2]);
    assert.ok(host.selectReference(dog.entry.id)); assert.ok(host.removeReference(dog.entry.id));
    assert.equal(host.activeReference, cat);
    const before = changes; assert.ok(before > 0);
    assert.equal(host.updateReference('none', { x: 0 }), false); assert.equal(changes, before);
    off(); host.removeReference(cat.entry.id); assert.equal(changes, before);
  });
test('a shelf opens with what the host kept, and new ids do not clash', () => {
  const first = new ReferenceShelf(); first.addReference(photo('a')); first.addReference(photo('b'));
  const again = new ReferenceShelf(first.references); again.addReference(photo('c'));
  assert.equal(new Set(again.references.map((item) => item.entry.id)).size, 3);
  assert.equal(first.references.length, 2);
});
