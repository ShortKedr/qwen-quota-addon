'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readCache, queueUpdate, footerText } = require('./quota-check.cjs');

function previousFooter(input) {
  const configuration = JSON.parse(fs.readFileSync(path.join(__dirname, 'quota-addon-install.json'), 'utf8'));
  const options = { input, encoding: 'utf8', timeout: 4100, maxBuffer: 65536, windowsHide: true };
  if (configuration.legacyTimer) {
    return spawnSync(process.execPath, [configuration.legacyTimer], options).stdout?.trimEnd();
  }
  const previous = configuration.previous;
  if (previous?.type === 'preset' || typeof previous?.command !== 'string' || !previous.command) return '';
  const shell = process.env.SHELL;
  const bash = process.platform === 'win32' && configuration.major === 1 && shell && /(?:^|[\\/])bash(?:\.exe)?$/i.test(shell);
  const result = bash ? spawnSync(shell, ['-c', previous.command], options)
    : spawnSync(previous.command, { ...options, shell: true });
  return result.status === 0 ? result.stdout.trimEnd() : '';
}

const input = fs.readFileSync(0);
let session = 'unknown';
try {
  const id = JSON.parse(input).session_id;
  if (typeof id === 'string' && /^[\w-]{1,128}$/.test(id)) session = id;
} catch { /* Qwen may start the command before session details are available. */ }

const hook = process.argv[2] === 'hook';
queueUpdate(session, !hook);
if (hook) {
  console.log('{}');
} else {
  let previous = '';
  try { previous = previousFooter(input); } catch { /* Keep the quota visible if the old footer fails. */ }

  const quota = footerText(readCache(), session);
  if (previous || quota) console.log([previous, quota].filter(Boolean).join(' | '));
}
