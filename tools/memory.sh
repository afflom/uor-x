#!/bin/sh
# The memory this machine has free now, in KiB (what `ulimit -v` takes): a LexLean or Lean run is held
# to it so a run that grows past the machine fails on its own instead of taking the container down.
awk '/^MemAvailable:/ { print $2 }' /proc/meminfo
