import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { HOME, shortHome } from './util.js';
import { tr } from './i18n.js';

export const OPENCODE_CONFIG_DIR = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'opencode');
const configNames = ['opencode.jsonc', 'opencode.json'];

// In OpenCode 2, JSONC and .opencode/ files take precedence over their counterparts.
export function opencodeConfigFiles(root) {
  const dirs = root ? [path.join(root, '.opencode'), root] : [OPENCODE_CONFIG_DIR];
  return dirs.flatMap((dir) => configNames.map((name) => path.join(dir, name)));
}

export function opencodeConfigFile(root) {
  return opencodeConfigFiles(root).find((file) => fs.existsSync(file)) || path.join(root || OPENCODE_CONFIG_DIR, 'opencode.json');
}

// Use spaces so the parsed tokens still point at the original text, including CRLF files.
function maskComments(text) {
  return text.replace(/^\uFEFF/, ' ').replace(/"(?:[^"\\]|\\[\s\S])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (part) =>
    part.startsWith('/') ? part.replace(/[^\r\n]/g, ' ') : part);
}

const tokenPattern = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:,]|[^\s"{}\[\]:,]+/g;
export function stripJsonc(text) {
  const masked = maskComments(text);
  let previous;
  return masked.replace(tokenPattern, (token, offset) => {
    const trailing = token === ',' && previous && !['{', '[', ':', ','].includes(previous) && /^\s*[}\]]/.test(masked.slice(offset + 1));
    previous = token;
    return trailing ? ' ' : token;
  });
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function parseConfig(text) {
  const cfg = JSON.parse(stripJsonc(text));
  if (!isObject(cfg)) throw new SyntaxError('Expected a configuration object');
  return cfg;
}

// The document has already passed JSON.parse. Walk one object's direct properties and skip
// nested values as units, keeping their source ranges for edits to the original document.
function objectFields(masked, start) {
  if (masked[start] !== '{') throw new SyntaxError('Expected an object');
  const pattern = new RegExp(tokenPattern, 'g');
  pattern.lastIndex = start + 1;
  const next = () => pattern.exec(masked);
  const fields = [];
  let key = next();
  while (key[0] !== '}') {
    next(); // colon
    const value = next();
    let last = value;
    let depth = 0;
    do {
      if (last[0] === '{' || last[0] === '[') depth++;
      if (last[0] === '}' || last[0] === ']') depth--;
      if (depth > 0) last = next();
    } while (depth > 0);
    const delimiter = next();
    fields.push({ name: JSON.parse(key[0]), start: key.index, value: value.index, end: last.index + last[0].length, comma: delimiter[0] === ',' ? delimiter.index : null });
    key = delimiter[0] === ',' ? next() : delimiter;
  }
  return { fields, close: key.index };
}

const splice = (text, start, end, replacement) => text.slice(0, start) + replacement + text.slice(end);
function setField(text, keys, value) {
  const masked = maskComments(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const unit = text.match(/^[\t ]+(?=")/m)?.[0] || '  ';
  const indent = (offset) => text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset).match(/^[\t ]*/)[0];
  const format = (obj, prefix) => JSON.stringify(obj, null, unit).replaceAll('\n', eol + prefix);
  let start = masked.search(/\S/);
  for (const [i, key] of keys.entries()) {
    const { fields, close } = objectFields(masked, start);
    const matches = fields.filter((field) => field.name === key);
    if (matches.length > 1) throw new SyntaxError('Duplicate configuration key');
    const field = matches[0];
    if (!field) {
      if (value === undefined) return text;
      const parentIndent = indent(start);
      const fieldIndent = fields.length ? indent(fields[0].start) : '';
      const prefix = fieldIndent.length > parentIndent.length ? fieldIndent : parentIndent + unit;
      const nested = keys.slice(i + 1).reduceRight((obj, name) => ({ [name]: obj }), value);
      const last = fields.at(-1);
      const trailing = last?.comma != null;
      const entry = `${prefix}${JSON.stringify(key)}: ${format(nested, prefix)}${trailing ? ',' : ''}`;
      const lineStart = text.lastIndexOf('\n', close - 1) + 1;
      let updated = /^[\t ]*$/.test(text.slice(lineStart, close))
        ? splice(text, lineStart, lineStart, entry + eol)
        : splice(text, close, close, eol + entry + eol + parentIndent);
      if (last && !trailing) updated = splice(updated, last.end, last.end, ',');
      return updated;
    }
    if (i < keys.length - 1) {
      start = field.value;
      continue;
    }
    if (value !== undefined) return splice(text, field.value, field.end, format(value, indent(field.start)));
    const comma = field.comma ?? fields[fields.indexOf(field) - 1]?.comma;
    if (comma == null) return splice(text, field.start, field.end, '');
    // Leave comments between the value and its separator intact.
    if (comma > field.end) return splice(splice(text, comma, comma + 1, ''), field.start, field.end, '');
    if (comma === field.end) return splice(text, field.start, comma + 1, '');
    return splice(splice(text, field.start, field.end, ''), comma, comma + 1, '');
  }
  return text;
}

/** Update only the given properties and keep a backup of an existing OpenCode config. */
export function writeOpencodeConfig(file, changes, backupSuffix = '.baton-backup') {
  let original, destination = file;
  try {
    destination = fs.realpathSync(file);
    original = fs.readFileSync(destination, 'utf8');
  }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const base = original ?? '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  const badConfig = () => new Error(tr('{file}을(를) 읽지 못했어요 (JSON 형식 오류). 직접 고쳐주세요', { file: shortHome(file) }));
  let cfg;
  try { cfg = parseConfig(base); } catch { throw badConfig(); }
  const edits = changes(cfg);
  let updated = base;
  try {
    for (const [keys, value] of edits) updated = setField(updated, keys, value);
    parseConfig(updated);
  } catch { throw badConfig(); }
  if (updated === base) return;

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  let mode = 0o600;
  if (original !== undefined) {
    fs.accessSync(destination, fs.constants.W_OK);
    mode = fs.statSync(destination).mode & 0o777;
    fs.copyFileSync(destination, file + backupSuffix);
  }
  // Replace atomically so a failed write cannot truncate the user's configuration.
  const temp = path.join(path.dirname(destination), `.baton-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, updated, { flag: 'wx', mode });
    fs.chmodSync(temp, mode);
    fs.renameSync(temp, destination);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
