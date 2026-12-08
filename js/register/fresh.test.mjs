// The committed register is a fresh run: register/ecma262.json and REGISTER.md equal what gen.mjs
// generates now from the pinned sources (cached by SHA-256, so the test downloads nothing once warm).
//   npm run register:fresh
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { REGISTER_JSON, REGISTER_MD, generate, markdown, serialise } from "./gen.mjs";

test("the committed register equals a fresh run from the pinned spec", async () => {
  const register = await generate();
  assert.equal(await readFile(REGISTER_JSON, "utf8"), serialise(register), "register/ecma262.json is stale: run npm run register");
  assert.equal(await readFile(REGISTER_MD, "utf8"), markdown(register), "REGISTER.md is stale: run npm run register");
});
