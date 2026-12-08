import { bump } from "./counter";

export function record(what: string) {
  bump("right:" + what);
}
