namespace Geometry {
  export const unit = 1;
  export function area(w: number, h: number) { return w * h; }
  const hidden = 99;
  export function useHidden() { return hidden; }
  export namespace Shapes {
    export function square(s: number) { return area(s, s) + unit; }
  }
}
namespace Geometry {
  export function perimeter(w: number, h: number) { return 2 * (w + h); }
}
namespace A.B.C { export const deep = "abc"; }
function main() {
  return [Geometry.area(2, 3), Geometry.Shapes.square(4), Geometry.perimeter(2, 3), Geometry.useHidden(),
          (Geometry as any).hidden, A.B.C.deep, Object.keys(Geometry)];
}
