function sealedTag(c: any) { c.tag = 1; return c; }
function rename(c: any) {
  return class extends c { extra = "added"; };
}
@sealedTag
class X {
  v = 3;
}
@rename
@sealedTag
class Y {
  w = 4;
}
function main() {
  const y: any = new Y();
  return [(X as any).tag, new X().v, (Y as any).tag, y.w, y.extra];
}
