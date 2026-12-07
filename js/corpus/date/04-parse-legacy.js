function main() {
  var r = [];
  var strs = ["Tue Jan 02 2024 03:04:05 GMT+0000 (Coordinated Universal Time)", "Tue, 02 Jan 2024 03:04:05 GMT", "Jan 2, 2024", "2 January 2024 10:00 PM",
    "1/2/2024", "1/2/2024, 3:04:05 AM", "12/31/99", "12/31/49", "Dec 25, 1995 1:30 PM EST", "Mon, 25 Dec 1995 13:30:00 +0430", "2024/01/02 10:00",
    "Jan 1 2000 10:00:00 GMT+0530", "Jan 1 2000 (a (nested) comment) 10:00", "Jan 1 2000 12:00 AM", "Jan 1 2000 13:00 PM", "Jan 32 2000", "Feb 30 2001",
    "Thu, 01 Jan 1970 00:00:00 GMT-0500", "2000-01-01 PST", "noon", "Sat Sep 13 275760 00:00:00 GMT", "Fri Jan 01 -0001 00:00:00 GMT+0000", "1.5.2000", "Jan-1-2000"];
  for (var i = 0; i < strs.length; i++) r.push(Date.parse(strs[i]));
  var d = new Date(1704164645006);
  r.push(Date.parse(d.toString()) === Math.floor(d.getTime() / 1000) * 1000, Date.parse(d.toUTCString()) === Math.floor(d.getTime() / 1000) * 1000, Date.parse(d.toISOString()) === d.getTime());
  return r;
}
