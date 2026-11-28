'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { SettingsDocument } = require('../settings-document.cjs');

const installer = path.resolve(__dirname, '..', 'install.cjs');

function fixture(t, settings) {
  const directory = fs.mkdtempSync(path.join(__dirname, '.tmp-qwen quota test '));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settingsFile = path.join(directory, 'settings.json');
  if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
  return {
    directory,
    settingsFile,
    install(...options) {
      return spawnSync(process.execPath, [installer, '--config-dir', directory, ...options], { encoding: 'utf8' });
    },
    settings() { return JSON.parse(fs.readFileSync(settingsFile, 'utf8')); },
  };
}

function succeeds(result) {
  assert.equal(result.status, 0, result.stderr);
}

function runFooter(directory, command, expected) {
  const quotaDirectory = path.join(directory, 'quota');
  fs.mkdirSync(path.join(quotaDirectory, 'browser'));
  const now = Date.now();
  fs.writeFileSync(path.join(quotaDirectory, 'weekly.json'), JSON.stringify({
    usedPercent: 25, checkedAt: now, attemptedAt: now,
  }));
  const options = { shell: true, cwd: os.tmpdir(), input: '{"session_id":"test"}', encoding: 'utf8' };
  const footer = spawnSync(command, options);
  succeeds(footer);
  assert.equal(footer.stdout.trim(), expected);
  const hook = spawnSync(command + ' hook', options);
  succeeds(hook);
  assert.equal(hook.stdout.trim(), '{}');
}

test('installs and removes the 1.x footer and hooks', t => {
  const config = fixture(t);
  succeeds(config.install('--qwen-major', '1'));
  const settings = config.settings();
  assert.deepEqual(Object.keys(settings.hooks), ['SessionStart', 'QueryEnd']);
  runFooter(config.directory, settings.statusLine.command, 'Qwen weekly 25% used');
  succeeds(config.install('--uninstall'));
  assert.deepEqual(config.settings(), {});
  assert.ok(fs.existsSync(path.join(config.directory, 'quota', 'weekly.json')));
});

test('preserves existing 0.x settings, hooks and command footer across reinstall', t => {
  const previous = {
    ui: { theme: 'Fixture', statusLine: { type: 'command', command: 'echo Previous footer' } },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo Existing Stop hook' }] }] },
  };
  const config = fixture(t, previous);
  succeeds(config.install('--qwen-major', '0'));
  const settings = config.settings();
  assert.equal(settings.ui.statusLine.refreshInterval, 5);
  assert.equal(settings.hooks.Stop.length, 2);
  runFooter(config.directory, settings.ui.statusLine.command, 'Previous footer | Qwen weekly 25% used');
  succeeds(config.install('--qwen-major', '0'));
  assert.equal(config.settings().hooks.Stop.length, 2);
  succeeds(config.install('--uninstall'));
  assert.deepEqual(config.settings(), previous);
});

test('requires opt-in before replacing a preset and restores it on uninstall', t => {
  const previous = { ui: { statusLine: { type: 'preset', items: ['model', 'git-branch'] } } };
  const config = fixture(t, previous);
  const rejected = config.install('--qwen-major', '0');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /--replace-preset/);
  assert.deepEqual(config.settings(), previous);
  succeeds(config.install('--qwen-major', '0', '--replace-preset'));
  succeeds(config.install('--qwen-major', '0'));
  succeeds(config.install('--uninstall'));
  assert.deepEqual(config.settings(), previous);
});

