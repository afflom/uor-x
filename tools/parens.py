#!/usr/bin/env python3
"""Report each `body:`/`statement:` line of a .lex.src whose parentheses do not balance."""
import sys, re
for path in sys.argv[1:]:
    text = open(path).read()
    for m in re.finditer(r'^  (name): (\w+),', text, re.M):
        pass
    blocks = re.split(r'\n\n', text)
    for b in blocks:
        name = re.search(r'name: (\w+)', b)
        s = re.sub(r'b"((?:[^"\\]|\\.)*)"', 'B', b)
        for key in ("body:", "statement:"):
            i = s.find(key)
            if i < 0: continue
            depth, j, seen = 0, i + len(key), False
            end = None
            while j < len(s):
                c = s[j]
                if c == '(': depth += 1; seen = True
                elif c == ')': depth -= 1
                if seen and depth == 0: end = j; break
                if depth < 0: break
                j += 1
            tail = s[end+1:end+3] if end else ''
            if end is None or not (tail.startswith(',') or tail.startswith('\n')):
                print(path, name.group(1) if name else '?', key, 'unbalanced depth', depth, repr(tail))
