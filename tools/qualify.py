"""Qualify Syntax types/constructors with `Syntax::`, Prelude/Float with `Float::`,
and Bits helpers with `Bits::`, outside string literals."""
import pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import lexscan  # noqa: E402

TYPES = set("Signed Ty Root Value Const Proj Place Operand BinOp UnOp Agg Rvalue Statement Callee Span Call Arm Terminator Block Body Binding Program Cells Heap Frame Store Outcome Resumption NativeCall Native".split())
BITS = set("sameBool pow2 signBit wrapBits signedOf reprOf fitsIn signedLess signedEqual signedAtMost signedAdd signedNegate signedMultiply signedQuotient signedRemainder bitsAnd bitsOr bitsXor shiftRight reprLess reprAtMost".split())


def fix(code, decls):
    """One stretch of code (no string literals): each word that starts with a Syntax type gets `Syntax::`,
    each that is a Bits helper this module does not declare gets `Bits::`. A declaration's own name stays."""
    code = code.replace("Prelude::", "Float::")
    out, at = [], 0
    for start, word in lexscan.words(code):
        head = word.split("::")[0].split(".")[0]
        declared_name = code[:start].endswith("name: ")
        if head in TYPES and not declared_name:
            out.append(code[at:start] + "Syntax::")
            at = start
        elif head == word and head in BITS and head not in decls:
            out.append(code[at:start] + "Bits::")
            at = start
    out.append(code[at:])
    return "".join(out)


text = sys.stdin.read()
decls = {lexscan.after(line, "  name: ") for line in text.split("\n") if line.startswith("  name: ")}
print("".join(piece if quoted else fix(piece, decls) for quoted, piece in lexscan.segments(text)), end="")
