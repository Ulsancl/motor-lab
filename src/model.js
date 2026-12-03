// SI, average permanent-magnet DC motor. This module has no rendering or I/O.
export const MODEL_VERSION = 'motor-dc-average-1';
const K = 0.04;
export const MOTOR_CONSTANTS_SI = Object.freeze({
  resistanceOhm: 2,
  inductanceH: 0.004,
  torqueConstantNmPerA: K,
  backEmfConstantVsPerRad: K,
  inertiaKgM2: 0.0004,
  frictionCoefficient: 0.00002,
});
const { resistanceOhm: R, inductanceH: L, inertiaKgM2: J, frictionCoefficient: B } = MOTOR_CONSTANTS_SI;
const TAU = 2 * Math.PI;
export const MAX_STEP_SECONDS = 3600;
export const MAX_SIMULATION_TIME_S = 1e6;
// Conservative default energy bound from E' <= 36 - 0.1 E.
export const MAX_STORED_ENERGY_J = 360;
export const DEFAULT_SETTINGS = Object.freeze({ voltageV: 6, loadCoefficient: 0 });
export const SETTINGS_LIMITS_SI = Object.freeze({
  voltageV: Object.freeze({ min: 0, max: 12 }),
  loadCoefficient: Object.freeze({ min: 0, max: 0.001 }),
  resistanceOhm: Object.freeze({ min: 1, max: 8 }),
  inertiaKgM2: Object.freeze({ min: 0.0001, max: 0.002 }),
});
const LIVE_SETTINGS_KEYS = ['voltageV', 'loadCoefficient'];
// Fixed for a run and optional in files saved with the nominal motor.
const MOTOR_SETTINGS_KEYS = ['resistanceOhm', 'inertiaKgM2'];
const ENERGY_KEYS = ['supply', 'copper', 'friction', 'load'];
const STATE_KEYS = ['modelVersion', 'settings', 'locked', 'timeS', 'currentA', 'omegaRadS', 'angleRad', 'energyJ'];
const zero = value => Object.is(value, -0) ? 0 : value;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const energyTolerance = scale => 1e-8 + 5e-11 * Math.max(1, scale);
const noOptionalKeys = [];

function motionLimits(energyLimitJ, inertiaKgM2) {
  const current = Math.sqrt(2 * energyLimitJ / L);
  const speed = Math.sqrt(2 * energyLimitJ / inertiaKgM2);
  return {
    currentA: Object.freeze({ min: -current, max: current }),
    omegaRadS: Object.freeze({ min: -speed, max: speed }),
  };
}

const DEFAULT_MOTION_LIMITS = Object.freeze(motionLimits(MAX_STORED_ENERGY_J, J));
export const STATE_LIMITS_SI = Object.freeze({
  ...DEFAULT_MOTION_LIMITS,
  angleRad: Object.freeze({ min: 0, max: TAU }), // max excluded
});

// E' <= Vmax²/(2R) - (R/L)E_magnetic - (2B/J)E_kinetic.
// R/L exceeds 2B/J throughout the supported range, including zero load.
function energyLimit(resistance, inertia) {
  return MAX_STORED_ENERGY_J * (R / resistance) * (inertia / J);
}

export function stateMotionLimits(settings) {
  const { resistanceOhm = R, inertiaKgM2 = J } = settings;
  if (resistanceOhm === R && inertiaKgM2 === J) return DEFAULT_MOTION_LIMITS;
  return motionLimits(energyLimit(resistanceOhm, inertiaKgM2), inertiaKgM2);
}

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError(`${label}: an object is required`);
}

function exactKeys(value, expected, label, optional = noOptionalKeys) {
  record(value, label);
  const keys = Object.keys(value);
  if (expected.some(key => !keys.includes(key)) || keys.some(key => !expected.includes(key) && !optional.includes(key))) throw new TypeError(`${label}: missing or unknown field`);
}

