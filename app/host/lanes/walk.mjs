// Walking trees of any depth: rules, kernels and their JSON forms nest as deep as the program they came from, so no
// walk here recurses on the host's call stack. Each keeps its own stack in memory instead.

/**
 * Fold a tree bottom-up. `step(node)` answers `{ value }` for a leaf, or `{ parts, make }`: `parts` are the children,
 * folded first in order, and `make(results)` builds the node's value from theirs.
 */
export function fold(root, step) {
  const stack = [{ node: root }];
  const results = [];
  while (stack.length) {
    const frame = stack.pop();
    if (frame.make) {
      const done = results.splice(results.length - frame.count, frame.count);
      results.push(frame.make(done));
      continue;
    }
    const s = step(frame.node);
    if (!s.parts) {
      results.push(s.value);
      continue;
    }
    stack.push({ make: s.make, count: s.parts.length });
    for (let i = s.parts.length - 1; i >= 0; i--) stack.push({ node: s.parts[i] });
  }
  return results[0];
}

// A piece of output text, told apart from the values still to write.
class Text {
  constructor(text) {
    this.text = text;
  }
}

/**
 * Canonical JSON (keys sorted, no spaces), the same bytes as prism-code's `canonicalJson`, written in one pass with
 * its own stack. `leaf(value)` may answer a replacement for a value before it is written (a bigint as its own form).
 */
export function canonicalText(root, leaf = (v) => v) {
  return [...canonicalPieces(root, leaf)].join("");
}

/** canonicalText's text as pieces, in order (each a short string), so a text of any size is never one string. */
export function* canonicalPieces(root, leaf = (v) => v) {
  const stack = [root];
  while (stack.length) {
    const item = stack.pop();
    if (item instanceof Text) {
      yield item.text;
      continue;
    }
    const v = leaf(item);
    if (Array.isArray(v)) {
      stack.push(new Text("]"));
      for (let i = v.length - 1; i >= 0; i--) {
        stack.push(v[i]);
        if (i > 0) stack.push(new Text(","));
      }
      yield "[";
    } else if (v && typeof v === "object") {
      const keys = Object.keys(v).sort();
      stack.push(new Text("}"));
      for (let i = keys.length - 1; i >= 0; i--) {
        stack.push(v[keys[i]]);
        stack.push(new Text(`${i > 0 ? "," : ""}${JSON.stringify(keys[i])}:`));
      }
      yield "{";
    } else yield `${JSON.stringify(v)}`;
  }
}

// The characters of text a chunk gathers before it is encoded: enough that a chunk's own cost (one encoding, one
// buffer) is small beside its text's.
const CHUNK_CHARACTERS = 1 << 16;
const encoder = new TextEncoder();

/** canonicalText's UTF-8 bytes as chunks (Uint8Arrays), in order: the text of any size, never as one string. */
export function* canonicalChunks(root, leaf = (v) => v) {
  let pending = [];
  let characters = 0;
  for (const piece of canonicalPieces(root, leaf)) {
    pending.push(piece);
    characters += piece.length;
    if (characters < CHUNK_CHARACTERS) continue;
    yield encoder.encode(pending.join(""));
    pending = [];
    characters = 0;
  }
  if (pending.length) yield encoder.encode(pending.join(""));
}
