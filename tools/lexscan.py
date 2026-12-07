"""Reading LexLean source text by its structure: string literals, words, declarations and fields.

uor-x's tools use no regular expressions (Alex, 7 Dec 2026). A LexLean module is read the way LexLean writes
it: a string literal runs from a quote to the next quote that no backslash escapes, a word is an identifier
with `::` or `.` between its parts, and a top-level declaration is a line that begins with its kind and `{`
and runs to the brace that closes it.
"""
import string

IDENT_START = set(string.ascii_letters + "_")
IDENT = IDENT_START | set(string.digits + "'")
KINDS = ("definition", "inductive", "structure", "theorem")


def string_end(text, i):
    """The index just past the string literal that opens with the quote at `i`."""
    i += 1
    while text[i] != '"':
        i += 2 if text[i] == "\\" else 1
    return i + 1


def segments(text):
    """`text` as (is_string, piece) pairs, in order: every string literal is one piece of its own."""
    out, at, i = [], 0, 0
    while i < len(text):
        if text[i] == '"':
            if at < i:
                out.append((False, text[at:i]))
            end = string_end(text, i)
            out.append((True, text[i:end]))
            at = i = end
        else:
            i += 1
    if at < len(text):
        out.append((False, text[at:]))
    return out


def strings(text):
    """Every string literal of `text`, quotes included."""
    return [piece for quoted, piece in segments(text) if quoted]


def code(text):
    """`text` without its string literals."""
    return "".join(piece for quoted, piece in segments(text) if not quoted)


def ident_end(text, i):
    while i < len(text) and text[i] in IDENT:
        i += 1
    return i


def word_end(text, i):
    """The end of the qualified word starting at `i`: identifiers joined by `::` or `.`."""
    i = ident_end(text, i)
    while True:
        for joint in ("::", "."):
            if text.startswith(joint, i) and i + len(joint) < len(text) and text[i + len(joint)] in IDENT_START:
                i = ident_end(text, i + len(joint))
                break
        else:
            return i


def words(text):
    """The qualified words of `text`'s code, in order, with their start offsets: (start, word)."""
    out, i = [], 0
    while i < len(text):
        c = text[i]
        if c == '"':
            i = string_end(text, i)
        elif c in IDENT_START and (i == 0 or text[i - 1] not in IDENT):
            end = word_end(text, i)
            out.append((i, text[i:end]))
            i = end
        else:
            i += 1
    return out


def is_word(text):
    return bool(text) and text[0] in IDENT_START and word_end(text, 0) == len(text)


def after(text, key, start=0):
    """The identifier that follows the first `key` in `text` (from `start`), or None."""
    i = text.find(key, start)
    if i < 0:
        return None
    i += len(key)
    return text[i:ident_end(text, i)] or None


def block_end(text, start):
    """The index just past the brace that closes the first `{` at or after `start`, strings skipped."""
    depth, i = 0, text.index("{", start)
    while True:
        c = text[i]
        if c == '"':
            i = string_end(text, i)
            continue
        depth += c == "{"
        depth -= c == "}"
        i += 1
        if depth == 0:
            return i


def declaration_starts(text):
    """(offset, kind) of each line that opens a top-level declaration."""
    out, i = [], 0
    while i < len(text):
        for kind in KINDS:
            if text.startswith(kind + "{", i):
                out.append((i, kind))
                break
        nl = text.find("\n", i)
        if nl < 0:
            break
        i = nl + 1
    return out


def declarations(text):
    """The module's text as (head, [(kind, name, block)], tail), split at its top-level declarations. A
    block runs from its kind to its closing brace and the newline after it."""
    found, at, head = [], 0, None
    for start, kind in declaration_starts(text):
        if start < at:
            continue
        if head is None:
            head = text[:start]
        end = block_end(text, start)
        if text[end:end + 1] == "\n":
            end += 1
        block = text[start:end]
        found.append((kind, after(block, "name: "), block))
        at = end
    if head is None:
        return text, [], ""
    return head, found, text[at:]


def imports(text):
    """The modules a LexLean file imports, in order (`\\importmodule{M}`)."""
    out, key, i = [], "\\importmodule{", 0
    while True:
        i = text.find(key, i)
        if i < 0:
            return out
        end = text.index("}", i)
        out.append(text[i + len(key):end])
        i = end


