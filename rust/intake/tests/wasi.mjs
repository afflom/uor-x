#!/usr/bin/env node
// Run a wasm32-wasip1 program (a test executable or a binary cargo built) under node's WASI with a lanes request's
// inputs: the oracle tests/packages.rs compares a package's width-1 run with.
//
//   node rust/intake/tests/wasi.mjs MODULE.wasm REQUEST.json LANES_HOST_DIR [ARG...]
//
// REQUEST is tests/lanes.mjs's (`args`, `env`, `clock`, `seed`); each ARG follows the request's arguments (libtest's
// options). The program's stdout and stderr are this process's, and its exit status is this process's.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [modulePath, requestPath, hostDir, ...extra] = process.argv.slice(2);
const lanes = resolve(hostDir || new URL("../../../app/host/lanes", import.meta.url).pathname);
const { runWasi } = await import(pathToFileURL(`${lanes}/wasi.mjs`).href);

const given = JSON.parse(readFileSync(requestPath, "utf8"));
const text = new TextEncoder();
const request = {
  args: [...(given.args ?? []), ...extra],
  env: given.env ?? [],
  clock: Object.fromEntries(Object.entries(given.clock ?? {}).map(([k, v]) => [k, BigInt(v)])),
  seed: text.encode(given.seed ?? ""),
};
const module = await WebAssembly.compile(readFileSync(modulePath));
process.exitCode = await runWasi(module, request);
