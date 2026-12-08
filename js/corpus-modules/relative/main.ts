import { sum, scale } from "./lib/math";
import { shout } from "./lib/text/shout";

export function main() {
  return [sum([1, 2, 3]), scale(4, 2.5), shout("modules")];
}
