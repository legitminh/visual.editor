import assert from 'node:assert/strict';
import test from 'node:test';
import { InputController, type RawPointer } from '../src/input/controller';

// Regression: ISSUE-001 — a physical stylus always draws and never pans.
// Found by /qa on 2026-12-11
// Report: legitminh/notework/.gstack/qa-reports/run-20261212T042013Z/qa-report-svg-gestures-2026-12-11.md
test('pen always draws while fingers follow the stylus-only navigation policy', () => {
  const log: string[] = [];
  const input = new InputController({
    strokeBegin: (point) => log.push(`begin:${point.kind}`),
    strokeMove: (point) => log.push(`move:${point.kind}`),
    strokeEnd: (point) => log.push(`end:${point.kind}`),
    strokeCancel: () => log.push('cancel'),
    pan: () => log.push('pan'),
    pinch: (phase) => log.push(`pinch:${phase}`)
  }, { panMode: true });
  const sample = (id: number, kind: RawPointer['kind'], phase: RawPointer['phase'], x: number, time: number): RawPointer => ({
    id, kind, phase, x, y: 10, pressure: phase === 'up' ? 0 : 0.5, buttons: phase === 'up' ? 0 : 1, button: 0, time
  });

  input.handle(sample(1, 'pen', 'down', 10, 0));
  input.handle(sample(1, 'pen', 'move', 20, 10));
  input.handle(sample(1, 'pen', 'up', 30, 20));
  assert.deepEqual(log, ['begin:pen', 'move:pen', 'end:pen']);

  log.length = 0;
  input.options.panMode = false;
  input.handle(sample(2, 'touch', 'down', 10, 1000));
  input.handle(sample(2, 'touch', 'move', 20, 1010));
  input.handle(sample(3, 'touch', 'down', 30, 1020));
  input.handle(sample(2, 'touch', 'move', 25, 1030));
  input.handle(sample(2, 'touch', 'up', 25, 1040));
  input.handle(sample(3, 'touch', 'up', 30, 1050));
  assert.deepEqual(log, ['begin:touch', 'move:touch', 'cancel', 'pinch:begin', 'pinch:move', 'pinch:end']);

  log.length = 0;
  input.options.stylusOnly = true;
  input.handle(sample(4, 'touch', 'down', 10, 2000));
  input.handle(sample(4, 'touch', 'move', 20, 2010));
  input.handle(sample(4, 'touch', 'up', 20, 2020));
  assert.deepEqual(log, ['pan']);
});
