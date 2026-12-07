function fields(d) {
  return [d.getFullYear(), d.getMonth(), d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(), d.getTime(), d.getTimezoneOffset()].join(",");
}
function main() {
  var r = [];
  r.push(fields(new Date(0)));
  r.push(fields(new Date(2024, 0, 2, 3, 4, 5, 6)));
  r.push(fields(new Date(2024, 13, 35)));
  r.push(fields(new Date(99, 0)), fields(new Date(100, 0)), fields(new Date(-1, 0)));
  r.push(fields(new Date(1.7e12 + 0.9)), fields(new Date(-1)));
  r.push(new Date(8.64e15).getTime(), new Date(8.64e15 + 1).getTime(), new Date(-8.64e15).getUTCFullYear());
  r.push(new Date(NaN).getTime(), new Date(2020, NaN).getTime(), new Date(Infinity, 0).getTime());
  r.push(new Date(new Date(12345)).getTime(), new Date("2020-02-29").getTime(), new Date(true).getTime());
  r.push(Date.UTC(2020), Date.UTC(2020, 1, 29, 12), Date.UTC(5, 5, 5), Date.UTC(), Date.UTC(275760, 8, 13), Date.UTC(275760, 8, 13, 0, 0, 0, 1));
  r.push(new Date(2000, 0, 1).getYear(), new Date(1, 1).getUTCDay());
  return r;
}
