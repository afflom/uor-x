function main() {
  var r = [];
  var d = new Date(Date.UTC(2024, 0, 31, 12, 30, 45, 500));
  r.push(d.setMonth(1), d.getDate(), d.getMonth());
  r.push(d.setDate(0), d.toISOString());
  r.push(d.setFullYear(2023, 11, 31), d.toISOString());
  r.push(d.setHours(25), d.toISOString());
  r.push(d.setMinutes(-1, 70, 1500), d.toISOString());
  r.push(d.setSeconds(0, 0), d.setMilliseconds(999), d.toISOString());
  r.push(d.setUTCHours(0, 0, 0, 0), d.setUTCDate(15), d.setUTCMonth(5, 1), d.setUTCFullYear(1999), d.toISOString());
  r.push(d.setTime(86400000.9), d.getTime(), d.setTime(8.64e15 + 1), d.getTime());
  r.push(d.setHours(1), d.setFullYear(2000), d.toISOString());
  var e = new Date(0);
  r.push(e.setHours(1, undefined), e.getTime());
  var y = new Date(0);
  r.push(y.setYear(99), y.getFullYear(), y.setYear(2005), y.getFullYear());
  r.push(new Date(0).setMonth(1e8), new Date(0).setFullYear(1e6 + 1), new Date(0).setDate(Infinity));
  return r;
}
