import { artifactDirectory } from '../scripts/safe-files.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { flipFuses, getCurrentFuseWire, FuseV1Options, FuseVersion } from '@electron/fuses';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron as electron, chromium } from 'playwright';
import { createExperiment, reconfigureExperiment, step } from '../src/model.js';
import { createProject, snapshotTrace } from '../src/project.js';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const expectedVersion = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const packaged = !!process.env.MOTOR_DESKTOP_EXE;
const executablePath = packaged ? process.env.MOTOR_DESKTOP_EXE : require('electron');
assert.ok(path.isAbsolute(executablePath), 'The tested executable must be an absolute path');
const output = artifactDirectory(root, path.join(root, 'output', `${packaged ? 'desktop-packaged' : 'desktop'}-v${expectedVersion}`));
const testBundle = path.join(path.dirname(output), 'playwright-app');
const testExecutable = packaged ? path.join(testBundle, path.basename(executablePath)) : executablePath;
await fs.mkdir(output, { recursive: true });
const profile = await fs.mkdtemp(path.join(output, 'profile-'));
const evidence = path.join(profile, 'test-artifacts');
await fs.mkdir(evidence);
const env = { ...process.env, MOTOR_LAB_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;
const projectPath = path.join(evidence, '모터 관찰.motor.json');
const checks = [], errors = [], remoteRequests = [], processes = [];
let app, page, saved, windowRestoration, gpu, failure;
const state = () => page.evaluate(() => window.motorLab.getState());
const project = () => page.evaluate(() => window.motorLab.project());

async function waitFor(predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await delay(30); }
  throw new Error(`Timed out: ${label}`);
}
async function check(name, action) { await action(); checks.push(name); console.log(`PASS ${name}`); }
function sameProject(actual, expected) {
  assert.equal(actual.type, expected.type); assert.equal(actual.schemaVersion, expected.schemaVersion);
  assert.equal(actual.modelVersion, expected.modelVersion); assert.deepEqual(actual.state, expected.state);
  assert.deepEqual(actual.trace, expected.trace); assert.deepEqual(actual.comparison, expected.comparison);
  assert.deepEqual(actual.observation.view, expected.observation.view);
  assert.equal(actual.observation.playbackRate, expected.observation.playbackRate);
  const a = actual.observation.camera, b = expected.observation.camera;
  if (b === null) assert.equal(a, null);
  else {
    assert.ok(a);
    for (const key of ['position', 'target']) for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(a[key][i] - b[key][i]) < 1e-9, `Camera ${key}[${i}] changed`);
    }
    assert.equal(a.zoom ?? 1, b.zoom ?? 1);
  }
}
async function launch() {
  app = await electron.launch({ executablePath: testExecutable, args: packaged ? [] : [root], env, timeout: 45000 });
  const child = app.process(), processRecord = { pid: child.pid, exited: false };
  processes.push(processRecord);
  child.once('exit', (code, signal) => Object.assign(processRecord, { exited: true, code, signal }));
  page = await app.firstWindow(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => { if (/^https?:/.test(request.url())) remoteRequests.push(request.url()); });
  await page.waitForFunction(() => window.motorLab?.project && document.querySelector('#scene canvas'));
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setTitle('Motor Lab · 자동 검사'); window.focus(); });
}
async function closeNormally() {
  await app.close(); app = null; page = null;
  await waitFor(() => processes.at(-1).exited, 'normal native process exit');
  assert.equal(processes.at(-1).code, 0); assert.equal(processes.at(-1).signal, null);
}
async function menu(group, label) {
  await app.evaluate(({ Menu }, names) => {
    const item = Menu.getApplicationMenu().items.find(value => value.label === names[0])?.submenu?.items.find(value => value.label === names[1]);
    if (!item || typeof item.click !== 'function') throw new Error(`Missing native menu: ${names.join(' > ')}`);
    item.click();
  }, [group, label]);
}
async function saveDialog(filePath, canceled = false) {
  await app.evaluate(({ dialog }, payload) => {
    globalThis.motorSaveCalls = 0;
    dialog.showSaveDialog = async () => { globalThis.motorSaveCalls++; return { canceled: payload.canceled, filePath: payload.filePath }; };
  }, { filePath, canceled });
}
async function openDialog(filePath, canceled = false) {
  await app.evaluate(({ dialog }, payload) => {
    globalThis.motorOpenCalls = 0;
    dialog.showOpenDialog = async () => { globalThis.motorOpenCalls++; return { canceled: payload.canceled, filePaths: payload.canceled ? [] : [payload.filePath] }; };
  }, { filePath, canceled });
}
async function freshToast(action, pattern) {
  await page.evaluate(() => { document.querySelector('#toast').hidden = true; document.querySelector('#toast').textContent = ''; });
  await action();
  await page.waitForFunction(pattern => {
    const node = document.querySelector('#toast'); return !node.hidden && new RegExp(pattern).test(node.textContent);
  }, pattern);
}
async function stableBounds(label) {
  let actual, previous, stable = 0;
  await waitFor(async () => {
    actual = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds());
    stable = JSON.stringify(actual) === JSON.stringify(previous) ? stable + 1 : 0; previous = actual;
    return stable >= 2;
  }, label);
  return actual;
}

