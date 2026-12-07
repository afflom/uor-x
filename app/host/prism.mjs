// prism-code's builder and evaluator modules, from the package app/host/package.json pins. They are not among its
// exports, so they are read from the package's own files, as Verdant Engine vendors prism-code's runtime.
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PACKAGE = dirname(dirname(fileURLToPath(import.meta.resolve("prism-code"))));
export const journey = (file) => import(pathToFileURL(join(PACKAGE, "src", "journey", file)).href);
