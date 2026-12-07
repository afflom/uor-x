#!/bin/sh
# Build uor-x's evaluator guest (app/guest) and put it at app/guest/evaluator.wasm: tools/guest.sh
# The toolchain is app/guest/rust-toolchain.toml's (prism-code's, rustc 1.97.1, wasm32-unknown-unknown), so the
# build is reproducible. app/host/program.mjs admits only the κ it pins (EVALUATOR.kappa); this prints the κ
# built, to compare or to pin after a change to app/guest.
#   tools/guest.sh profile   builds the profiling guest instead (feature `profile`, for app/host/profile.mjs)
#                            and prints its path; it is never pinned and stays out of the workspace.
set -e
G="$(cd "$(dirname "$0")/../app/guest" && pwd)"
T="${TMPDIR:-/tmp}/uor-x-guest-target"
BUILT="$T/wasm32-unknown-unknown/release/uor_x_evaluator_guest.wasm"
if [ "$1" = profile ]; then
  (cd "$G" && cargo build --release --features profile --target wasm32-unknown-unknown --target-dir "$T-profile")
  cp "$T-profile/wasm32-unknown-unknown/release/uor_x_evaluator_guest.wasm" "${TMPDIR:-/tmp}/uor-x-guest-profile.wasm"
  echo "${TMPDIR:-/tmp}/uor-x-guest-profile.wasm"
  exit 0
fi
(cd "$G" && cargo build --release --target wasm32-unknown-unknown --target-dir "$T")
cp "$BUILT" "$G/evaluator.wasm"
(cd "$G/../host" && node -e 'import("prism-code").then(({ kappa }) => console.log(kappa(require("fs").readFileSync(process.argv[1]))))' "$G/evaluator.wasm")
