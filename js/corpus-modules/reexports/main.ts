import * as shapes from "./shapes";
import area, { Square, circle as round } from "./shapes";

export function main() {
  const sq = new Square(3);
  return [Object.keys(shapes).sort(), area(sq), round(1) > 3, shapes.PI_ISH, sq instanceof shapes.Square];
}
