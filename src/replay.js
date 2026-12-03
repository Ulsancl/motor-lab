import { MAX_STEP_SECONDS, step } from './model.js';

const CHECKPOINT_INTERVAL_S = 30;
const CHECKPOINT_LIMIT = 4096;

/** A session-local history of exact solver states and continuous rotor phase. */
export class ExperimentReplay {
  constructor(state) {
    this.head = { state, angleRad: state.angleRad, conditionTimeS: state.timeS };
    this.checkpoints = [this.head];
  }

  get start() { return this.checkpoints[0]; }

  record(state, angleDeltaRad) {
    this.head = { state, angleRad: this.head.angleRad + angleDeltaRad, conditionTimeS: this.head.conditionTimeS };
    if (state.timeS - this.checkpoints.at(-1).state.timeS >= CHECKPOINT_INTERVAL_S) this.checkpoint(this.head);
  }

  changeCondition(state) {
    this.head = { state, angleRad: this.head.angleRad, conditionTimeS: state.timeS, conditionChange: true };
    this.checkpoint(this.head);
  }

  checkpoint(point) {
    if (this.checkpoints.at(-1).state.timeS === point.state.timeS) this.checkpoints[this.checkpoints.length - 1] = point;
    else this.checkpoints.push(point);
    if (this.checkpoints.length > CHECKPOINT_LIMIT) this.checkpoints.shift();
  }

  at(seconds) {
    if (!Number.isFinite(seconds)) throw new TypeError('Replay time must be finite');
    if (seconds >= this.head.state.timeS) return this.head;
    if (seconds <= this.start.state.timeS) return this.start;
    let low = 0, high = this.checkpoints.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.checkpoints[middle].state.timeS <= seconds) low = middle;
      else high = middle;
    }
    let { state, angleRad, conditionTimeS } = this.checkpoints[low];
    while (state.timeS < seconds) {
      const result = step(state, Math.min(seconds - state.timeS, MAX_STEP_SECONDS));
      state = result.state;
      angleRad += result.interval.angleDeltaRad;
    }
    return { state, angleRad, conditionTimeS };
  }
}

const RPM_PER_RAD_S = 60 / (2 * Math.PI);

export function isNearEquilibrium(point, steady) {
  return Math.abs(point.currentA - steady.currentA) <= Math.max(.001, Math.abs(steady.currentA) * .02)
    && Math.abs(point.omegaRadS - steady.omegaRadS) <= Math.max(1 / RPM_PER_RAD_S, Math.abs(steady.omegaRadS) * .02);
}
