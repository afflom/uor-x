#!/bin/sh
# Build uor-x's evaluator guest (app/guest) and put it at app/guest/evaluator.wasm: tools/guest.sh
# The toolchain and target are app/guest/rust-toolchain.toml's and .cargo/config.toml's (prism-code's), and the
# formats' constants app/guest/build.rs makes from app/guest/format.json (with Cargo.lock's serde_json) are a
# function of that file alone, so the build is reproducible. app/host/program.mjs admits only the κ it pins (EVALUATOR.kappa); this prints the κ
# built, to compare or to pin after a change to app/guest.
# The guest's Rust stack is one WebAssembly page (app/host/link.mjs PAGE, the unit memory grows by): the machine
# keeps its own stacks in the heap and drops values from a worklist, so no Rust call nests with a model's depth.
#   tools/guest.sh profile   builds the profiling guest instead (feature `profile`, for app/host/profile.mjs)
#                            and prints its path; it is never pinned and stays out of the workspace.
set -e
G="$(cd "$(dirname "$0")/../app/guest" && pwd)"
H="$G/../host"
T="${TMPDIR:-/tmp}/uor-x-guest-target"
PAGE=$(cd "$H" && node --input-type=module -e 'console.log((await import("./link.mjs")).PAGE)')
# Build the guest's cdylib into target dir $1 (more cargo flags after it) and print the path cargo reports for it.
build() {
  dir=$1; shift
  (cd "$G" && cargo rustc --release --lib --target-dir "$dir" --message-format=json-render-diagnostics "$@" -- -C "link-arg=-zstack-size=$PAGE") |
    node -e 'const lines = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean).map(JSON.parse);
      const built = lines.filter((m) => m.reason === "compiler-artifact" && m.target.kind.includes("cdylib")).flatMap((m) => m.filenames);
      if (built.length !== 1) throw new Error(`cargo built ${built.length} guest modules`); console.log(built[0])'
}
if [ "$1" = profile ]; then
  out="${TMPDIR:-/tmp}/uor-x-guest-profile.wasm"
  cp "$(build "$T-profile" --features profile)" "$out"
  echo "$out"
  exit 0
fi
cp "$(build "$T")" "$G/evaluator.wasm"
(cd "$H" && node -e 'import("prism-code").then(({ kappa }) => console.log(kappa(require("fs").readFileSync(process.argv[1]))))' "$G/evaluator.wasm")
