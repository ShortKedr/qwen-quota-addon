'use strict';

// Keep the source offsets of JSONC values so installer edits leave other settings intact.
function parse(text) {
  const pattern = /[ \t\r\n]+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:"/]+/gy;
  const tokens = [];
  let offset = text.startsWith('\uFEFF') ? 1 : 0;
  pattern.lastIndex = offset;
  while (offset < text.length) {
    const match = pattern.exec(text);
    if (!match) throw new Error('Invalid settings token.');
    const [source] = match;
    if (!/^\s|^\//.test(source)) tokens.push({ source, start: offset, end: pattern.lastIndex });
    offset = pattern.lastIndex;
  }

  let cursor = 0;
  function take(expected) {
    const token = tokens[cursor++];
    if (!token || (expected !== undefined && token.source !== expected)) throw new Error('Invalid settings syntax.');
    return token;
  }
  function node() {
    const first = take();
    if (first.source !== '{' && first.source !== '[') return { ...first, value: JSON.parse(first.source) };

    const object = first.source === '{';
    const close = object ? '}' : ']';
    const entries = [];
    const keys = new Set();
    while (tokens[cursor]?.source !== close) {
      const start = tokens[cursor]?.start;
      let key = entries.length;
      if (object) {
        key = JSON.parse(take().source);
        if (typeof key !== 'string' || keys.has(key)) throw new Error('Invalid or duplicate settings key.');
        keys.add(key);
        take(':');
      }
      const child = node();
      const comma = tokens[cursor]?.source === ',' ? take(',') : undefined;
      entries.push({ key, start, child, comma });
      if (!comma && tokens[cursor]?.source !== close) throw new Error('Expected a separator in settings.');
    }
    const last = take(close);
    const value = object ? Object.fromEntries(entries.map(entry => [entry.key, entry.child.value]))
      : entries.map(entry => entry.child.value);
    return { start: first.start, end: last.end, entries, value };
  }

  const root = node();
  if (cursor !== tokens.length || !root.value || typeof root.value !== 'object' || Array.isArray(root.value)) {
    throw new Error('Settings must contain one JSON object.');
  }
  return root;
}

class SettingsDocument {
  constructor(text = '{}\n') {
    this.text = text;
    this.root = parse(text);
    this.eol = text.includes('\r\n') ? '\r\n' : '\n';
    this.indent = text.match(/\r?\n([\t ]+)"/)?.[1] ?? '  ';
  }

  get value() { return this.root.value; }

  find(path) {
    return path.reduce((node, key) => node?.entries?.find(entry => entry.key === key)?.child, this.root);
  }

  raw(path) {
    const node = this.find(path);
    return node && this.text.slice(node.start, node.end);
  }

  splice(from, to, replacement) {
    this.text = this.text.slice(0, from) + replacement + this.text.slice(to);
    this.root = parse(this.text);
  }

  set(path, value) {
    const indent = this.indent.repeat(path.length);
    this.setRaw(path, JSON.stringify(value, null, this.indent).replaceAll('\n', this.eol + indent));
  }

  setRaw(path, raw) {
    const parent = this.find(path.slice(0, -1));
    const key = path.at(-1);
    if (!parent?.entries) throw new Error('Missing settings container.');
    const existing = parent.entries.find(entry => entry.key === key);
    if (existing) {
      this.splice(existing.child.start, existing.child.end, raw);
      return;
    }
    const array = Array.isArray(parent.value);
    if (array && key !== parent.entries.length) throw new Error('Invalid settings array index.');
    const item = array ? raw : `${JSON.stringify(key)}: ${raw}`;
    if (parent.entries.length) {
      const last = parent.entries.at(-1);
      // Leave inline comments with the preceding item by inserting after its line when possible.
      const end = last.comma?.end ?? last.child.end;
      const close = parent.end - 1;
      const lineStart = this.text.lastIndexOf('\n', close - 1) + 1;
      const closeOnOwnLine = lineStart >= end && /^[\t ]*$/.test(this.text.slice(lineStart, close));
      const insertion = closeOnOwnLine ? lineStart : close;
      let add = this.indent.repeat(path.length) + item + (last.comma ? ',' : '') + this.eol;
      if (!closeOnOwnLine) add = this.eol + add + this.indent.repeat(path.length - 1);
      const separator = last.comma ? '' : ',';
      this.splice(end, insertion, separator + this.text.slice(end, insertion) + add);
    } else {
      const end = parent.end - 1;
      this.splice(end, end, this.eol + this.indent.repeat(path.length) + item + this.eol + this.indent.repeat(path.length - 1));
    }
  }

  remove(path) {
    const parent = this.find(path.slice(0, -1));
    const index = parent?.entries?.findIndex(entry => entry.key === path.at(-1)) ?? -1;
    if (index < 0) return;
    const entry = parent.entries[index];
    const comma = entry.comma ?? parent.entries[index - 1]?.comma;
    let text = this.text;
    const from = entry.start;
    const to = entry.child.end;
    if (comma && comma.start >= to) text = text.slice(0, comma.start) + text.slice(comma.end);
    text = text.slice(0, from) + text.slice(to);
    if (comma && comma.start < from) text = text.slice(0, comma.start) + text.slice(comma.end);
    this.splice(0, this.text.length, text);
  }
}

module.exports = { SettingsDocument };
