import { sum } from "../math";

export function shout(word: string): string {
  return word.toUpperCase() + "!" + sum([word.length]);
}
