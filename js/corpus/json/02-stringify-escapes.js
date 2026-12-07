function main() {
  var r = [];
  r.push(JSON.stringify("quote \" backslash \\ slash /"));
  r.push(JSON.stringify("\b\f\n\r\t\u0000\u0001\u001f\u007f"));
  var ls = JSON.stringify("\u2028\u2029");
  r.push(ls.length, ls.charCodeAt(1), ls.charCodeAt(2));
  r.push(JSON.stringify("lone \ud800 and \udfff"));
  r.push(JSON.stringify("pair \ud83d\ude00 reversed \ude00\ud83d"));
  r.push(JSON.stringify({ "key\nwith\"stuff": 1 }));
  r.push(JSON.stringify("\ud800").length, JSON.stringify("\ud83d\ude00").length);
  return r;
}
