function find(arr, x) {
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] === x) return i;
  }
  return -1;
}
function noReturn() { var a = 1; a++; }
function bareReturn() { return; }
function main() {
  return [find([4, 5, 6], 5), find([4, 5, 6], 7), find([], 1), noReturn(), bareReturn()];
}
