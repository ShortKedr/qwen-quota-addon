'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual, parseArgs, TextDecoder } = require('node:util');
const { SettingsDocument } = require('./settings-document.cjs');

function readOptional(file) {
  try { return fs.readFileSync(file); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

function settingsTarget(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return file;
  try { return fs.realpathSync(file); } catch {
    throw new Error('The Qwen settings link is broken or inaccessible. Fix the link before installing.');
  }
}

function assertWritable(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || !(stat.mode & 0o222)) throw new Error(`Will not replace a non-writable regular file: ${file}`);
  fs.accessSync(file, fs.constants.W_OK);
}

function writeAtomic(file, contents) {
  const temporary = path.join(path.dirname(file), `.quota-addon-${randomUUID()}.tmp`);
  try {
    const mode = fs.statSync(file, { throwIfNoEntry: false })?.mode & 0o777;
    fs.writeFileSync(temporary, contents, { flag: 'wx', mode: mode || 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function sameFileContents(left, right) {
  return left === undefined ? right === undefined : right !== undefined && left.equals(right);
}

function writeSettings(link, file, document, original) {
  if (settingsTarget(link) !== file || !sameFileContents(readOptional(file), original)) {
    throw new Error('Qwen settings changed during installation. Run the installer again.');
  }
  if (document.text !== original?.toString('utf8')) {
    assertWritable(file);
    writeAtomic(file, document.text);
  }
}

function quote(argument) {
  if (process.platform !== 'win32') return "'" + argument.replace(/'/g, "'\"'\"'") + "'";
  // Windows Qwen releases may invoke either cmd.exe or Git Bash.
  if (/["$%!`\r\n]/.test(argument)) throw new Error('Use an install path without shell expansion characters on Windows.');
  return '"' + argument.replace(/\\/g, '/') + '"';
}

function findMajor(override) {
  if (override !== undefined) {
    if (!['0', '1'].includes(override)) throw new Error('--qwen-major must be 0 or 1.');
    return Number(override);
  }
  const names = process.platform === 'win32' ? ['qwen.exe', 'qwen.cmd', 'qwen.bat'] : ['qwen'];
  const candidates = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
    .flatMap(directory => names.map(name => path.resolve(directory.replace(/^"|"$/g, ''), name)));
  const executable = candidates.find(file => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
  let version;
  const options = { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true };
  try {
    if (!executable) throw new Error();
    version = /\.(?:cmd|bat)$/i.test(executable) && process.platform === 'win32'
      ? execSync(`${quote(executable)} --version`, options) : execFileSync(executable, ['--version'], options);
  }
  catch { throw new Error('Qwen Code was not found on PATH. Install it first or select a known layout with --qwen-major 0 or 1.'); }
  const major = version.match(/^\s*v?([01])\.\d+\.\d+/m)?.[1];
  if (major === undefined) throw new Error('Could not identify the Qwen Code settings layout. Use --qwen-major 0 or 1.');
  return Number(major);
}

function footerPath(major) { return major === 1 ? ['statusLine'] : ['ui', 'statusLine']; }

function hookEvents(major) {
  return ['SessionStart', major === 1 ? 'QueryEnd' : 'Stop'];
}

function removeHooks(document, installation) {
  const command = installation.hookCommand ?? installation.command + ' hook';
  for (const event of hookEvents(installation.major)) {
    const groups = document.value.hooks?.[event];
    if (!Array.isArray(groups)) continue;
    for (let index = groups.length - 1; index >= 0; index--) {
      const hooks = groups[index]?.hooks;
      if (!Array.isArray(hooks)) continue;
      const matches = hooks.map((hook, index) => hook?.command === command ? index : -1)
        .filter(index => index >= 0).reverse();
      if (!matches.length) continue;
      const groupPath = ['hooks', event, index];
      if (matches.length === hooks.length && Object.keys(groups[index]).length === 1) document.remove(groupPath);
      else for (const match of matches) document.remove([...groupPath, 'hooks', match]);
    }
    const created = installation.createdEvents?.includes(event) ?? true;
    if (created && !document.value.hooks[event]?.length) document.remove(['hooks', event]);
  }
  if (installation.createdHooks && document.value.hooks && !Object.keys(document.value.hooks).length) document.remove(['hooks']);
}

function readInstallation(contents) {
  if (contents === undefined) return null;
  try {
    const install = JSON.parse(contents);
    if (![0, 1].includes(install.major) || typeof install.command !== 'string') throw new Error();
    return install;
  } catch { throw new Error('The quota add-on installation record is invalid. Settings were left intact.'); }
}

function updateInstallation(directory, files, commitSettings) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, 'quota-addon-install.lock');
  let handle;
  try { handle = fs.openSync(lock, 'wx', 0o600); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`An installer is already running. If none is running, remove the stale lock at ${lock}.`);
  }
  const written = [];
  try {
    for (const { file, previous, contents } of files) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw new Error(`Will not replace a non-regular add-on file: ${file}`);
      assertWritable(file);
      if (!sameFileContents(readOptional(file), previous)) throw new Error(`The add-on files changed. Run the installer again.`);
      writeAtomic(file, contents);
      written.push({ file, previous });
    }
    commitSettings();
  } catch (error) {
    try {
      for (const { file, previous } of written.reverse()) {
        if (previous === undefined) fs.rmSync(file);
        else writeAtomic(file, previous);
      }
    } catch { throw new Error(`The add-on files could not be rolled back. Review ${directory} before retrying.`); }
    throw error;
  } finally {
    fs.closeSync(handle);
    fs.rmSync(lock, { force: true });
  }
}

function assertRecord(value, name) {
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) {
    throw new Error(`${name} must be a JSON object. Settings were left intact.`);
  }
}

function restoreFooter(document, installation) {
  const keys = footerPath(installation.major);
  const current = document.find(keys)?.value;
  if (current?.command !== installation.command || current.type !== 'command') return;
  if (installation.activeStatus && !isDeepStrictEqual(current, installation.activeStatus)) {
    const previous = installation.previous ?? {};
    for (const key of ['type', 'command', 'items', 'refreshInterval']) {
      const active = installation.activeStatus[key];
      if (isDeepStrictEqual(previous[key], active) || !isDeepStrictEqual(current[key], active)) continue;
      if (previous[key] === undefined) document.remove([...keys, key]);
      else document.set([...keys, key], previous[key]);
    }
    if (!installation.previous && !Object.keys(document.find(keys).value).length) document.remove(keys);
  } else if (installation.previousText !== undefined) {
    document.setRaw(keys, installation.previousText);
  } else if (installation.previous === undefined) {
    document.remove(keys);
  } else {
    document.set(keys, installation.previous);
  }
  if (installation.createdUi && !Object.keys(document.value.ui).length) document.remove(['ui']);
}

function main() {
  const { values } = parseArgs({ options: {
    'config-dir': { type: 'string' }, 'qwen-major': { type: 'string' },
    'replace-preset': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    uninstall: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node install.cjs [--config-dir PATH] [--qwen-major 0|1] [--replace-preset] [--dry-run] [--uninstall]');
    return;
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 4)) throw new Error('Node.js 22.4 or newer is required.');

  const home = values['config-dir'] ?? (process.env.QWEN_HOME || path.join(os.homedir(), '.qwen'));
  const config = path.resolve(home.replace(/^~(?=[/\\]|$)/, os.homedir()));
  const settingsLink = path.join(config, 'settings.json');
  const settingsFile = settingsTarget(settingsLink);
  const directory = path.join(config, 'quota');
  const manifestFile = path.join(directory, 'quota-addon-install.json');
  const oldManifest = readOptional(manifestFile);
  const installed = readInstallation(oldManifest);
  const original = readOptional(settingsFile);
  let document;
  try {
    const text = original && new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original);
    document = new SettingsDocument(text);
  } catch {
    throw new Error('Could not read Qwen settings as a JSON object with unique keys. Settings were left intact.');
  }
  const settings = document.value;
  const active = installed && installed.active !== false;
  const settingsDescription = settingsFile === settingsLink ? settingsLink : `${settingsLink} (target ${settingsFile})`;
  const plan = (file, contents, previous = readOptional(file)) => ({ file, contents, previous });
  const save = files => updateInstallation(directory, files, () => writeSettings(settingsLink, settingsFile, document, original));

  if (values.uninstall) {
    if (!active) { console.log('The quota add-on is already inactive.'); return; }
    restoreFooter(document, installed);
    removeHooks(document, installed);
    assertWritable(settingsFile);
    if (values['dry-run']) {
      console.log(`Would remove the quota add-on from ${settingsDescription}.`);
      return;
    }
    save([plan(manifestFile, JSON.stringify({ ...installed, active: false }), oldManifest)]);
    console.log('Removed the quota add-on from Qwen settings. Local browser sign-in and cached quota were kept.');
    return;
  }

  const family = findMajor(values['qwen-major']);
  if (active && installed.major !== family) throw new Error('Run --uninstall before switching Qwen major versions.');
  if (settings.disableAllHooks === true) throw new Error('Qwen hooks are disabled. Settings were left intact.');
  if (family === 0) assertRecord(settings.ui, 'ui');
  assertRecord(settings.hooks, 'hooks');
  const keys = footerPath(family);
  const prior = document.find(keys)?.value;
  assertRecord(prior, 'statusLine');
  const createdUi = family === 0 && settings.ui === undefined;
  const createdHooks = settings.hooks === undefined;
  const command = `${quote(process.execPath)} ${quote(path.join(directory, 'quota-footer.cjs'))}`;
  const legacyFooter = path.join(directory, 'qwen-statusline.cjs');
  const legacyTimer = path.join(directory, 'qwen-task-duration.cjs');
  const legacyCommand = `node "${legacyFooter.replace(/\\/g, '/')}"`;
  const upgrading = active && prior?.command === installed.command;
  if (!upgrading && prior?.command === command) {
    throw new Error('The current footer references this add-on without an active installation record. Restore your old footer before reinstalling.');
  }
  const previous = upgrading ? installed.previous : prior;
  if (previous?.type === 'preset' && !values['replace-preset'] && !upgrading) {
    throw new Error('Your current footer uses a preset. Re-run with --replace-preset to use the quota footer. Uninstall restores the preset.');
  }
  if (previous?.type !== undefined && !['command', 'preset'].includes(previous.type)) {
    throw new Error('The existing status line has an unsupported type. Settings were left intact.');
  }
  const events = hookEvents(family);
  const hookId = active && installed.hookId || randomUUID();
  const hookCommand = `${command} hook ${hookId}`;
  const installation = {
    major: family, command, hookId, hookCommand, previous, active: true,
    previousText: upgrading ? installed.previousText : document.raw(keys),
    createdUi: upgrading ? installed.createdUi : createdUi,
    createdHooks: upgrading ? installed.createdHooks : createdHooks,
    createdEvents: upgrading ? installed.createdEvents : events.filter(event => settings.hooks?.[event] === undefined),
    legacyTimer: previous?.command === legacyCommand && fs.existsSync(legacyTimer) ? legacyTimer : undefined,
  };
  if (active && installed.hookCommand !== hookCommand) removeHooks(document, installed);
  if (family === 0 && document.value.ui === undefined) document.set(['ui'], {});
  if (!document.find(keys)) document.set(keys, {});
  document.set([...keys, 'type'], 'command');
  document.set([...keys, 'command'], command);
  if (family === 0) {
    document.remove([...keys, 'items']);
    if (!document.find([...keys, 'refreshInterval'])) document.set([...keys, 'refreshInterval'], 5);
  }
  if (document.value.hooks === undefined) document.set(['hooks'], {});
  for (const event of events) {
    if (document.value.hooks[event] === undefined) document.set(['hooks', event], []);
    const groups = document.value.hooks[event];
    if (!Array.isArray(groups)) throw new Error(`${event} hooks must be an array.`);
    const hasHook = groups.some(group => Array.isArray(group?.hooks) && group.hooks.some(hook => hook?.command === hookCommand));
    if (!hasHook) document.set(['hooks', event, groups.length], { hooks: [{ type: 'command', command: hookCommand, timeout: 5 }] });
  }
  installation.activeStatus = document.find(keys).value;

  assertWritable(settingsFile);
  const files = [];
  for (const name of ['quota-check.cjs', 'quota-footer.cjs']) {
    const file = plan(path.join(directory, name), fs.readFileSync(path.join(__dirname, name)));
    if (!installed && file.previous && !sameFileContents(file.previous, file.contents)) {
      throw new Error(`An unmanaged file already exists at ${file.file}. Settings were left intact.`);
    }
    files.push(file);
  }
  files.push(plan(manifestFile, JSON.stringify(installation, null, 2) + '\n', oldManifest));
  const backup = path.join(directory, 'settings.before-quota.jsonc');
  if (original && !fs.lstatSync(backup, { throwIfNoEntry: false })) files.push(plan(backup, original));
  if (values['dry-run']) {
    console.log(`Would install the Qwen ${family}.x quota add-on in ${directory} and update ${settingsDescription}.`);
    return;
  }
  save(files);
  console.log(`Installed Qwen quota add-on in ${directory}. Start qwen normally.`);
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
