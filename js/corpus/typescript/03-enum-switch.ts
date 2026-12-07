enum Op { Add, Sub, Mul }
function evalOp(op: Op, a: number, b: number): number {
  switch (op) {
    case Op.Add: return a + b;
    case Op.Sub: return a - b;
    case Op.Mul: return a * b;
  }
  return -1;
}
enum Op { Div = 10 }
function main() {
  return [evalOp(Op.Add, 2, 3), evalOp(Op.Sub, 2, 3), evalOp(Op.Mul, 2, 3), evalOp(Op.Div, 1, 1), Op[10]];
}
