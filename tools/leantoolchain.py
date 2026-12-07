#!/usr/bin/env python3
"""Where the Lean of a member's toolchain is."""
import os, pathlib


def lean_of(member):
    """The `lean` of the toolchain MEMBER's lean-toolchain names, as elan installs it."""
    name = (pathlib.Path(member) / "lean-toolchain").read_text().strip()
    return os.path.expanduser("~/.elan/toolchains/" + name.replace("/", "--").replace(":", "---") + "/bin/lean")
