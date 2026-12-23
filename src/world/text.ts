import { formatValue, keyed, parseBoolean, parseCommands, parseNumber, positional, type Command } from '../document/syntax';
import { newId, packPoints, ROOT, rootRecord, sanitizeRecord, type StrokeRecord, type WorldRecord } from './model';
import type { WorldStore } from './store';
import { parseTip, tipText } from './tip';

/**
 * `.world` files: the engine's plain-text command syntax, nested like the world itself. Later lines are drawn on top.
 *
 *   \world[name=home, geometry=plane]
 *   \world_layer[l1, name=ground, [
 *     \world_stroke[s1, x=0, y=0, color=#202733, size=0.5, step=0.125, points=p0 0 32 4 1 2]
 *   ]]
 *   \world_object[o1, name=tree, x=4, y=2, [
 *     \world_layer[...]
 *   ]]
 */
const num = (value: number) => String(Number(value.toPrecision(12)));
type Field = [string, string | number | undefined | false];
const args = (id: string, fields: Field[], flags: string[] = []) =>
  [id, ...fields.filter((field): field is [string, string | number] => field[1] !== undefined && field[1] !== false).map(([key, value]) => `${key}=${typeof value === 'number' ? num(value) : formatValue(value)}`), ...flags].join(', ');

function strokeText(stroke: StrokeRecord, pad: string) {
  return `${pad}\\world_stroke[${args(stroke.id, [['x', stroke.x], ['y', stroke.y], ['color', stroke.color], ['size', !stroke.fill && stroke.size], ['opacity', stroke.opacity !== 1 && stroke.opacity],
    ['min', stroke.sizePressure && stroke.minSize], ['gamma', stroke.pressureGamma !== 1 && stroke.pressureGamma], ['tip', stroke.tip && tipText(stroke.tip)], ['breaks', stroke.breaks?.join(' ')], ['step', stroke.step], ['points', packPoints(stroke)]], stroke.fill ? ['fill'] : [])}]`;
}

export function serializeWorld(store: WorldStore) {
  const { root } = store, lines = [`\\world[${args('version=1', [['name', root.name], ['geometry', root.geometry], ['radius', root.geometry === 'sphere' && root.radius], ['background', root.background], ['stats', root.stats?.replace(/\n/g, '\\n')]])}]`];
  const visit = (id: string, pad: string) => {
    for (const child of store.childrenOf(id)) {
      if (child.kind === 'layer') {
        lines.push(`${pad}\\world_layer[${args(child.id, [['name', child.name], ['opacity', child.opacity !== 1 && child.opacity]], [...child.visible ? [] : ['hidden'], ...child.locked ? ['locked'] : []])}, [`);
        for (const stroke of store.strokesOf(child.id)) lines.push(strokeText(stroke, `${pad}  `));
        lines.push(`${pad}]]`);
      } else if (child.kind === 'object') {
        lines.push(`${pad}\\world_object[${args(child.id, [['name', child.name], ['x', child.x], ['y', child.y], ['scale', child.scale !== 1 && child.scale], ['angle', child.angle], ['layer', child.layer], ['stats', child.stats?.replace(/\n/g, '\\n')]])}, [`);
        visit(child.id, `${pad}  `);
        lines.push(`${pad}]]`);
      }
    }
  };
  visit(ROOT, '');
  return lines.join('\n') + '\n';
}

/** Read a `.world` file. Unreadable entries are skipped and counted; a file without `\world[…]` is an error. */
export function parseWorld(text: string): { records: WorldRecord[]; skipped: number } {
  const records: WorldRecord[] = [], ids = new Set<string>([ROOT]);
  let root: WorldRecord | undefined, skipped = 0, order = 0;
  const add = (raw: Record<string, unknown>) => {
    const id = typeof raw.id === 'string' && !ids.has(raw.id) ? raw.id : newId();
    const record = sanitizeRecord({ ...raw, id, order: ++order });
    if (!record) { skipped++; return undefined; }
    ids.add(id); records.push(record);
    return id;
  };
  const read = (command: Command, parent: string, inLayer: boolean, depth: number) => {
    const o = keyed(command.args), plain = positional(command.args), body = plain.find((value) => value.startsWith('[') && value.endsWith(']')), [id] = plain, flag = (name: string) => plain.includes(name);
    const value = (key: string, fallback: number) => parseNumber(o[key], fallback), stats = o.stats?.replace(/\\n/g, '\n');
    if (command.name === 'world_stroke' && inLayer) {
      add({ kind: 'stroke', id, parent, x: value('x', 0), y: value('y', 0), color: o.color, size: value('size', flag('fill') ? 0 : 1), opacity: value('opacity', 1), minSize: value('min', 0), sizePressure: o.min !== undefined,
        pressureGamma: value('gamma', 1), tip: parseTip(o.tip), step: value('step', 1 / 64), points: o.points, fill: flag('fill'), breaks: o.breaks?.split(' ').map(Number) });
      return;
    }
    const layer = command.name === 'world_layer';
    if (inLayer || depth > 31 || (!layer && command.name !== 'world_object')) { skipped++; return; }
    const added = layer ? add({ kind: 'layer', id, parent, name: o.name, opacity: value('opacity', 1), visible: !flag('hidden') && parseBoolean(o.visible, true), locked: flag('locked') })
      : add({ kind: 'object', id, parent, name: o.name, x: value('x', 0), y: value('y', 0), scale: value('scale', 1), angle: value('angle', 0), layer: o.layer, stats });
    if (added && body) for (const item of parseCommands(body.slice(1, -1))) if (item.type === 'command') read(item.command, added, layer, depth + 1);
  };
  for (const item of parseCommands(text.replace(/\r\n?/g, '\n'))) {
    if (item.type !== 'command') continue;
    if (item.command.name === 'world') {
      const o = keyed(item.command.args);
      root ??= sanitizeRecord({ ...rootRecord(), name: o.name, geometry: o.geometry, radius: parseNumber(o.radius, 10), background: o.background, stats: o.stats?.replace(/\\n/g, '\n') });
    } else read(item.command, ROOT, false, 0);
  }
  if (!root) throw new Error('this is not a world file: it has no \\world[…] line.');
  return { records: [root, ...records], skipped };
}
