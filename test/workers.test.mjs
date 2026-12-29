import test from 'node:test';
import assert from 'node:assert/strict';
import { workerDemo } from '../public/workers.js';

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  return workerDemo({
    btn: (_, text) => text,
    h: value => value.replaceAll('<', '&lt;'),
    redraw() {},
  });
}

test('one job at a time, one receipt, scoped and escaped', t => {
  const w = setup(t);
  w.act('start', '<alpha>');
  w.act('start', 'beta');
  for (let i = 0; i < 3; i++) t.mock.timers.tick(1500);
  w.act('stop');
  assert.match(w.thread('<alpha>'), /Completed/);
  assert.match(w.view(), /&lt;alpha>/);
  assert.doesNotMatch(w.view(), /<alpha>/);
  assert.equal(w.view().match(/ · Pass/g).length, 3);
  assert.doesNotMatch(w.thread('beta') + w.thread(''), /Completed/);
});

test('paused runs expire once and cannot resume', t => {
  const w = setup(t);
  w.act('start');
  w.act('pause');
  t.mock.timers.tick(60000);
  w.act('resume');
  t.mock.timers.tick(60000);
  assert.match(w.thread(''), /Timed out/);
  assert.equal(w.view().match(/Simulation #/g).length, 1);
});

test('bounded history, cleanup and no late delivery after lock', t => {
  const w = setup(t);
  for (let i = 0; i < 6; i++) {
    w.act('start', 'private');
    w.act('stop');
  }
  assert.equal(w.view().match(/Simulation #/g).length, 5);
  assert.doesNotMatch(w.view(), /Simulation #1/);
  w.act('start', 'private');
  w.reset();
  t.mock.timers.tick(90000);
  assert.doesNotMatch(w.view(), /private|Simulation #/);
  w.act('start');
  assert.match(w.thread(''), /Running/);
});
