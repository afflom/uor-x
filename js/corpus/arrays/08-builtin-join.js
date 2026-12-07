function main() {
  return [[1, 2, 3].join(), [1, 2, 3].join("-"), [].join(), [null, undefined, 0].join(","),
          ["a"].join("xx"), [[1, 2], [3]].join(";"), [-0, 1 / 0].join(" ")];
}