function numberIn(value, min, max, label, exclusiveMax = false) {
  if (!finite(value) || Object.is(value, -0)) throw new TypeError(`${label}: a finite canonical number is required`);
  if (value < min || (exclusiveMax ? value >= max : value > max)) throw new RangeError(`${label}: outside supported range`);
}

// A fixed shaft has no back EMF: from rest, every permitted voltage keeps
// RL current between zero and Vmax/R. Allow numerical integration roundoff.
export const validLockedCurrent = (current, resistanceOhm = R) => finite(current) && current >= 0
  && current <= SETTINGS_LIMITS_SI.voltageV.max / resistanceOhm + 5e-10;

function validSettings(value) {
  exactKeys(value, LIVE_SETTINGS_KEYS, 'settings', MOTOR_SETTINGS_KEYS);
  for (const key of Object.keys(value)) numberIn(value[key], SETTINGS_LIMITS_SI[key].min, SETTINGS_LIMITS_SI[key].max, `settings.${key}`);
}

function wrapPhase(value) {
  const remainder = value % TAU;
  const phase = remainder < 0 ? remainder + TAU : remainder;
  return phase >= TAU ? 0 : zero(phase);
}

function cloneState(state) {
  return { ...state, settings: { ...state.settings }, energyJ: { ...state.energyJ } };
}

function storedEnergy(state) {
  const magnetic = 0.5 * L * state.currentA ** 2;
  const kinetic = 0.5 * (state.settings.inertiaKgM2 ?? J) * state.omegaRadS ** 2;
  return { magnetic, kinetic, total: magnetic + kinetic };
}

/** Normalization is only for creating live experiments, never for saved input. */
export function normalizeSettings(value) {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const keys = [...LIVE_SETTINGS_KEYS, ...MOTOR_SETTINGS_KEYS.filter(key => Object.hasOwn(input, key))];
  return Object.fromEntries(keys.map(key => {
    const { min, max } = SETTINGS_LIMITS_SI[key];
    return [key, zero(finite(input[key]) ? Math.min(max, Math.max(min, input[key])) : DEFAULT_SETTINGS[key] ?? MOTOR_CONSTANTS_SI[key])];
  }));
}

export function createExperiment(settings = DEFAULT_SETTINGS, options = {}) {
  record(options, 'options');
  if (Object.keys(options).some(key => !['locked', 'angleRad'].includes(key))) throw new TypeError('options: unknown field');
  if (options.locked !== undefined && typeof options.locked !== 'boolean') throw new TypeError('options.locked: a boolean is required');
  if (options.angleRad !== undefined && !finite(options.angleRad)) throw new TypeError('options.angleRad: a finite number is required');
  return {
    modelVersion: MODEL_VERSION,
    settings: normalizeSettings(settings),
    locked: options.locked ?? false,
    timeS: 0,
    currentA: 0,
    omegaRadS: 0,
    angleRad: wrapPhase(options.angleRad ?? 0),
    energyJ: { supply: 0, copper: 0, friction: 0, load: 0 },
  };
}

