function main() {
  var r = [];
  var k1 = {}, k2 = [];
  var wm = new WeakMap([[k1, "one"]]);
  wm.set(k2, "two");
  r.push(wm.get(k1), wm.get(k2), wm.has({}), wm.delete(k1), wm.has(k1), wm.get(k1));
  r.push(wm.get(1), wm.has("s"), wm.delete(null));
  try { wm.set(1, 2); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  var ws = new WeakSet();
  r.push(ws.add(k1) === ws, ws.has(k1), ws.has(k2), ws.delete(k1), ws.has(k1));
  try { ws.add("str"); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  try { Map(); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError, e.name); }
  try { Set(); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  try { new Map([1]); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  try { new Set(5); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  try { Map.prototype.get.call({}, 1); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  try { new Map().forEach(null); r.push("no throw"); } catch (e) { r.push(e instanceof TypeError); }
  r.push(new Map(null).size, new Set(undefined).size, Map.length, Set.name);
  return r;
}
