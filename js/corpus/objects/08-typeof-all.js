function main() {
  return [typeof undefined, typeof null, typeof true, typeof 1, typeof (0 / 0), typeof "",
          typeof {}, typeof [], typeof function () {}, typeof main, typeof notDeclared,
          typeof new Object(), typeof typeof 1];
}
