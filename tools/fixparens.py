#!/usr/bin/env python3
"""fixparens.py FILE NAME DELTA: add (DELTA>0) or drop (DELTA<0) closing parens at the end of NAME's body."""
import sys
path, name, delta = sys.argv[1], sys.argv[2], int(sys.argv[3])
t = open(path).read()
i = t.index(f"name: {name},")
j = t.index("body:", i)
ends = [x for x in (t.find(",\n  recursive_argument", j), t.find(",\n  axioms", j), t.find("\n}", j)) if x > 0]
k = min(ends)
seg = t[j:k]
seg = seg + ")" * delta if delta > 0 else seg[:delta]
open(path, "w").write(t[:j] + seg + t[k:])
