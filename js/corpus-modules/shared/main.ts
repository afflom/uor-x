import { record as fromLeft } from "./left";
import { record as fromRight } from "./right";
import * as counter from "./counter";

export function main() {
  fromLeft("x");
  fromRight("y");
  fromLeft("z");
  return [counter.count(), counter.log(), counter.loads];
}
