// required by main, left and right: one instance, its body run once
const entries: string[] = [];
export let loads = 0;
loads++;

export function bump(entry: string) {
  entries.push(entry);
}
export function count() {
  return entries.length;
}
export function log() {
  return entries.join(",");
}