test('keeps JSONC comments and unrelated bytes, and restores the old footer', t => {
  const config = fixture(t);
  const original = [
    '\uFEFF{',
    '  // Existing model settings',
    '  "model": {"baseUrl": "https://example.test/", "large": 9007199254740993},',
    '  "ui": {"statusLine": { /* Keep this footer note */ "command": "echo Previous" }},',
    '  "hooks": {',
    '    "Stop": [ /* Keep this empty list */ ],',
    '  },',
    '  /* Ending comment',
    '     spans multiple lines. */',
    '}',
    '',
  ].join('\r\n');
  fs.writeFileSync(config.settingsFile, original);
  succeeds(config.install('--qwen-major', '0', '--dry-run'));
  assert.equal(fs.readFileSync(config.settingsFile, 'utf8'), original);
  assert.equal(fs.existsSync(path.join(config.directory, 'quota')), false);
  succeeds(config.install('--qwen-major', '0'));
  const changed = fs.readFileSync(config.settingsFile, 'utf8');
  assert.ok(changed.startsWith('\uFEFF{\r\n'));
  for (const text of ['// Existing model settings', '9007199254740993', '/* Keep this footer note */',
    '/* Keep this empty list */', '/* Ending comment\r\n     spans multiple lines. */']) assert.ok(changed.includes(text));
  assert.equal(new SettingsDocument(changed).value.hooks.Stop.length, 1);
  assert.equal(fs.readFileSync(path.join(config.directory, 'quota', 'settings.before-quota.jsonc'), 'utf8'), original);
  succeeds(config.install('--uninstall'));
  const restored = fs.readFileSync(config.settingsFile, 'utf8');
  assert.equal(new SettingsDocument(restored).raw(['ui', 'statusLine']), new SettingsDocument(original).raw(['ui', 'statusLine']));
  assert.deepEqual(new SettingsDocument(restored).value, new SettingsDocument(original).value);
});

test('uninstall keeps footer edits and hooks added after installation', t => {
  const original = { statusLine: { type: 'command', command: 'echo Earlier', padding: 1 }, hooks: { QueryEnd: [] } };
  const config = fixture(t, original);
  succeeds(config.install('--qwen-major', '1'));
  const edited = config.settings();
  edited.statusLine.padding = 4;
  edited.hooks.QueryEnd[0].hooks.push({ type: 'command', command: 'echo Another hook' });
  fs.writeFileSync(config.settingsFile, JSON.stringify(edited));
  succeeds(config.install('--uninstall'));
  assert.deepEqual(config.settings(), {
    statusLine: { ...original.statusLine, padding: 4 },
    hooks: { QueryEnd: [{ hooks: [{ type: 'command', command: 'echo Another hook' }] }] },
  });
  succeeds(config.install('--qwen-major', '1'));
  const replaced = config.settings();
  replaced.statusLine = { type: 'command', command: 'echo User replaced footer' };
  fs.writeFileSync(config.settingsFile, JSON.stringify(replaced));
  succeeds(config.install('--uninstall'));
  assert.deepEqual(config.settings().statusLine, replaced.statusLine);
});

test('rejects malformed, ambiguous, disabled, and unmanaged configurations without overwriting them', t => {
  const config = fixture(t);
  for (const source of ['{"apiKey": "fixture-secret" malformed}', '{"model":{},"model":{}}',
    '{"hooks":{"SessionStart":{"not":"an array"}}}', '{"disableAllHooks":true}', '{"statusLine":{"type":"custom"}}']) {
    fs.writeFileSync(config.settingsFile, source);
    const result = config.install('--qwen-major', '1');
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /fixture-secret/);
    assert.equal(fs.readFileSync(config.settingsFile, 'utf8'), source);
    assert.equal(fs.existsSync(path.join(config.directory, 'quota')), false);
  }
  const quota = path.join(config.directory, 'quota');
  fs.mkdirSync(quota);
  fs.writeFileSync(path.join(quota, 'quota-footer.cjs'), 'My unmanaged footer');
  fs.writeFileSync(config.settingsFile, '{}');
  assert.match(config.install('--qwen-major', '1').stderr, /unmanaged file/);
  assert.equal(fs.readFileSync(path.join(quota, 'quota-footer.cjs'), 'utf8'), 'My unmanaged footer');
  assert.equal(fs.readFileSync(config.settingsFile, 'utf8'), '{}');
});

