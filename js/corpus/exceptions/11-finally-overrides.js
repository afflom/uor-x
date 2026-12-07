function a() { try { return "try"; } finally { return "finally"; } }
function b() { try { throw new Error("x"); } finally { return "swallowed"; } }
function c() { var i = 0; while (true) { try { i++; if (i < 3) continue; return i; } finally { if (i === 3) break; } } return "broke" + i; }
function d() { var log = []; for (var i = 0; i < 3; i++) { try { if (i === 1) break; log.push("t" + i); } finally { log.push("f" + i); } } return log.join(","); }
function e() { var x = 1; try { return x; } finally { x = 2; } }
function f() { var o = { v: 1 }; try { return o; } finally { o.v = 2; } }
function g() { try { try { return "inner"; } finally { throw "fin-throw"; } } catch (z) { return "caught " + z; } }
function h() { lbl: try { return "ret"; } finally { break lbl; } return "after-label"; }
function main() { return [a(), b(), c(), d(), e(), f().v, g(), h()]; }
