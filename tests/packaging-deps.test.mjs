import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import test from 'node:test';

test('packaging archives can be extracted from disk and the node-gyp download stream', async t => {
  const require = createRequire(import.meta.url);
  const builder = createRequire(require.resolve('app-builder-lib'));
  const rebuild = createRequire(builder.resolve('@electron/rebuild'));
  const gyp = createRequire(rebuild.resolve('node-gyp'));
  const root = await mkdtemp(path.join(tmpdir(), 'motor-packaging-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const archive = path.join(root, 'headers.tgz');
  await mkdir(path.join(root, 'include'));
  await writeFile(path.join(root, 'include/version.h'), '/* header */\n');
  // Exercise backpressure across multiple chunks, as in a real header download.
  await writeFile(path.join(root, 'include/skip.txt'), randomBytes(256 * 1024));
  await builder('tar').create({ cwd: root, file: archive, gzip: true }, ['include']);
  for (const mode of ['file', 'stream']) {
    const cwd = path.join(root, mode);
    await mkdir(cwd);
    const options = { cwd, strip: 1, filter: name => name.endsWith('.h') };
    if (mode === 'file') await gyp('tar').extract({ ...options, file: archive });
    else await pipeline(createReadStream(archive, { highWaterMark: 4096 }), gyp('tar').extract(options));
    assert.equal(await readFile(path.join(cwd, 'version.h'), 'utf8'), '/* header */\n');
    await assert.rejects(readFile(path.join(cwd, 'skip.txt')), { code: 'ENOENT' });
  }
});