/** Validate without changing values. This checks consistency, not input history. */
export function assertValidState(state) {
  exactKeys(state, STATE_KEYS, 'state');
  if (state.modelVersion !== MODEL_VERSION) throw new RangeError('state.modelVersion: unsupported model');
  validSettings(state.settings);
  if (typeof state.locked !== 'boolean') throw new TypeError('state.locked: a boolean is required');
  numberIn(state.timeS, 0, MAX_SIMULATION_TIME_S, 'state.timeS');
  const { resistanceOhm = R, inertiaKgM2 = J } = state.settings;
  const limits = stateMotionLimits(state.settings);
  for (const key of ['currentA', 'omegaRadS']) numberIn(state[key], limits[key].min, limits[key].max, `state.${key}`);
  numberIn(state.angleRad, 0, TAU, 'state.angleRad', true);
  exactKeys(state.energyJ, ENERGY_KEYS, 'state.energyJ');
  for (const key of ENERGY_KEYS) {
    if (!finite(state.energyJ[key]) || Object.is(state.energyJ[key], -0)) throw new TypeError(`energyJ.${key}: a finite canonical number is required`);
    if (key !== 'supply' && state.energyJ[key] < 0) throw new RangeError(`energyJ.${key}: losses cannot be negative`);
  }
  const stored = storedEnergy(state).total;
  const losses = state.energyJ.copper + state.energyJ.friction + state.energyJ.load;
  const storedBound = energyLimit(resistanceOhm, inertiaKgM2);
  const inputBound = SETTINGS_LIMITS_SI.voltageV.max * limits.currentA.max * state.timeS;
  const scale = Math.max(Math.abs(state.energyJ.supply), losses, stored);
  const tolerance = energyTolerance(scale);
  if (!Number.isFinite(losses) || stored > storedBound + energyTolerance(storedBound)) throw new RangeError('state: stored energy exceeds supported bound');
  if (Math.abs(state.energyJ.supply) > inputBound + tolerance || losses > inputBound + tolerance) throw new RangeError('state: accumulated energy exceeds time/input bound');
  if (Math.abs(state.energyJ.supply - losses - stored) > tolerance) throw new RangeError('state: cumulative energy does not balance stored energy and losses');
  if (state.timeS === 0 && (state.currentA !== 0 || state.omegaRadS !== 0 || ENERGY_KEYS.some(key => state.energyJ[key] !== 0))) throw new RangeError('state: an experiment starts from rest with zero energy');
  if (state.locked && (state.omegaRadS !== 0 || !validLockedCurrent(state.currentA, resistanceOhm) || state.energyJ.friction !== 0 || state.energyJ.load !== 0)) throw new RangeError('state: inconsistent locked shaft');
  return state;
}

/** Voltage/load edits retain the transient and every accumulated quantity. */
export function reconfigureExperiment(state, patch) {
  assertValidState(state);
  record(patch, 'patch');
  if (Object.keys(patch).some(key => !LIVE_SETTINGS_KEYS.includes(key))) throw new TypeError('patch: only voltageV and loadCoefficient may change');
  const settings = { ...state.settings, ...patch };
  validSettings(settings);
  return { ...cloneState(state), settings };
}

export function instantSnapshot(state) {
  assertValidState(state);
  const { currentA: i, omegaRadS: w, settings } = state;
  const { voltageV: voltage, loadCoefficient: load, resistanceOhm = R, inertiaKgM2 = J } = settings;
  const di = (voltage - resistanceOhm * i - K * w) / L;
  const dw = state.locked ? 0 : (K * i - (B + load) * w) / inertiaKgM2;
  return {
    timeS: state.timeS,
    angleRad: state.angleRad,
    omegaRadS: w,
    currentA: i,
    voltageV: voltage,
    resistanceOhm,
    inertiaKgM2,
    backEmfV: zero(K * w),
    torqueNm: zero(K * i),
    loadTorqueNm: zero(load * w),
    loadCoefficient: load,
    locked: state.locked,
    rpm: zero(w * 60 / TAU),
    constraintTorqueNm: state.locked ? zero(-K * i) : 0,
    powerW: {
      supply: zero(voltage * i),
      copper: resistanceOhm * i * i,
      friction: B * w * w,
      load: load * w * w,
      electromagnetic: zero(K * i * w),
      storageRate: zero(L * i * di + inertiaKgM2 * w * dw),
    },
    storedEnergyJ: storedEnergy(state),
    energyJ: { ...state.energyJ },
  };
}

// Exact constant-coefficient moment system:
// z = [1, i, w, i², iw, w², integral(i), integral(w), integral(i²), integral(w²)].
// Integrals are evaluated independently; no energy is a residual of another.
const N = 10;
// Dimensionless coordinates keep electrical and mechanical moment magnitudes
// comparable during repeated squaring (6 A / 300 rad/s nominal scales).
const CURRENT_SCALE = 6;
const SPEED_SCALE = 300;
const CACHE_LIMIT = 128;
const transitionCache = new Map();
const STEP_OUTPUT_ROWS = [1, 2, 6, 7, 8, 9];

