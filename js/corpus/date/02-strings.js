function main() {
  var r = [];
  var ts = [0, 1704164645006, -1, 951782400000, -62198755200000, 8.64e15, -8.64e15, 253402300800000];
  for (var i = 0; i < ts.length; i++) {
    var d = new Date(ts[i]);
    r.push(d.toString(), d.toUTCString(), d.toISOString(), d.toDateString(), d.toTimeString(), d.toJSON());
    r.push(d.toLocaleString(), d.toLocaleDateString(), d.toLocaleTimeString());
  }
  var bad = new Date(NaN);
  r.push(bad.toString(), bad.toUTCString(), bad.toDateString(), bad.toJSON(), bad.toLocaleString());
  try { bad.toISOString(); r.push("no throw"); } catch (e) { r.push(e instanceof RangeError, e.name); }
  r.push(JSON.stringify({ when: new Date(86400000) }), Date.prototype.toGMTString === Date.prototype.toUTCString);
  return r;
}
