"""Qualify Syntax types/constructors with `Syntax::`, Prelude/Float with `Float::`,
and Bits helpers with `Bits::`, outside string literals."""
import re, sys
TYPES = "Signed Ty Root Value Const Proj Place Operand BinOp UnOp Agg Rvalue Statement Callee Span Call Arm Terminator Block Body Binding Program Cells Heap Frame Store Outcome Resumption NativeCall Native".split()
BITS = "sameBool pow2 signBit wrapBits signedOf reprOf fitsIn signedLess signedEqual signedAtMost signedAdd signedNegate signedMultiply signedQuotient signedRemainder bitsAnd bitsOr bitsXor shiftRight reprLess reprAtMost".split()
tre = re.compile(r'(?<![\w:.])(' + '|'.join(TYPES) + r')\b')
bre = re.compile(r'(?<![\w:.])(' + '|'.join(BITS) + r')\b')
def fix(code, decls):
    code = code.replace('Prelude::', 'Float::')
    code = tre.sub(r'Syntax::\1', code)
    code = bre.sub(lambda m: m.group(1) if m.group(1) in decls else 'Bits::' + m.group(1), code)
    # declaration names and field names stay bare
    code = re.sub(r'name: Syntax::', 'name: ', code)
    return code
text = sys.stdin.read()
decls = set(re.findall(r'^  name: (\w+),', text, re.M))
parts = re.split(r'("(?:[^"\\]|\\.)*")', text)
print(''.join(p if i % 2 else fix(p, decls) for i, p in enumerate(parts)), end='')
