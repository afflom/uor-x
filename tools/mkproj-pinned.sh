#!/bin/sh
# mkproj.sh DIR NAME PREFIX "entrypoints" [source-package-toml]
d=$1; cat > $d/lexlean.toml <<EOT
spec = "lexlean/project/1"
name = "$2"
language = "1.2"
module_prefix = "$3"
source_roots = ["src"]
entrypoints = [$4]
build_root = ".lexlean"
lockfile = "lexlean.lock"
lean_workspace = "."
lean_toolchain = "leanprover/lean4:v4.32.1"

[[lexicon_source]]
package = "lexlean.std.nat"
kind = "builtin"
$5
[limits]
max_file_bytes = 33554432
max_total_source_bytes = 134217728
max_primitive_atoms = 8000000
max_token_lattice_edges = 16000000
max_parse_states = 16000000
max_ir_nodes = 8000000
max_scope_depth = 1024
max_import_depth = 128
max_diagnostics = 256
max_child_output_bytes = 16777216
child_timeout_ms = 1800000
EOT
echo "leanprover/lean4:v4.32.1" > $d/lean-toolchain
printf 'name = "%s"\nversion = "0.1.0"\ndefaultTargets = ["%s"]\n\n[[lean_lib]]\nname = "%s"\n' $3 $3 $3 > $d/lakefile.toml
printf '{"version":"1.2.0","packagesDir":".lake/packages","packages":[],"name":"%s","lakeDir":".lake","fixedToolchain":false}\n' $3 > $d/lake-manifest.json