def without_field(block, key):
    """`block` without its `key: [...]` field (written `,\\n  key: [...]` or `, key: [...]`)."""
    for lead in (",\n  ", ", "):
        i = block.find(lead + key + ": [")
        if i >= 0:
            return block[:i] + block[block.index("]", i) + 1:]
    return block


def number_after(text, key):
    """The decimal number that follows `key` in `text`, or None."""
    i = text.find(key)
    if i < 0:
        return None
    i += len(key)
    end = i
    while end < len(text) and text[end].isdigit():
        end += 1
    return int(text[i:end]) if end > i else None


def split_top(s):
    """`s` split at the commas outside any bracket, each part stripped."""
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch in "([{":
            depth += 1
        if ch in ")]}":
            depth -= 1
        if ch == "," and depth == 0:
            out.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur.strip())
    return out


def bracketed(text, i):
    """The text inside the bracket that opens at `i`, up to the one that closes it."""
    depth, j = 0, i
    while True:
        depth += text[j] in "([{"
        depth -= text[j] in ")]}"
        j += 1
        if depth == 0:
            return text[i + 1:j - 1]


def types(text):
    """Each inductive and structure of a module: (kind, name, items). An inductive's items are its
    constructors, (name, [field type, ...]); a structure's are its fields, (name, type)."""
    out = []
    for kind, name, block in declarations(text)[1]:
        if kind not in ("inductive", "structure"):
            continue
        key = "\n  constructors: [" if kind == "inductive" else "\n  fields: ["
        listed = bracketed(block, block.index(key) + len(key) - 1)
        items = []
        for item in split_top(listed):
            parts = dict(p.split(": ", 1) for p in split_top(item.strip()[1:-1]))
            if kind == "inductive":
                items.append((parts["name"], split_top(parts["fields"].strip()[1:-1])))
            else:
                items.append((parts["name"], parts["type"].strip()))
        out.append((kind, name, items))
    return out


def names_in(text):
    """Every identifier in `text`, qualified words taken apart."""
    out = set()
    for _, word in words(text):
        for part in word.replace("::", ".").split("."):
            out.add(part)
    return out


def wrapped(t):
    """("List" or "Option", element type) for `(List T)` or `(Option T)`, else None."""
    t = t.strip()
    for kind in ("List", "Option"):
        if t.startswith("(" + kind + " ") and t.endswith(")") and bracketed(t, 0) == t[1:-1]:
            return kind, t[len(kind) + 2:-1].strip()
    return None


def pair(t):
    """(left, right) for a product type `(A * B)`, split at its top-level `*`, else None."""
    t = t.strip()
    if not (t.startswith("(") and t.endswith(")") and bracketed(t, 0) == t[1:-1]):
        return None
    inner, depth = t[1:-1], 0
    for i, ch in enumerate(inner):
        depth += ch in "([{"
        depth -= ch in ")]}"
        if depth == 0 and inner.startswith(" * ", i):
            return inner[:i].strip(), inner[i + 3:].strip()
    return None


def called(text, prefix, follow=""):
    """The names starting with `prefix` that `text` calls: `(name` followed by `follow`."""
    out, i = set(), 0
    while True:
        i = text.find("(" + prefix, i)
        if i < 0:
            return out
        end = ident_end(text, i + 1)
        if text.startswith(follow, end):
            out.add(text[i + 1:end])
        i = end


def first_quoted(text, quote):
    """The text between the first pair of `quote` characters, or None."""
    i = text.find(quote)
    if i < 0:
        return None
    j = text.find(quote, i + 1)
    return text[i + 1:j] if j >= 0 else None


def listed(text, key):
    """The comma-separated items of the `[...]` that follows `key`, or None when `key` is absent."""
    i = text.find(key)
    if i < 0:
        return None
    i = text.index("[", i + len(key) - 1)
    return [a.strip() for a in text[i + 1:text.index("]", i)].replace("\n", " ").split(",") if a.strip()]


def setting(text, field, value):
    """A TOML text with every `field = <number>` line set to `value`; and how many lines it set."""
    lines, n = text.split("\n"), 0
    for i, line in enumerate(lines):
        key, eq, number = line.partition(" = ")
        if eq and key == field and number.isdigit():
            lines[i] = f"{field} = {value}"
            n += 1
    return "\n".join(lines), n


def without_table(text, table):
    """A TOML text without the table `[table]`: its header line and every line up to the next header."""
    out, skipping = [], False
    for line in text.split("\n"):
        if line.startswith("["):
            skipping = line == f"[{table}]"
        if not skipping:
            out.append(line)
    return "\n".join(out)
