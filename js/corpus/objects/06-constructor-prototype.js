function Point(x, y) {
  this.x = x;
  this.y = y;
}
Point.prototype.norm1 = function () { return (this.x < 0 ? -this.x : this.x) + (this.y < 0 ? -this.y : this.y); };
Point.prototype.add = function (p) { return new Point(this.x + p.x, this.y + p.y); };
Point.prototype.kind = "point";
function main() {
  var p = new Point(1, -2);
  var q = p.add(new Point(3, 4));
  q.kind = "own";
  return [q.x, q.y, q.norm1(), p.kind, q.kind, p.constructor === Point, Object.keys(q), Object.getPrototypeOf(p) === Point.prototype];
}
