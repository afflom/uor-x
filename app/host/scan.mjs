// Reading LexLean text by its structure, with no regular expressions (Alex, 7 Dec 2026): a string literal
// runs from a quote to the next quote no backslash escapes, an identifier is letters, digits, `_` and `'`,
// and a declaration is a line that begins with its kind and `{`. tools/lexscan.py reads the same way.

const isIdentStart = (c) => c === "_" || (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
export const isIdent = (c) => isIdentStart(c) || (c >= "0" && c <= "9") || c === "'";

/** The index just past the string literal that opens with the quote at `i`. */
export function stringEnd(text, i) {
  let j = i + 1;
  while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
  return j + 1;
}

/** Every string literal of `text`, quotes included, with where it starts: [{ start, end, literal }]. */
export function literals(text) {
  const out = [];
  for (let i = 0; i < text.length; ) {
    if (text[i] === '"') {
      const end = stringEnd(text, i);
      out.push({ start: i, end, literal: text.slice(i, end) });
      i = end;
    } else i += 1;
  }
  return out;
}

/** The end of the identifier that starts at `i`. */
export function identEnd(text, i) {
  let j = i;
  while (j < text.length && isIdent(text[j])) j += 1;
  return j;
}

/** The string literal that follows `key` in `text` (from `from`), quotes included, and where it ends; or null. */
export function literalAfter(text, key, from = 0) {
  const at = text.indexOf(key, from);
  if (at < 0 || text[at + key.length] !== '"') return null;
  const end = stringEnd(text, at + key.length);
  return { literal: text.slice(at + key.length, end), end };
}

/** The bytes a hex string spells, two digits each. */
export const hexBytes = (hex) => Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));
