#!/usr/bin/env python3
"""Compile a LexLean build's generated Lean modules to .olean files, for evaluating them with #eval.

    python3 tools/lean-compile.py MEMBER OUT_DIR [MODULE ...]

Takes the newest build of MEMBER (MEMBER/.lexlean/build/<id>/modules), compiles the
named modules and their imports in dependency order with the pinned `lean`, and
leaves OUT_DIR/oleans ready for `LEAN_PATH=OUT_DIR/oleans lean file.lean`.
"""
import os, sys, glob, subprocess, pathlib
member, out, *wanted = sys.argv[1:]
ws = pathlib.Path(__file__).resolve().parent.parent
builds = sorted(glob.glob(str(ws / member / ".lexlean/build/*/modules")), key=os.path.getmtime)
mods = pathlib.Path(builds[-1])
oleans = pathlib.Path(out) / "oleans"
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from leantoolchain import lean_of  # noqa: E402
LEAN = lean_of(ws / member)
env = dict(os.environ, LEAN_PATH=str(oleans))
rt = oleans / "LexLeanRuntime/Portable.olean.server"
if not rt.exists():
    # The runtime module LexLean generates (copied from a verify's lean-src into tools/lean-runtime).
    rt.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([LEAN, "--root=" + str(ws / "tools/lean-runtime"), "-o", str(oleans / "LexLeanRuntime/Portable.olean"), "LexLeanRuntime/Portable.lean"], env=env, cwd=ws / "tools/lean-runtime", check=True)
def path(m): return mods / (m.replace(".", "/") + ".lean")
def imports(m):
    """The modules a generated Lean module imports: its `import M` and `public import M` lines."""
    found = []
    for line in path(m).read_text().split("\n"):
        for lead in ("import ", "public import "):
            if line.startswith(lead) and line[len(lead):].split():
                found.append(line[len(lead):].split()[0])
    return [i for i in found if i not in ("Init",) and not i.startswith("LexLeanRuntime")]
done, order = set(), []
def visit(m):
    if m in done: return
    done.add(m)
    for i in imports(m): visit(i)
    order.append(m)
for m in wanted or [str(p.relative_to(mods))[:-5].replace("/", ".") for p in mods.rglob("*.lean")]: visit(m)
failed = []
for m in order:
    target = oleans / (m.replace(".", "/") + ".olean")
    if target.exists() and target.stat().st_mtime > path(m).stat().st_mtime: continue
    target.parent.mkdir(parents=True, exist_ok=True)
    print("lean", m, flush=True)
    r = subprocess.run([LEAN, "--root=" + str(mods), "-o", str(target), "-i", str(target)[:-5] + "ilean", str(path(m))], cwd=mods, env=env, capture_output=True, text=True)
    if r.returncode:
        print(r.stdout, r.stderr)
        if not os.environ.get("KEEP_GOING"): sys.exit(1)
        failed.append(m)
print("compiled", len(order), "failed", failed)
sys.exit(1 if failed else 0)
