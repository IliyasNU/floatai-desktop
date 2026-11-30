/** Global shortcut strings in Electron accelerator form, for example "Control+Alt+S". */

const MODIFIERS = new Map<string, string>([
  ['control', 'Control'],
  ['ctrl', 'Control'],
  ['alt', 'Alt'],
  ['shift', 'Shift'],
  ['super', 'Super'],
  ['win', 'Super'],
  ['meta', 'Super'],
]);

const NAMED_KEYS = [
  'Space', 'Tab', 'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'Up', 'Down', 'Left', 'Right',
  'Plus', 'Backspace', 'PrintScreen',
];
const PUNCTUATION = [',', '.', '/', ';', "'", '[', ']', '\\', '-', '=', '`'];

const ORDER = ['Control', 'Alt', 'Shift', 'Super'];

function normalizeKey(k: string): string | null {
  if (/^[a-z0-9]$/i.test(k)) return k.toUpperCase();
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(k)) return k.toUpperCase();
  const named = NAMED_KEYS.find((n) => n.toLowerCase() === k.toLowerCase());
  if (named) return named;
  if (PUNCTUATION.includes(k)) return k;
  return null;
}

/** Returns the canonical form, or null when the string is not a usable global shortcut. */
export function normalizeAccelerator(input: string): string | null {
  const parts = input.split('+').map((p) => p.trim()).filter(Boolean);
  if (input.trim().endsWith('++')) parts.push('Plus');
  if (parts.length < 2 || parts.length > 4) return null;
  const mods = new Set<string>();
  for (const p of parts.slice(0, -1)) {
    const m = MODIFIERS.get(p.toLowerCase());
    if (!m || mods.has(m)) return null;
    mods.add(m);
  }
  const key = normalizeKey(parts[parts.length - 1]!);
  if (!key) return null;
  const fkey = /^F\d+$/.test(key);
  // Shift alone with a printable key would block normal typing of capital letters and symbols.
  if (!fkey && !mods.has('Control') && !mods.has('Alt') && !mods.has('Super')) return null;
  // Ctrl+Alt+Delete and similar are reserved by Windows; Ctrl+C/V/X/Z/A are too common to take over.
  if (mods.size === 1 && mods.has('Control') && ['C', 'V', 'X', 'Z', 'A', 'Y', 'S'].includes(key)) return null;
  if (mods.has('Control') && mods.has('Alt') && key === 'Delete') return null;
  return [...ORDER.filter((m) => mods.has(m)), key].join('+');
}

export function isValidAccelerator(input: string): boolean {
  return normalizeAccelerator(input) === input;
}

/** Builds an accelerator from a keydown event in the settings window. Returns null while only modifiers are held. */
export function acceleratorFromKey(e: { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) key = e.code;
  else {
    const map: Record<string, string> = {
      Space: 'Space', Tab: 'Tab', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Backspace: 'Backspace', Comma: ',', Period: '.',
      Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`',
    };
    key = map[e.code] ?? null;
  }
  if (!key) return null;
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  return normalizeAccelerator([...mods, key].join('+'));
}

/** Shortcuts that are set twice in FloatAI itself. */
export function duplicateHotkeys(map: Record<string, string>): string[] {
  const seen = new Map<string, string>();
  const dup: string[] = [];
  for (const [name, acc] of Object.entries(map)) {
    if (!acc) continue;
    const prev = seen.get(acc);
    if (prev) dup.push(name);
    else seen.set(acc, name);
  }
  return dup;
}
