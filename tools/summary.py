#!/usr/bin/env python3
"""Summarise a `lexlean --diagnostic-format json` result: success, counts by code, and non-axiom messages."""
import json, sys
from collections import Counter
d = json.load(open(sys.argv[1]))
print("success:", d["success"], dict(Counter(x["code"] for x in d["diagnostics"])))
for x in d["diagnostics"]:
    if x["code"] != "LLV7005":
        print(x["code"], x["primary"]["path"], x["primary"]["line_start"], x["message"])
