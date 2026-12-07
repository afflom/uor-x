#!/usr/bin/env python3
"""Set each declaration's axiom policy to the set Lean observed, from LexLean's own verdict:

    python3 tools/axioms.py MEMBER_DIR DIAGNOSTICS.json

DIAGNOSTICS.json is `lexlean --diagnostic-format json verify`'s command result. Each LLV7005 diagnostic's
primary span is the declaration, in the file LexLean read, and its message names the observed set
("... observed [A, B]"). A policy is written where the declaration is authored: the member's
authoring/*.lex.src when there is one (tools/lexsrc.py writes src/ from it), else the src/*.lex.tex
LexLean read. Prints how many policies it set; exits 1 when there was none to set.
"""
import json, pathlib, sys

OBSERVED = "observed ["


def observed(message):
    """The axioms LexLean's LLV7005 message lists after `observed [`."""
    inside = message[message.rindex(OBSERVED) + len(OBSERVED):message.rindex("]")]
    return sorted(a.strip() for a in inside.split(",") if a.strip())


def authored(member, path):
    """Where the declaration LexLean read at `path` is authored."""
    read = member / path
    rel = read.relative_to(member / "src")
    source = member / "authoring" / rel.with_name(rel.name.replace(".lex.tex", ".lex.src"))
    return source if source.exists() else read


def with_policy(declaration, axioms):
    """`declaration` (as written, on one line or many) with the `axioms` field `axioms` (none: no field)."""
    many = "\n" in declaration
    field = ",\n  axioms: [" if many else ", axioms: ["
    at = declaration.find(field)
    if at >= 0:
        declaration = declaration[:at] + declaration[declaration.index("]", at) + 1:]
    close = declaration.rindex("\n}" if many else "}")
    return declaration[:close] + (field + ", ".join(axioms) + "]" if axioms else "") + declaration[close:]


def main(member, diagnostics):
    member = pathlib.Path(member)
    found = [d for d in json.load(open(diagnostics))["diagnostics"] if d["code"] == "LLV7005"]
    # Last declaration first in each file, so a span read from LexLean's bytes still holds when it is edited.
    for d in sorted(found, key=lambda d: (d["primary"]["path"], -d["primary"]["byte_start"])):
        span = d["primary"]
        read = (member / span["path"]).read_bytes()
        declaration = read[span["byte_start"]:span["byte_end"]].decode()
        source = authored(member, span["path"])
        text = source.read_text()
        if source.suffix == ".src":
            # The same declaration as authored: it opens with the same kind and name.
            start = text.index(declaration[:declaration.index(",")] + ",")
            end = text.index("\n}" if "\n" in declaration else "}", start) + len("\n}" if "\n" in declaration else "}")
        else:
            start = len(read[:span["byte_start"]].decode())
            end = start + len(declaration)
        source.write_text(text[:start] + with_policy(text[start:end], observed(d["message"])) + text[end:])
    print("set", len(found), "axiom policies")
    return 0 if found else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
