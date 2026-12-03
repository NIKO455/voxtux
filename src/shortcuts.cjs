const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SHORTCUT = { mode: 'double-alt' };
function validateShortcut(value) {
  if (['double-alt', 'double-ctrl'].includes(value?.mode)) return { mode: value.mode };
  if (value?.mode !== 'custom' || !Array.isArray(value.modifiers) || !value.modifiers.length ||
      value.modifiers.some(key => !['Super', 'Ctrl', 'Alt', 'Shift'].includes(key)) ||
      !value.modifiers.some(key => ['Super', 'Ctrl', 'Alt'].includes(key)) ||
      !/^(?:[a-z0-9]|space|F(?:[1-9]|1[0-2]))$/.test(value.key)) throw new Error('Choose a shortcut with Ctrl, Alt, or Super and a letter, number, Space, or F key.');
  return { mode: 'custom', modifiers: [...new Set(value.modifiers)].sort(), key: value.key };
}
function shortcutLabel(value = DEFAULT_SHORTCUT) {
  return value.mode === 'double-alt' ? 'Double tap Alt' : value.mode === 'double-ctrl' ? 'Double tap Ctrl' : [...value.modifiers, value.key === 'space' ? 'Space' : value.key.toUpperCase()].join(' + ');
}

// Split a RON map at top-level commas, preserving other entries and comments.
function entries(source) {
  const start = source.indexOf('{'), end = source.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Cannot read COSMIC shortcuts. Existing shortcuts have been preserved.');
  const body = source.slice(start + 1, end), result = [];
  let depth = 0, quote = false, escaped = false, comment = false, begin = 0;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (comment) { if (char === '\n') comment = false; continue; }
    if (quote) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quote = false; continue; }
    if (char === '/' && body[i + 1] === '/') { comment = true; continue; }
    if (char === '"') quote = true;
    else if ('([{'.includes(char)) depth++;
    else if (')]}'.includes(char)) depth--;
    else if (char === ',' && depth === 0) { result.push(body.slice(begin, i).trim()); begin = i + 1; }
    if (depth < 0) throw new Error('Invalid COSMIC shortcut map.');
  }
  if (depth || quote) throw new Error('Invalid COSMIC shortcut map.');
  if (body.slice(begin).trim()) result.push(body.slice(begin).trim());
  return result.filter(Boolean);
}
function identity(entry) {
  const clean = entry.replace(/\/\/[^\n]*/g, '');
  const mods = clean.match(/modifiers\s*:\s*\[([^\]]*)\]/)?.[1].split(',').map(item => item.trim()).filter(Boolean).sort();
  const key = clean.match(/\bkey\s*:\s*"([^"]*)"/)?.[1];
  return mods && JSON.stringify([mods, key || '']);
}
class CosmicShortcut {
  constructor({ file, defaults, command }) { Object.assign(this, { file, defaults, command }); }
  apply(shortcut) {
    const original = fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : '{}';
    const current = entries(original);
    const owned = entry => entry.includes('description: Some("VoxTux dictation")') && entry.includes(`Spawn(${JSON.stringify(this.command)})`);
    const kept = current.filter(entry => !owned(entry));
    if (shortcut.mode === 'custom') {
      const binding = `(modifiers: [${shortcut.modifiers.join(', ')}], key: ${JSON.stringify(shortcut.key)}, description: Some("VoxTux dictation")): Spawn(${JSON.stringify(this.command)})`;
      const defaults = fs.existsSync(this.defaults) ? entries(fs.readFileSync(this.defaults, 'utf8')) : [];
      if ([...kept, ...defaults].some(entry => identity(entry) === identity(binding))) throw new Error('That shortcut is already used by COSMIC. Choose another combination, such as Super + Alt + D.');
      kept.push(binding);
    }
    if (current.length === kept.length && current.every((entry, i) => entry === kept[i])) return () => {};
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const next = `{\n${kept.map(entry => `    ${entry},`).join('\n')}\n}\n`;
    const write = value => { fs.writeFileSync(`${this.file}.voxtux-tmp`, value, { mode: 0o600 }); fs.renameSync(`${this.file}.voxtux-tmp`, this.file); };
    write(next);
    return () => { if (fs.readFileSync(this.file, 'utf8') === next) write(original); };
  }
}
module.exports = { DEFAULT_SHORTCUT, validateShortcut, shortcutLabel, CosmicShortcut, entries };