async function smokePackagedExecutable() {
  const profile = path.join(output, 'hardened-profile');
  const child = spawn(executablePath, ['--remote-debugging-port=0'], {
    env: { ...env, MOTOR_LAB_DATA_DIR: profile }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  let log = '', endpoint, browser;
  child.stderr.setEncoding('utf8').on('data', chunk => {
    log = (log + chunk).slice(-8192);
    endpoint ??= /^DevTools listening on (ws:\/\/127\.0\.0\.1:[^\r\n]+)$/m.exec(log)?.[1].trim();
  });
  try {
    await Promise.race([exited.then(() => { throw new Error('Packaged app exited: ' + log); }),
      waitFor(() => endpoint, 'hardened executable DevTools endpoint')]);
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 });
    const context = browser.contexts()[0];
    const window = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 15000 });
    await window.waitForFunction(() => window.motorLab?.sceneDebug()?.ready, undefined, { timeout: 15000 });
    assert.equal(window.url(), 'app://motor/');
    assert.equal(await window.evaluate(() => window.motorDesktop.isDesktop), true);
  } finally {
    await browser?.close().catch(() => {});
    child.kill();
    await exited;
  }
}

try {
  if (packaged) {
    await check('untouched packaged executable enforces five fuses and starts the app', async () => {
      const fuses = await getCurrentFuseWire(executablePath);
      assert.equal(fuses.version, FuseVersion.V1);
      for (const fuse of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments]) {
        assert.equal(fuses[fuse], '0'.charCodeAt(0), FuseV1Options[fuse]);
      }
      for (const fuse of [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseV1Options.OnlyLoadAppFromAsar]) {
        assert.equal(fuses[fuse], '1'.charCodeAt(0), FuseV1Options[fuse]);
      }
      await smokePackagedExecutable();
    });
    // Playwright uses the main-process inspector to mock native dialogs.
    // Enable it on an isolated copy while keeping the other package fuses.
    await fs.cp(path.dirname(executablePath), testBundle, { recursive: true });
    await flipFuses(testExecutable, { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true });
  }
  await launch();
  await check('isolated Motor Lab identity, offline bundle, sandbox and native bridge', async () => {
    assert.equal(page.url(), 'app://motor/');
    await page.waitForFunction(() => window.motorLab?.sceneDebug()?.ready);
    const asset = await page.evaluate(async () => {
      const response = await fetch(new URL('models/motor-bench.glb', document.baseURI));
      return { ...window.motorLab.sceneDebug(), mime: response.headers.get('content-type'), ok: response.ok };
    });
    assert.equal(asset.assetStatus, 'loaded', asset.assetError);
    assert.equal(asset.mime, 'model/gltf-binary');
    assert.equal(asset.ok, true);
    const identity = await app.evaluate(({ app, BrowserWindow }) => {
      const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return { name: app.name, version: app.getVersion(), userData: app.getPath('userData'), sandbox: p.sandbox,
        contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration };
    });
    assert.deepEqual(identity, { name: 'Motor Lab', version: expectedVersion, userData: profile,
      sandbox: true, contextIsolation: true, nodeIntegration: false });
    const bridge = await page.evaluate(() => ({ keys: Object.keys(window.motorDesktop).sort(), native: window.motorDesktop.isDesktop,
      node: typeof window.require, process: typeof window.process, others: [typeof window.hydraulicDesktop, typeof window.engineDesktop, typeof window.brakeDesktop] }));
    assert.deepEqual(bridge, { keys: ['exportOriginal', 'isDesktop', 'onCommand', 'openProject', 'saveProject', 'setBusy'],
      native: true, node: 'undefined', process: 'undefined', others: ['undefined', 'undefined', 'undefined'] });
    assert.deepEqual(errors, []); assert.deepEqual(remoteRequests, []);
    const access = await page.evaluate(async () => ({
      local: await fetch('app://motor/index.html').then(response => response.ok),
      remote: await fetch('https://example.com/').then(() => true).catch(() => false),
      popup: window.open('https://example.com/') === null,
    }));
    assert.equal(access.local, true); assert.equal(access.remote, false);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    // Ignore the intentionally denied fetch's CSP message, not application errors.
    assert.ok(errors.every(message => /Content Security Policy|Refused to connect|fetch/i.test(message)), errors.join('\n'));
    errors.length = 0; remoteRequests.length = 0;
    gpu = await app.evaluate(async ({ app }) => ({ info: await app.getGPUInfo('basic'), features: app.getGPUFeatureStatus() }));
    gpu.sceneContext = await page.evaluate(() => {
      const gl = document.querySelector('#scene canvas').getContext('webgl2');
      if (!gl) return { webgl2: false, unmaskedRenderer: null };
      const extension = gl.getExtension('WEBGL_debug_renderer_info');
      return { webgl2: true, renderer: gl.getParameter(gl.RENDERER), version: gl.getParameter(gl.VERSION),
        unmaskedRenderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null,
        unmaskedVendor: extension ? gl.getParameter(extension.UNMASKED_VENDOR_WEBGL) : null };
    });
  });
  await check('native import restores a nondefault SI experiment, layers and manual camera', async () => {
    const initial = createExperiment({ voltageV: 9, loadCoefficient: .0004 }, { angleRad: .3 });
    const experiment = step(initial, .73).state;
    const compared = step(createExperiment({ voltageV: 6, loadCoefficient: 0 }), .25).state;
    saved = createProject({ state: experiment, trace: [snapshotTrace(initial), snapshotTrace(experiment)],
      comparison: { label: '6 V 기준', state: compared, trace: [snapshotTrace(compared)] }, playbackRate: .25,
      view: { mode: 'exploded', explode: .42, labels: false, selectedPart: 'brush-positive',
        layers: { housing: false, magnets: true, windings: true, contacts: true, field: true }, currentArrows: false },
      camera: { position: [1, .8, 1.3], target: [.1, .1, -.2], zoom: 1.4 } });
    await fs.writeFile(projectPath, JSON.stringify(saved));
    await openDialog(projectPath); await page.locator('#open-project').click();
    await waitFor(async () => (await state()).state.timeS === .73, 'native observation import');
    sameProject(await project(), saved);
    assert.equal((await state()).running, false);
  });
  await check('native play menu advances the motor state and a paused single step remains deterministic', async () => {
    const before = (await state()).state;
    await page.locator('#step-duration').selectOption('0.01');
    await page.locator('#step').click();
    const after = (await state()).state;
    assert.ok(after.timeS > before.timeS);
    assert.ok(Math.abs(after.timeS - before.timeS - .01) < 1e-12);
    assert.deepEqual(after, step(before, .01).state);
    await menu('실험', '운동 시작 / 일시정지');
    await waitFor(async () => { const current = await state(); return current.running && current.state.timeS > after.timeS; }, 'live motor motion');
    await menu('실험', '운동 시작 / 일시정지');
    await waitFor(async () => !(await state()).running, 'native pause');
    const paused = (await state()).state; await delay(100);
    assert.deepEqual((await state()).state, paused);
    saved = await project();
  });
  await check('native signed voltage and torque details retain regeneration and zero-voltage braking', async () => {
    const original = await project();
    const fast = step(createExperiment({ voltageV: 12, loadCoefficient: 0 }), 3).state;
    const regenerated = step(reconfigureExperiment(fast, { voltageV: 3 }), .004).state;
    await page.evaluate(value => window.motorLab.loadProject(JSON.stringify(value)), createProject({ state: regenerated }));
    const observed = await state();
    assert.ok(observed.state.currentA < 0 && observed.detail.power.supplyW < 0);
    assert.ok(Number(await page.locator('#voltage-value-resistance').getAttribute('data-value')) < 0);
    assert.ok(Number(await page.locator('#torque-value-electromagnetic').getAttribute('data-value')) < 0);
    assert.ok(Math.abs(observed.detail.electrical.residualV) < 1e-9);
    await page.locator('#zero-voltage').click();
    const zero = await state(); assert.equal(zero.detail.power.supplyW, 0);
    assert.equal(zero.state.currentA, observed.state.currentA); assert.equal(zero.state.omegaRadS, observed.state.omegaRadS);
    await page.evaluate(value => window.motorLab.loadProject(JSON.stringify(value)), original);
    sameProject(await project(), original);
  });
  await check('focused native facts retain an explicit close camera and full observation records', async () => {
    const original = await project();
    await page.locator('#focus').click();
    await page.locator('#focus-part-select').selectOption('brush-negative');
    await page.locator('.focus-detail-panel summary').click();
    assert.ok(await page.locator('#focus-detail-facts .detail-fact').count() > 0);
    const selected = await state(); assert.deepEqual(selected.state, original.state); assert.deepEqual(selected.trace, original.trace); assert.deepEqual(selected.comparison, original.comparison);
    await page.locator('#focus-part-inline').click();
    const inspected = await project(); assert.notDeepEqual(inspected.observation.camera, original.observation.camera);
    await page.locator('#focus').click();
    await page.evaluate(value => window.motorLab.loadProject(JSON.stringify(value)), inspected); sameProject(await project(), inspected);
    await page.evaluate(value => window.motorLab.loadProject(JSON.stringify(value)), original); sameProject(await project(), original);
    saved = await project();
  });
  await check('saving during isolated bearing inspection preserves the original full-structure camera', async () => {
    const original = await project();
    await page.locator('[data-layer="housing"]').check(); await page.locator('#part-select').selectOption('bearing-front');
    const before = await project();
    await page.locator('#inspect-part').click(); assert.equal((await state()).inspection.id, 'bearing-front');
    assert.notDeepEqual((await page.evaluate(() => window.motorLab.sceneDebug())).camera, before.observation.camera);
    sameProject(await project(), before);
    const target = path.join(evidence, 'isolated-bearing.motor.json');
    await saveDialog(target); await page.locator('#save-project').click();
    await waitFor(async () => !await page.locator('#save-project').isDisabled() && await fs.stat(target).then(() => true).catch(() => false), 'inspection project saved');
    sameProject(JSON.parse(await fs.readFile(target, 'utf8')), before);
    await page.locator('#end-inspection').click(); assert.equal((await state()).inspection, null);
    sameProject(await project(), before);
    await page.evaluate(value => window.motorLab.loadProject(JSON.stringify(value)), original); saved = await project();
  });
  await check('native save replaces only a complete file; BOM import retains every state field and original bytes', async () => {
    await fs.writeFile(projectPath, 'previous destination remains until complete replacement');
    await page.evaluate(() => { document.querySelector('#toast').hidden = true; document.querySelector('#toast').textContent = ''; });
    await saveDialog(projectPath); await page.locator('#save-project').click();
    // Wait for the resolved native IPC result before opening its destination.
    // Repeated reads while Windows replaces that file can disturb the operation
    // being tested, and would hide a rejected save behind a generic timeout.
    await waitFor(async () => {
      const completion = await page.evaluate(() => ({ toast: document.querySelector('#toast').textContent,
        busy: document.querySelector('#save-project').disabled }));
      if (/저장하지 못했습니다|저장을 취소했습니다/.test(completion.toast)) throw new Error(completion.toast);
      return !completion.busy && /저장했습니다/.test(completion.toast);
    }, 'native atomic file save completion');
    assert.equal(await app.evaluate(() => globalThis.motorSaveCalls), 1);
    const raw = await fs.readFile(projectPath, 'utf8'); sameProject(JSON.parse(raw), saved);
    assert.equal((await fs.readdir(evidence)).some(name => name.endsWith('.tmp')), false);
    await menu('파일', '새 실험'); await waitFor(async () => (await state()).state.timeS === 0, 'new experiment');
    await openDialog(projectPath); await page.locator('#open-project').click();
    await waitFor(async () => (await state()).state.timeS === saved.state.timeS, 'native saved experiment restore');
    sameProject(await project(), saved); assert.equal(await fs.readFile(projectPath, 'utf8'), raw);
    const bomPath = path.join(evidence, 'Windows-UTF8.motor.json'), bomRaw = '\ufeff' + raw;
    await fs.writeFile(bomPath, bomRaw);
    await menu('파일', '새 실험'); await waitFor(async () => (await state()).state.timeS === 0, 'new before BOM import');
    await openDialog(bomPath); await page.locator('#open-project').click();
    await waitFor(async () => (await state()).state.timeS === saved.state.timeS, 'native BOM restore');
    sameProject(await project(), saved); assert.equal(await fs.readFile(bomPath, 'utf8'), bomRaw);
  });
  await check('cancel, malformed/future/oversized files and directory/link targets preserve current and original records', async () => {
    const before = await project(), original = await fs.readFile(projectPath, 'utf8');
    await saveDialog(projectPath, true); await page.locator('#save-project').click();
    await waitFor(() => app.evaluate(() => globalThis.motorSaveCalls === 1), 'save cancellation'); await delay(60);
    await openDialog(projectPath, true); await page.locator('#open-project').click();
    await waitFor(() => app.evaluate(() => globalThis.motorOpenCalls === 1), 'open cancellation'); await delay(60);
    sameProject(await project(), before); assert.equal(await fs.readFile(projectPath, 'utf8'), original);
    for (const [name, raw] of [
      ['broken.json', '{synthetic invalid JSON\r\n원문'],
      ['future.json', JSON.stringify({ ...saved, schemaVersion: 2 })],
      ['future-model.json', JSON.stringify({ ...saved, modelVersion: 'motor-dc-average-2' })],
      ['too-large.json', ' '.repeat(10 * 1024 * 1024 + 1)],
    ]) {
      const file = path.join(evidence, name); await fs.writeFile(file, raw);
      await openDialog(file); await freshToast(() => page.locator('#open-project').click(), '못|실패|지원|파일');
      sameProject(await project(), before); assert.equal(await fs.readFile(file, 'utf8'), raw);
    }
    const linked = path.join(evidence, 'linked-directory'), originalDirectory = path.join(evidence, 'real-directory');
    await fs.mkdir(originalDirectory); await fs.writeFile(path.join(originalDirectory, 'observation.json'), original);
    await fs.symlink(originalDirectory, linked, process.platform === 'win32' ? 'junction' : 'dir');
    for (const file of [originalDirectory, path.join(linked, 'observation.json')]) {
      await openDialog(file); await freshToast(() => page.locator('#open-project').click(), '못|실패|지원|파일');
      sameProject(await project(), before);
      await saveDialog(file); await freshToast(() => page.locator('#save-project').click(), '못|실패|지원|파일');
      sameProject(await project(), before);
    }
    assert.equal(await fs.readFile(path.join(originalDirectory, 'observation.json'), 'utf8'), original);
    assert.equal(await fs.readFile(projectPath, 'utf8'), original);
  });
  await check('About version and model scope are accurate and help/view menus are reversible', async () => {
    await app.evaluate(({ dialog }) => {
      globalThis.motorAbout = null;
      dialog.showMessageBox = async (_window, options) => { globalThis.motorAbout = options; return { response: 0 }; };
    });
    await menu('도움말', '프로그램 정보');
    const about = await app.evaluate(() => globalThis.motorAbout);
    assert.equal(about.message, 'Motor Lab ' + expectedVersion);
    assert.match(about.detail, /브러시 DC 모터/); assert.match(about.detail, /평균 전기·회전 모형/); assert.match(about.detail, /안전성을 계산하지 않습니다/);
    await menu('도움말', '사용 안내'); await waitFor(() => page.locator('#help-dialog').evaluate(node => node.open), 'help dialog');
    assert.match(await page.locator('#help-dialog').textContent(), /모터|전류/); await page.locator('#close-help').click();
    await menu('보기', '3D 크게 보기'); await waitFor(() => page.locator('body').evaluate(node => node.classList.contains('focus-mode')), 'large view');
    await menu('보기', '3D 크게 보기'); await waitFor(() => page.locator('body').evaluate(node => !node.classList.contains('focus-mode')), 'normal view');
    sameProject(await project(), saved);
  });
  await check('an outstanding native file dialog prevents close and cancel leaves the original file intact', async () => {
    const before = await project(), original = await fs.readFile(projectPath, 'utf8');
    await app.evaluate(({ dialog }) => {
      globalThis.motorPendingSave = false; globalThis.motorClosePrompts = 0;
      dialog.showSaveDialog = () => new Promise(resolve => { globalThis.motorResolveSave = resolve; globalThis.motorPendingSave = true; });
      dialog.showMessageBox = async () => { globalThis.motorClosePrompts++; return { response: 0 }; };
    });
    await page.locator('#save-project').click();
    await waitFor(() => app.evaluate(() => globalThis.motorPendingSave), 'pending native save dialog');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await waitFor(() => app.evaluate(() => globalThis.motorClosePrompts === 1), 'busy close prompt');
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    sameProject(await project(), before);
    await app.evaluate(() => { globalThis.motorResolveSave({ canceled: true }); globalThis.motorPendingSave = false; });
    await delay(60);
    assert.equal(await fs.readFile(projectPath, 'utf8'), original); sameProject(await project(), before);
  });
  await check('reload and repeated full relaunch preserve observations and arbitrary-position window dimensions', async () => {
    saved = await project();
    const display = await app.evaluate(({ screen, BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]; if (window.isMaximized()) window.unmaximize();
      const current = window.getNormalBounds(), display = screen.getDisplayMatching(current);
      return { bounds: display.bounds, workArea: display.workArea, scaleFactor: display.scaleFactor, minimumSize: window.getMinimumSize() };
    });
    const area = display.workArea, [minWidth, minHeight] = display.minimumSize;
    const gridStep = Array.from({ length: 100 }, (_, index) => index + 1)
      .find(step => Math.abs(step * display.scaleFactor - Math.round(step * display.scaleFactor)) < 1e-7);
    assert.ok(gridStep);
    const sizeOnGrid = (desired, minimum, available) => Math.max(Math.ceil(minimum / gridStep), Math.floor(Math.min(desired, available - 32) / gridStep)) * gridStep;
    const requested = { width: sizeOnGrid(1050, minWidth, area.width), height: sizeOnGrid(780, minHeight, area.height) };
    const centered = (origin, start, available, size) => origin + Math.floor((start + (available - size) / 2 - origin) / gridStep) * gridStep;
    requested.x = centered(display.bounds.x, area.x, area.width, requested.width);
    requested.y = centered(display.bounds.y, area.y, area.height, requested.height);
    windowRestoration = { display, gridStep, requested };
    await app.evaluate(({ BrowserWindow }, target) => BrowserWindow.getAllWindows()[0].setBounds(target), requested);
    const aligned = await stableBounds('aligned native rectangle'); windowRestoration.aligned = aligned;
    // Windows can round even a grid-aligned requested rectangle to physical
    // pixels. Persistence below must reproduce the actual rectangle exactly.
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(aligned[key] - requested[key]) <= 1, `Window alignment changed ${key}`);
    }
    await page.reload(); await page.waitForFunction(() => window.motorLab?.project && document.querySelector('#scene canvas'));
    sameProject(await project(), saved); assert.deepEqual(await stableBounds('reloaded native rectangle'), aligned);
    await closeNormally();
    const savedWindow = JSON.parse(await fs.readFile(path.join(profile, 'window.json'), 'utf8'));
    assert.deepEqual(savedWindow, { ...aligned, maximized: false });
    await launch(); sameProject(await project(), saved);
    assert.deepEqual(await stableBounds('restarted aligned rectangle'), aligned);
    const offset = (coordinate, start, available, size) => coordinate + size + 2 <= start + available ? coordinate + 1 : coordinate - 1 >= start ? coordinate - 1 : coordinate;
    const arbitrary = { ...requested, x: offset(requested.x, area.x, area.width, requested.width), y: offset(requested.y, area.y, area.height, requested.height) };
    await app.evaluate(({ BrowserWindow }, target) => BrowserWindow.getAllWindows()[0].setBounds(target), arbitrary);
    const initialActual = await stableBounds('arbitrary native rectangle');
    assert.ok(Math.abs(initialActual.width - arbitrary.width) <= 1 && Math.abs(initialActual.height - arbitrary.height) <= 1);
    windowRestoration.arbitraryPosition = { requested: arbitrary, initialActual, cycles: [] };
    for (let restart = 1; restart <= 2; restart++) {
      await closeNormally();
      const recorded = JSON.parse(await fs.readFile(path.join(profile, 'window.json'), 'utf8'));
      assert.deepEqual(recorded, { ...initialActual, maximized: false });
      await launch(); sameProject(await project(), saved);
      const restored = await stableBounds(`arbitrary rectangle after restart ${restart}`);
      assert.deepEqual(restored, initialActual);
      windowRestoration.arbitraryPosition.cycles.push({ restart, saved: recorded, restored });
    }
    await page.screenshot({ path: path.join(evidence, 'native-app-restarted.png') });
  });
  await check('corrupt automatic-save original can be exported verbatim from its native recovery control', async () => {
    const raw = '{synthetic Motor Lab original\r\n원문 보존';
    // Seed the synthetic original before the new renderer reads storage. The
    // existing renderer legitimately saves its current observation on unload.
    await page.addInitScript(value => {
      if (location.protocol === 'app:' && location.hostname === 'motor') localStorage.setItem('motor-lab-project-v1', value);
    }, raw);
    await page.reload();
    await page.waitForFunction(() => window.motorLab?.project && !document.querySelector('#storage-recovery').hidden);
    const target = path.join(evidence, 'recovered-original.txt');
    await saveDialog(target, true);
    await page.locator('#recover-original').click();
    await waitFor(() => app.evaluate(() => globalThis.motorSaveCalls === 1), 'native original export cancellation');
    await waitFor(async () => !await page.locator('#save-project').isDisabled(), 'recovery dialog closes');
    await assert.rejects(fs.access(target), { code: 'ENOENT' });
    const otherExtension = path.join(evidence, 'recovered-original.dat');
    await saveDialog(otherExtension);
    await freshToast(() => page.locator('#recover-original').click(), 'txt');
    await assert.rejects(fs.access(otherExtension), { code: 'ENOENT' });
    await saveDialog(target);
    await freshToast(() => page.locator('#recover-original').click(), '텍스트 파일로 저장');
    assert.equal(await fs.readFile(target, 'utf8'), raw);
    assert.ok(await page.evaluate(value => Object.keys(localStorage).some(key => key.startsWith('motor-lab-project-v1-original-') && localStorage.getItem(key) === value), raw));
  });
  assert.deepEqual(errors, []); assert.deepEqual(remoteRequests, []);
} catch (error) {
  failure = error; process.exitCode = 1;
  const diagnostic = page ? await page.evaluate(() => ({ toast: document.querySelector('#toast')?.textContent, state: window.motorLab?.getState() })).catch(() => null) : null;
  if (page) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  await fs.writeFile(path.join(output, 'failure.json'), JSON.stringify({ message: error.message, stack: error.stack, checks, errors, remoteRequests, windowRestoration, diagnostic }, null, 2));
  console.error(error.stack);
} finally {
  if (app) {
    await app.evaluate(() => { globalThis.motorResolveSave?.({ canceled: true }); }).catch(() => {});
    await page?.evaluate(() => window.motorDesktop?.setBusy(false)).catch(() => {});
    await closeNormally().catch(error => { failure ??= error; process.exitCode = 1; });
  }
  // Windows can briefly retain a DLL handle after the Electron process exits.
  if (packaged) await fs.rm(testBundle, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ status: failure ? 'FAILED' : 'PASSED', version: expectedVersion,
    packaged, executablePath, profile, evidence, checks, errors, remoteRequests, processes, windowRestoration, gpu,
    ...(failure ? { failure: failure.message } : {}) }, null, 2));
  console.log(`Desktop validation: ${checks.length} checks ${failure ? 'completed before failure' : 'passed'}.`);
}