test('follows a settings symlink without replacing it', t => {
  const config = fixture(t);
  const target = path.join(config.directory, 'managed settings.jsonc');
  fs.writeFileSync(target, '{"model":{"name":"custom"}}');
  try { fs.symlinkSync(path.basename(target), config.settingsFile, 'file'); } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('Windows symlink permission is unavailable'); return; }
    throw error;
  }
  succeeds(config.install('--qwen-major', '1'));
  assert.equal(fs.readlinkSync(config.settingsFile), path.basename(target));
  assert.equal(config.settings().model.name, 'custom');
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).statusLine.type, 'command');
  succeeds(config.install('--uninstall'));
  assert.equal(fs.lstatSync(config.settingsFile).isSymbolicLink(), true);
  assert.deepEqual(config.settings(), { model: { name: 'custom' } });
});

test('rolls back add-on files if the settings update fails', t => {
  const config = fixture(t, { keep: 'existing setting' });
  const failWrite = path.join(config.directory, 'fail-settings-write.cjs');
  fs.writeFileSync(failWrite, `
    const fs = require('node:fs');
    const path = require('node:path');
    const rename = fs.renameSync;
    fs.renameSync = (source, target) => {
      if (path.basename(target) === 'settings.json') throw new Error('fixture write failure');
      return rename(source, target);
    };
  `);
  const result = spawnSync(process.execPath, ['--require', failWrite, installer, '--config-dir', config.directory,
    '--qwen-major', '1'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixture write failure/);
  assert.deepEqual(config.settings(), { keep: 'existing setting' });
  assert.deepEqual(fs.readdirSync(path.join(config.directory, 'quota')), []);
  succeeds(config.install('--qwen-major', '1'));
});

test('leaves read-only settings intact', t => {
  const config = fixture(t, { keep: true });
  fs.chmodSync(config.settingsFile, 0o444);
  try {
    assert.match(config.install('--qwen-major', '1').stderr, /non-writable/);
    assert.deepEqual(config.settings(), { keep: true });
    assert.equal(fs.existsSync(path.join(config.directory, 'quota')), false);
  } finally { fs.chmodSync(config.settingsFile, 0o644); }
});

test('detects Qwen via PATH, including the Windows npm command shim', t => {
  const config = fixture(t);
  const bin = path.join(config.directory, 'Qwen executable');
  fs.mkdirSync(bin);
  const windows = process.platform === 'win32';
  const qwen = windows ? 'qwen.cmd' : 'qwen';
  const command = version => windows ? `@echo off\r\necho ${version}\r\n` : `#!/bin/sh\nprintf '${version}\\n'\n`;
  fs.writeFileSync(path.join(config.directory, qwen), command('0.28.0'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, qwen), command('1.0.0-preview.2'), { mode: 0o755 });
  const env = { ...process.env };
  const pathName = Object.keys(env).find(name => windows ? name.toUpperCase() === 'PATH' : name === 'PATH') ?? 'PATH';
  env[pathName] = bin + path.delimiter + (env[pathName] ?? '');
  const result = spawnSync(process.execPath, [installer, '--config-dir', config.directory], {
    cwd: config.directory, env, encoding: 'utf8',
  });
  succeeds(result);
  assert.ok(config.settings().statusLine.command.includes('quota-footer.cjs'));
});

test('keeps the prior footer usable when Chrome is unavailable', t => {
  const config = fixture(t, { statusLine: { type: 'command', command: 'echo Previous footer' } });
  succeeds(config.install('--qwen-major', '1'));
  const quota = path.join(config.directory, 'quota');
  const result = spawnSync(config.settings().statusLine.command, {
    shell: true, input: '{"session_id":"fixture"}', encoding: 'utf8',
    env: { ...process.env, DISPLAY: ':10', QWEN_QUOTA_BROWSER: path.join(quota, 'missing-browser') },
  });
  succeeds(result);
  assert.match(result.stdout, /Previous footer \| Qwen quota: install Chrome, Edge, or Chromium/);
  assert.equal(fs.existsSync(path.join(quota, 'weekly.json')), false);
});
