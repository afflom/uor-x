function main() {
  var grid = [];
  for (var r = 0; r < 3; r++) {
    grid.push([]);
    for (var c = 0; c < 3; c++) grid[r][c] = r * 3 + c;
  }
  var t = [[], [], []];
  for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) t[j][i] = grid[i][j];
  grid[1][1] = [9, 9];
  return [grid, t, grid[1][1][0], grid.length, grid[2].length];
}
