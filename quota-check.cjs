'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const billingPage = 'https://chat.qwen.ai/settings/usage-billing';
const quotaEndpoint = 'https://sg-entitlement.qwen.com/api/entitlement/agent/usage';
const profile = path.join(__dirname, 'browser');
const cache = path.join(__dirname, 'weekly.json');
const lock = path.join(__dirname, 'browser.lock');
const refreshInterval = 15 * 60 * 1000;

function needsSignIn(usage) {
  return usage.signInRequired || !fs.existsSync(profile);
}

function shouldUpdate(usage, session, interactive = true, now = Date.now()) {
  if (needsSignIn(usage)) return interactive && usage.signInSession !== session && !signInPrerequisite();
  return !(now - usage.attemptedAt < refreshInterval);
}

function queueUpdate(session, interactive) {
  if (!shouldUpdate(readCache(), session, interactive)) return;
  const child = spawn(process.execPath, [__filename, interactive ? 'auto' : 'poll', session], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.on('error', () => {});
  child.unref();
}

function footerText(usage, session) {
  if (usage.signInPending && fs.existsSync(lock)) return 'Qwen quota: sign in in the browser, then close it.';
  if (needsSignIn(usage)) {
    const prerequisite = signInPrerequisite();
    if (prerequisite) return `Qwen quota: ${prerequisite}`;
    if (usage.signInSession === session && !fs.existsSync(lock)) {
      return usage.checkFailed ? 'Qwen quota: sign-in check failed. Reopen Qwen to retry.'
        : 'Qwen quota: sign-in needed. Reopen Qwen to retry.';
    }
    return 'Qwen quota: sign in in the browser, then close it.';
  }
  return quotaText(usage) || (usage.checkFailed ? 'Qwen quota: unavailable' : 'Qwen quota: checking…');
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(cache, 'utf8')) ?? {}; } catch { return {}; }
}

function writeCache(value) {
  const temporary = path.join(__dirname, randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx' });
    fs.renameSync(temporary, cache);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function browserExecutable() {
  const override = process.env.QWEN_QUOTA_BROWSER;
  const candidates = override ? [path.resolve(override)] : browserCandidates();
  return candidates.find(candidate => {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.statSync(candidate).isFile();
    } catch { return false; }
  });
}

function signInPrerequisite() {
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return 'sign in from a desktop session.';
  }
  return browserExecutable() ? undefined : 'install Chrome, Edge, or Chromium to sign in.';
}

function startBrowser(args) {
  const executable = browserExecutable();
  if (!executable) throw new Error('Install Chrome, Edge, or Chromium, or set QWEN_QUOTA_BROWSER to its executable path.');
  return spawn(executable, [
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-background-mode', '--disable-background-networking', '--disable-sync', ...args,
  ], { stdio: 'ignore', windowsHide: !args.includes('--new-window') });
}

function browserCandidates() {
  const folders = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const installed = roots.flatMap(root => [
      path.join(root, 'Google/Chrome/Application/chrome.exe'),
      path.join(root, 'Microsoft/Edge/Application/msedge.exe'),
      path.join(root, 'Chromium/Application/chrome.exe'),
    ]);
    return installed.concat(folders.flatMap(folder => ['chrome.exe', 'msedge.exe', 'chromium.exe']
      .map(name => path.join(folder.replace(/^"|"$/g, ''), name))));
  }
  if (process.platform === 'darwin') {
    const names = ['Google Chrome', 'Microsoft Edge', 'Chromium'];
    return ['/Applications', path.join(require('node:os').homedir(), 'Applications')]
      .flatMap(folder => names.map(name => path.join(folder, `${name}.app`, 'Contents', 'MacOS', name)));
  }
  return folders.flatMap(folder => ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
    'microsoft-edge', 'microsoft-edge-stable'].map(name => path.join(folder, name)));
}

async function debuggerAddress(browser) {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && browser.exitCode === null && browser.signalCode === null) {
    try {
      const [port, address] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/);
      if (/^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535 &&
          /^\/devtools\/browser\/[a-f0-9-]+$/i.test(address)) return 'ws://127.0.0.1:' + port + address;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(100);
  }
  throw new Error('The quota browser did not start. Close any Qwen quota sign-in window and retry.');
}

