function main() {
  var o = {};
  o.z = 1;
  o["10"] = 2;
  o.a = 3;
  o["2"] = 4;
  o["-1"] = 5;
  o["01"] = 6;
  o[1] = 7;
  o["4294967295"] = 8;
  o["4294967294"] = 9;
  delete o.z;
  o.z = 10;
  return Object.keys(o);
}
