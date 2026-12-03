import test from 'node:test';
import assert from 'node:assert/strict';
import { createExperiment, reconfigureExperiment, step } from '../src/model.js';
import { ExperimentReplay } from '../src/replay.js';

test('seeking integrates from condition changes and restores full turns without changing the live state', () => {
  const initial = createExperiment({ voltageV: 12 });
  const replay = new ExperimentReplay(initial);
  const spun = step(initial, 2);
  replay.record(spun.state, spun.interval.angleDeltaRad);
  const braking = reconfigureExperiment(spun.state, { voltageV: 0 });
  replay.changeCondition(braking);
  const end = step(braking, 1);
  replay.record(end.state, end.interval.angleDeltaRad);

  assert.deepEqual(replay.at(1).state, step(initial, 1).state);
  assert.deepEqual(replay.at(2).state, braking);
  const expected = step(braking, .01);
  const observed = replay.at(2 + .01);
  assert.ok(Math.abs(observed.state.currentA - expected.state.currentA) < 1e-10);
  assert.ok(Math.abs(observed.angleRad - spun.interval.angleDeltaRad - expected.interval.angleDeltaRad) < 1e-10);
  assert.ok(observed.angleRad > Math.PI * 2);
  assert.deepEqual(replay.at(3).state, end.state);
  assert.equal(replay.at(-1).state.timeS, 0);
  assert.equal(replay.at(10), replay.head);
});

test('an imported project starts replay at its validated phase and long playback uses exact checkpoint states', () => {
  const imported = step(createExperiment({ voltageV: 12, resistanceOhm: 5 }), 10).state;
  const replay = new ExperimentReplay(imported);
  let state = imported;
  for (let interval = 0; interval < 4; interval++) {
    const result = step(state, 30);
    replay.record(result.state, result.interval.angleDeltaRad);
    state = result.state;
  }
  assert.equal(replay.at(0).state, imported);
  assert.equal(replay.start.angleRad, imported.angleRad);
  assert.deepEqual(replay.at(85).state, step(replay.at(70).state, 15).state);
  assert.equal(replay.head.state.timeS, 130);
  assert.throws(() => replay.at(Infinity), TypeError);
});
