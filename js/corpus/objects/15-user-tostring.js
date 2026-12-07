function main() {
  var o = { toString: function () { return "custom"; } };
  return ["" + o];
}