function identity() {
  const result = new Float64Array(N * N);
  for (let i = 0; i < N; i++) result[i * N + i] = 1;
  return result;
}

// Each row depends on a prefix of [1, i, w, i², iw, w²].
// Integral rows can also retain their own integral through the diagonal.
const MOMENT_COLUMNS = [1, 3, 3, 6, 6, 6, 3, 3, 6, 6];
const FIRST_INTEGRAL_ROW = 6;

function multiplyInto(result, a, b) {
  result.fill(0);
  for (let row = 0; row < N; row++) {
    const offset = row * N;
    const columns = MOMENT_COLUMNS[row];
    for (let k = 0; k < columns; k++) {
      const v = a[offset + k];
      if (v === 0) continue;
      const otherOffset = k * N;
      for (let col = 0; col < MOMENT_COLUMNS[k]; col++) result[offset + col] += v * b[otherOffset + col];
    }
    if (row >= FIRST_INTEGRAL_ROW) {
      const v = a[offset + row];
      if (v === 0) continue;
      for (let col = 0; col < columns; col++) result[offset + col] += v * b[offset + col];
      result[offset + row] = v * b[offset + row];
    }
  }
}

function synchronizeMoments(matrix) {
  // These rows are exact products of the affine current/speed transition.
  // Keeping this algebraic relation prevents independent squared-state rows
  // from drifting under squaring; energy-integral rows remain independent.
  const a = [matrix[10], matrix[11], matrix[12]];
  const b = [matrix[20], matrix[21], matrix[22]];
  const product = (row, x, y) => {
    matrix[row * N] = x[0] * y[0];
    matrix[row * N + 1] = x[0] * y[1] + x[1] * y[0];
    matrix[row * N + 2] = x[0] * y[2] + x[2] * y[0];
    matrix[row * N + 3] = x[1] * y[1];
    matrix[row * N + 4] = x[1] * y[2] + x[2] * y[1];
    matrix[row * N + 5] = x[2] * y[2];
  };
  product(3, a, a);
  product(4, a, b);
  product(5, b, b);
}

function transition(settings, locked, dt) {
  const { resistanceOhm = R, inertiaKgM2 = J } = settings;
  const key = `${settings.voltageV}|${settings.loadCoefficient}|${resistanceOhm}|${inertiaKgM2}|${locked}|${dt}`;
  if (transitionCache.has(key)) {
    const hit = transitionCache.get(key);
    transitionCache.delete(key);
    transitionCache.set(key, hit);
    return hit;
  }
  const u = settings.voltageV / (L * CURRENT_SCALE);
  const a = resistanceOhm / L;
  const c = K * SPEED_SCALE / (L * CURRENT_SCALE);
  const d = locked ? 0 : K * CURRENT_SCALE / (inertiaKgM2 * SPEED_SCALE);
  const e = locked ? 0 : (B + settings.loadCoefficient) / inertiaKgM2;
  const m = new Float64Array(N * N);
  const set = (row, col, value) => { m[row * N + col] = value * dt; };
  set(1, 0, u); set(1, 1, -a); set(1, 2, -c);
  set(2, 1, d); set(2, 2, -e);
  set(3, 1, 2 * u); set(3, 3, -2 * a); set(3, 4, -2 * c);
  set(4, 2, u); set(4, 3, d); set(4, 4, -(a + e)); set(4, 5, -c);
  set(5, 4, 2 * d); set(5, 5, -2 * e);
  set(6, 1, 1); set(7, 2, 1); set(8, 3, 1); set(9, 5, 1);
  let norm = 0;
  for (let col = 0; col < N; col++) {
    let sum = 0;
    for (let row = 0; row < N; row++) sum += Math.abs(m[row * N + col]);
    norm = Math.max(norm, sum);
  }
  // ||scaled M dt||_1 <= 1/4. Eighteen Taylor terms put truncation
  // below double precision; squaring spans milliseconds through an hour.
  const squarings = Math.max(0, Math.ceil(Math.log2(norm / 0.25)));
  const divisor = 2 ** squarings;
  for (let i = 0; i < m.length; i++) m[i] /= divisor;
  let result = identity();
  let term = identity();
  let scratch = new Float64Array(N * N);
  for (let k = 1; k <= 18; k++) {
    multiplyInto(scratch, term, m);
    const previous = term;
    term = scratch;
    scratch = previous;
    for (let i = 0; i < term.length; i++) {
      term[i] /= k;
      result[i] += term[i];
    }
  }
  synchronizeMoments(result);
  for (let k = 0; k < squarings; k++) {
    multiplyInto(scratch, result, result);
    const previous = result;
    result = scratch;
    scratch = previous;
    synchronizeMoments(result);
  }
  transitionCache.set(key, result);
  if (transitionCache.size > CACHE_LIMIT) transitionCache.delete(transitionCache.keys().next().value);
  return result;
}