async function devTools(browser) {
  const socket = new WebSocket(await debuggerAddress(browser));
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(3000) });
  } catch {
    socket.close();
    throw new Error('Could not connect to the quota browser.');
  }
  const pending = new Map();
  const events = new Map();
  let nextId = 0;
  let closed;
  socket.addEventListener('close', () => {
    closed = new Error('The quota browser closed.');
    for (const { reject } of pending.values()) reject(closed);
    pending.clear();
  });
  socket.addEventListener('message', ({ data }) => {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    const request = pending.get(message.id);
    if (request) {
      pending.delete(message.id);
      if (message.error) request.reject(new Error(request.method + ' failed.'));
      else request.resolve(message.result);
    }
    events.get(message.method)?.(message.params, message.sessionId);
  });

  return {
    close() { socket.close(); },
    on(method, handler) { events.set(method, handler); },
    send(method, params = {}, sessionId) {
      if (closed) return Promise.reject(closed);
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(method + ' timed out.'));
        }, method === 'Page.navigate' ? 10000 : 3000);
        pending.set(id, {
          method,
          resolve(value) { clearTimeout(timer); resolve(value); },
          reject(error) { clearTimeout(timer); reject(error); },
        });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
  };
}

function parseQuota(body, httpStatus) {
  if (body?.success === true && typeof body.data?.success === 'boolean' && 'httpCode' in body.data) body = body.data;
  if (httpStatus === 401 || body?.httpCode === 401 || body?.errorCode === 'NOT_LOGIN') return { signInRequired: true };
  const { remainingPercent, resetAt } = body?.data ?? {};
  if (body?.success !== true || !Number.isFinite(remainingPercent) || remainingPercent < 0 || remainingPercent > 100) return null;
  return {
    usedPercent: 100 - remainingPercent,
    resetAt: Number.isSafeInteger(resetAt) && resetAt >= 1e12 && resetAt <= 32_503_680_000_000 ? resetAt : undefined,
    checkedAt: Date.now(),
  };
}

function isQuotaRequest(request) {
  const url = URL.parse(request.url);
  return request.method === 'GET' && url !== null && url.origin + url.pathname === quotaEndpoint;
}

