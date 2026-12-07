function main() {
  var o = { inner: { deep: { value: 42 } }, list: [1, { x: 2 }] };
  o.inner.deep.value++;
  o.inner.other = { y: 3 };
  o.list[1].x = 20;
  var alias = o.inner;
  alias.deep = "replaced";
  return [o.inner.deep, o.inner.other.y, o.list[1].x, o];
}
