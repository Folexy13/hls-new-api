require('ts-node/register/transpile-only');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { mediaExecutable } = require('../src/utilities/whatsapp-media-executable.utility');

test('media executables are production dependencies in both manifest and lockfile', () => {
  const pkg = require('../package.json'), lock = require('../package-lock.json');
  for (const tool of ['ffmpeg-static', 'ffprobe-static']) {
    assert.ok(pkg.dependencies[tool]); assert.equal(pkg.devDependencies[tool], undefined);
    assert.equal(lock.packages[''].dependencies[tool], pkg.dependencies[tool]);
    assert.notEqual(lock.packages[`node_modules/${tool}`].dev, true);
  }
});

test('defaults and legacy Render command values use bundled paths, not system PATH', async () => {
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const expected = tool === 'ffmpeg' ? require('ffmpeg-static') : require('ffprobe-static').path;
    for (const setting of [undefined, '', ' ', tool, `${tool}.exe`]) assert.equal(mediaExecutable(tool, setting), expected);
    assert.equal(path.isAbsolute(expected), true);
    const result = await exec(mediaExecutable(tool, tool), ['-version'], { env: { ...process.env, PATH: '', Path: '' }, timeout: 15000 });
    assert.ok(result.stdout.startsWith(`${tool} version`));
  }
});

test('explicit custom binary paths remain available for deployments that need them', () => {
  assert.equal(mediaExecutable('ffmpeg', ' /opt/media/ffmpeg '), '/opt/media/ffmpeg');
  assert.equal(mediaExecutable('ffprobe', 'C:\\media\\ffprobe.exe'), 'C:\\media\\ffprobe.exe');
});

test('missing bundled executable raises an actionable error instead of claiming media validation passed', () => {
  const original = fs.accessSync;
  fs.accessSync = () => { throw Object.assign(new Error('Missing executable'), { code: 'ENOENT' }); };
  try { assert.throws(() => mediaExecutable('ffmpeg'), error => error.statusCode === 503 && error.code === 'MEDIA_TOOL_UNAVAILABLE'); }
  finally { fs.accessSync = original; }
});