async function checkBrowser(url, waitForQuota = 18000) {
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
  const browser = startBrowser(['--headless', '--no-startup-window', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']);
  let launchError;
  browser.on('error', error => { launchError = error; });
  let cdp;
  let timer;
  try {
    cdp = await devTools(browser);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const quotaRequests = new Map();
    let needsSignIn = false;
    let finish;
    const result = new Promise(resolve => { finish = resolve; });
    cdp.on('Page.frameNavigated', ({ frame }, source) => {
      if (source !== sessionId || frame.parentId) return;
      const url = URL.parse(frame.url);
      if (url?.origin === 'https://chat.qwen.ai' && (url.pathname === '/settings' || url.pathname.startsWith('/auth'))) {
        needsSignIn = true;
      }
    });
    cdp.on('Network.requestWillBeSent', ({ requestId, request }, source) => {
      if (source !== sessionId) return;
      if (isQuotaRequest(request)) {
        quotaRequests.set(requestId, null);
      } else {
        quotaRequests.delete(requestId);
      }
    });
    cdp.on('Network.responseReceived', ({ requestId, response }, source) => {
      if (source === sessionId && quotaRequests.has(requestId)) quotaRequests.set(requestId, response.status);
    });
    cdp.on('Network.loadingFinished', async ({ requestId }, source) => {
      if (source !== sessionId || !quotaRequests.has(requestId)) return;
      const status = quotaRequests.get(requestId);
      quotaRequests.delete(requestId);
      if (status === null) return;
      try {
        const { body, base64Encoded } = await cdp.send('Network.getResponseBody', { requestId }, sessionId);
        const text = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
        let payload;
        try { payload = JSON.parse(text); } catch { /* HTTP 401 can have an empty body. */ }
        const quota = parseQuota(payload, status);
        if (quota?.signInRequired) needsSignIn = true;
        else if (quota) finish(quota);
      } catch { if (status === 401) needsSignIn = true; }
    });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Network.enable', {}, sessionId);
    const navigation = await cdp.send('Page.navigate', { url }, sessionId);
    if (navigation.errorText) throw new Error('Could not load the Qwen billing page.');
    timer = setTimeout(() => finish(needsSignIn ? { signInRequired: true } : null), waitForQuota);
    return await result;
  } catch (error) {
    throw launchError ?? error;
  } finally {
    clearTimeout(timer);
    try { await cdp?.send('Browser.close'); } catch { /* The browser may already have exited. */ }
    cdp?.close();
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
      const exited = await Promise.race([
        once(browser, 'exit').then(() => true).catch(() => false),
        delay(1000, false, { ref: false }),
      ]);
      if (!exited) browser.kill();
    }
  }
}

async function signIn(session, mode) {
  const prerequisite = signInPrerequisite();
  if (prerequisite) throw new Error(`Qwen quota: ${prerequisite}`);
  writeCache({ signInPending: true, signInSession: session, attemptedAt: Date.now() });
  if (mode !== 'auto') console.log('Sign in to Qwen Chat in the browser window, then close that window.');
  const [code] = await once(startBrowser(['--new-window', billingPage]), 'exit');
  if (code !== 0) throw new Error('The browser could not open the Qwen sign-in window.');
  writeCache({ signInSession: session, attemptedAt: Date.now() });
}

async function update(mode, session = 'unknown') {
  const background = mode === 'auto' || mode === 'poll';
  if (background && !shouldUpdate(readCache(), session, mode === 'auto')) return;
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let owner;
    try { owner = Number(fs.readFileSync(lock, 'utf8')); } catch (readError) {
      if (readError.code === 'ENOENT') return;
      throw readError;
    }
    if (!Number.isSafeInteger(owner) || owner <= 0) return;
    try { process.kill(owner, 0); } catch (check) {
      if (check.code === 'ESRCH') fs.rmSync(lock, { force: true });
    }
    if (!background) console.log('A quota check is already running. Try again shortly.');
    return;
  }

  try {
    const previous = readCache();
    if (background && !shouldUpdate(previous, session, mode === 'auto')) return;
    if (mode === 'refresh' && !fs.existsSync(profile)) throw new Error('Open Qwen to sign in first.');

    let openedSignIn = mode === 'signin' || (mode === 'auto' && needsSignIn(previous));
    writeCache({ ...previous, attemptedAt: Date.now(), checkFailed: false });
    if (openedSignIn) await signIn(session, mode);

    let value = await checkBrowser(billingPage);
    if (value?.signInRequired && mode === 'auto' && !openedSignIn && !signInPrerequisite()) {
      openedSignIn = true;
      await signIn(session, mode);
      value = await checkBrowser(billingPage);
    }
    if (!value) throw new Error('Qwen did not return a weekly quota.');
    writeCache({ ...value, attemptedAt: Date.now(), signInSession: value.signInRequired && openedSignIn ? session : undefined });
    if (!background) console.log(value.signInRequired ? 'Qwen sign-in is required. Open Qwen to sign in.' : quotaText(value));
  } catch (error) {
    writeCache({ ...readCache(), signInPending: false, checkFailed: true });
    throw error;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function quotaText({ checkedAt, usedPercent, resetAt }) {
  const now = Date.now();
  if (!Number.isFinite(checkedAt) || now - checkedAt > 2 * refreshInterval || checkedAt > now) return '';
  if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100) return '';
  if (resetAt !== undefined && (!Number.isFinite(resetAt) || resetAt <= now)) return '';
  const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(usedPercent);
  const reset = resetAt === undefined ? '' : ', resets ' + new Date(resetAt).toLocaleString(undefined, {
    weekday: 'short', hour: 'numeric', minute: '2-digit',
  });
  return 'Qwen weekly ' + percent + '% used' + reset;
}

if (require.main === module) {
  const mode = process.argv[2];
  if (mode === 'status') {
    const current = readCache();
    console.log(quotaText(current) || (current.signInRequired ? 'Qwen sign-in is required.' : 'No recent Qwen quota.'));
  } else if (['signin', 'refresh', 'auto', 'poll'].includes(mode)) {
    update(mode, process.argv[3]).catch(error => {
      if (mode !== 'auto' && mode !== 'poll') console.error(error.message);
      process.exitCode = 1;
    });
  } else {
    console.log('Usage: node qwen-quota.cjs signin|refresh|status');
  }
}

module.exports = { readCache, queueUpdate, footerText, parseQuota, isQuotaRequest, checkBrowser };