const stepInitial = new Float64Array(6);
const stepFinal = new Float64Array(N);

export function step(state, dt) {
  assertValidState(state);
  numberIn(dt, 0, MAX_STEP_SECONDS, 'dt');
  const timeS = state.timeS + dt;
  if (timeS > MAX_SIMULATION_TIME_S || (dt > 0 && timeS === state.timeS)) throw new RangeError('dt: simulation time limit or numeric resolution exceeded');
  if (dt === 0) return { state: cloneState(state), interval: { durationS: 0, angleDeltaRad: 0, deltaEnergyJ: { supply: 0, copper: 0, friction: 0, load: 0 } } };
  const matrix = transition(state.settings, state.locked, dt);
  const i = state.currentA / CURRENT_SCALE;
  const w = state.omegaRadS / SPEED_SCALE;
  stepInitial[0] = 1;
  stepInitial[1] = i;
  stepInitial[2] = w;
  stepInitial[3] = i ** 2;
  stepInitial[4] = i * w;
  stepInitial[5] = w ** 2;
  for (let index = 0; index < STEP_OUTPUT_ROWS.length; index++) {
    const row = STEP_OUTPUT_ROWS[index];
    const offset = row * N;
    let sum = 0;
    for (let col = 0; col < 6; col++) sum += matrix[offset + col] * stepInitial[col];
    stepFinal[row] = sum;
  }
  const deltaEnergyJ = {
    supply: zero(state.settings.voltageV * CURRENT_SCALE * stepFinal[6]),
    copper: zero((state.settings.resistanceOhm ?? R) * CURRENT_SCALE ** 2 * stepFinal[8]),
    friction: zero(B * SPEED_SCALE ** 2 * stepFinal[9]),
    load: zero(state.settings.loadCoefficient * SPEED_SCALE ** 2 * stepFinal[9]),
  };
  const next = {
    ...state,
    settings: { ...state.settings },
    timeS,
    currentA: zero(CURRENT_SCALE * stepFinal[1]),
    omegaRadS: zero(SPEED_SCALE * stepFinal[2]),
    angleRad: wrapPhase(state.angleRad + SPEED_SCALE * stepFinal[7]),
    energyJ: {
      supply: zero(state.energyJ.supply + deltaEnergyJ.supply),
      copper: zero(state.energyJ.copper + deltaEnergyJ.copper),
      friction: zero(state.energyJ.friction + deltaEnergyJ.friction),
      load: zero(state.energyJ.load + deltaEnergyJ.load),
    },
  };
  assertValidState(next);
  return { state: next, interval: { durationS: dt, angleDeltaRad: zero(SPEED_SCALE * stepFinal[7]), deltaEnergyJ } };
}
