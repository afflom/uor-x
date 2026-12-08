#!/bin/sh
# Build the corpus runner: copy the Lean that `lexlean build` generates for
# the js package (with core) into this Lake project and compile it. LexLean
# runs through tools/lx.sh: the LexLean prism-code pins (tools/lexlean.sh), and
# the Lean toolchain it names, which lean-toolchain here repeats. JsLibrary.lean,
# the library objects by path, is written from LexLean's snapshot of Js.Library
# (app/host/model.mjs): each pf<i>Source body's path names pf<i>, the body
# lowered (frontend/library.mjs).
set -e
here=$(cd "$(dirname "$0")" && pwd)
js=$(cd "$here/../.." && pwd)
# The build's directory is the one its command result names: a build of sources built before reuses that directory as
# it was, so the directory written last need not be this build's.
d="$js/$(sh "$js/../tools/lx.sh" js build --diagnostic-format json | node -e '
const result = JSON.parse(require("fs").readFileSync(0, "utf8"));
if (!result.success) throw new Error("lexlean build: " + JSON.stringify(result.diagnostics));
process.stdout.write(result.artifacts[0]);')"
rm -rf "$here/UorXCore" "$here/UorXJs"
cp -r "$d/modules/UorXCore" "$d/modules/UorXJs" "$here/"
node --input-type=module - "$js/../app/host/model.mjs" > "$here/JsLibrary.lean" <<'JS'
const { definitionsOf, snapshot } = await import(process.argv[2]);
const SOURCE = "Source";
const entries = definitionsOf(snapshot("js"), ["Js.Library"]).filter((d) => d.name.endsWith(SOURCE)).map((d) =>
  `  (${JSON.stringify(d.body.fields.find((f) => f.field === "path").value.value)}, UorXJs.Js.Library.${d.name.slice(0, -SOURCE.length)})`);
console.log("-- Written by setup.sh from LexLean's snapshot of Js.Library: the library objects by path.\nimport UorXJs.Js.Library\nimport Std.Data.HashMap\n\n" +
  "def libraryTable : Std.HashMap String UorXCore.Syntax.Body := Std.HashMap.ofList [\n" + entries.join(",\n") + "]");
JS
cd "$here" && lake build
