# holo-template

prism-code 0.11.14's own project files, kept verbatim so a uor-x root's project is checked under the
target's declared limits instead of numbers of ours:

- `lexlean.toml`, `prismpm.toml`, `lean-toolchain`: from the package's `templates/text-request/`. `tools/closure.py`
  copies their `[limits]` tables and the toolchain into each root's project.
- `template.lexlean.lock`: the lock prism-code's canonical template ships (LexLean's hashes of its
  embedded packages); `tools/closure.py` seeds each root's project with it.

Replace all three together when app/host/package.json moves to another prism-code.
