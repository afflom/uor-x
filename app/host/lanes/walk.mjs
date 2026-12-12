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
  const out = [];
  const stack = [root];
  while (stack.length) {
    const item = stack.pop();
    if (item instanceof Text) {
      out.push(item.text);
      continue;
    }
    const v = leaf(item);
    if (Array.isArray(v)) {
      stack.push(new Text("]"));
      for (let i = v.length - 1; i >= 0; i--) {
        stack.push(v[i]);
        if (i > 0) stack.push(new Text(","));
      }
      out.push("[");
    } else if (v && typeof v === "object") {
      const keys = Object.keys(v).sort();
      stack.push(new Text("}"));
      for (let i = keys.length - 1; i >= 0; i--) {
        stack.push(v[keys[i]]);
        stack.push(new Text(`${i > 0 ? "," : ""}${JSON.stringify(keys[i])}:`));
      }
      out.push("{");
    } else out.push(`${JSON.stringify(v)}`);
  }
  return out.join("");
}
