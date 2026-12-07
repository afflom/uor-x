"""Generate src/Js/Constants.lex.tex: every number the js model depends on,
each named and derived from the specification parameter it comes from.

    python3 authoring/gen_constants.py

No other module writes a numeric literal for a limit, a width, a bit
pattern, a code point or a character: it names one of these. Each entry is
(name, value, why). Values are computed here from the few parameters the
specifications fix (binary64's field widths, the UTF-16 and UTF-8 encodings,
ECMAScript's index range, the symbols prelude/lib/symbol.js creates), so a
value and its reason cannot drift apart.
"""
import json
import math
import pathlib
import struct
import subprocess
from lex import *  # noqa

ROOT = pathlib.Path(__file__).resolve().parent.parent


def bits(x):
    """the binary64 bit pattern of x"""
    return int.from_bytes(struct.pack(">d", x), "big")


# ---------------------------------------------------------------- binary64
EXPONENT_BITS, FRACTION_BITS = 11, 52            # IEEE 754 binary64
NUMBER_BITS = 1 + EXPONENT_BITS + FRACTION_BITS
BIAS = 2 ** (EXPONENT_BITS - 1) - 1
MAX_BIASED = 2 ** EXPONENT_BITS - 1
INTEGRAL_EXPONENT = BIAS + FRACTION_BITS         # from this biased exponent on, every value is an integer
INTEGER_BITS = 2 ** (EXPONENT_BITS - 1)          # every finite binary64 is below 2^INTEGER_BITS
SIGNIFICANT_DIGITS = math.ceil((FRACTION_BITS + 1) * math.log10(2)) + 1   # 17: digits that round-trip any binary64
LOG10_2_DENOMINATOR = 10 ** 5                    # log10(2) to five decimal places
LOG10_2_NUMERATOR = round(math.log10(2) * LOG10_2_DENOMINATOR)
# decimal exponents are kept non-negative by an offset above the largest
# magnitude of a binary64's decimal exponent (its least subnormal, 10^-324)
# with all its significant digits
SMALLEST_DECIMAL_EXPONENT = math.ceil((INTEGRAL_EXPONENT - 1) * math.log10(2))
DECIMAL_OFFSET = SMALLEST_DECIMAL_EXPONENT + SIGNIFICANT_DIGITS
# Number::toString writes plain decimals from 10^-6 up to below 10^21
PLAIN_MIN_EXPONENT, PLAIN_MAX_EXPONENT = -6, 21
LOG2_LEVELS = math.ceil(math.log2(INTEGER_BITS + FRACTION_BITS + 1)) + 1  # floorLog2 handles values below 2^(2^levels)

# --------------------------------------------------------------- ECMAScript
INDEX_BITS = 32                                  # array indices and lengths are below 2^32
INT32_BITS = 32                                  # ToInt32, shift counts mod 32
V8_MAX_SIGNIFICANT_DECIMAL_DIGITS = 780          # V8 strtod: digits read before the rest only round

# ---------------------------------------------------------------- Unicode
CODE_POINT_LIMIT = 0x110000
UNIT_BITS = 16                                   # a UTF-16 code unit
SURROGATE_BITS = 10                              # each surrogate carries ten bits
HIGH_SURROGATE, LOW_SURROGATE = 0xD800, 0xDC00
SURROGATE_END = 0xE000
SUPPLEMENTARY = 2 ** UNIT_BITS
UTF8_CONTINUATION_BITS = 6
ASCII_LIMIT = 0x80

# ----------------------------------------------------------------- hashing
HASH_BITS = 32
KNUTH_PRIME = 2654435761                         # Knuth's multiplicative-hash prime near 2^32/phi

# ----------------------------------------------------------------- symbols
# the well-known symbols in the order the prelude creates them, as the
# front end's TypeScript parser reads prelude/lib/symbol.js
WELL_KNOWN = json.loads(subprocess.run(["node", str(ROOT / "frontend/prelude.mjs"), "--well-known"],
                                       check=True, capture_output=True, text=True).stdout)

CONSTANTS = [
    # binary64
    ("exponentBits", EXPONENT_BITS, "binary64 exponent field width"),
    ("fractionBits", FRACTION_BITS, "binary64 fraction field width"),
    ("numberBits", NUMBER_BITS, "binary64 width"),
    ("exponentBias", BIAS, "binary64 exponent bias"),
    ("maxBiasedExponent", MAX_BIASED, "the biased exponent of infinities and NaNs"),
    ("integralExponent", INTEGRAL_EXPONENT, "from this biased exponent on, a binary64 is an integer"),
    ("integerBits", INTEGER_BITS, "every finite binary64 is below 2^integerBits"),
    ("twoPow52", 2 ** FRACTION_BITS, "the implicit bit of a normal binary64"),
    ("twoPow53", 2 ** (FRACTION_BITS + 1), "binary64 integers are exact below this"),
    ("signBit", 2 ** (NUMBER_BITS - 1), "the sign bit; also the pattern of -0"),
    ("infinityBits", bits(math.inf), "+Infinity"),
    ("negativeInfinityBits", bits(-math.inf), "-Infinity"),
    ("nanBits", bits(math.nan) | (1 << (FRACTION_BITS - 1)), "the canonical quiet NaN"),
    ("oneBits", bits(1.0), "1"),
    ("minusOneBits", bits(-1.0), "-1"),
    ("minusTwoBits", bits(-2.0), "-2"),
    ("halfBits", bits(0.5), "0.5 (Math.pow's square-root case)"),
    ("tenBits", bits(10.0), "10 (the default radix)"),
    ("maxIndexBits", bits(2.0 ** INDEX_BITS - 1), "2^32 - 1, the largest array length"),
    ("significantDigits", SIGNIFICANT_DIGITS, "decimal digits that round-trip every binary64"),
    ("log10TwoNumerator", LOG10_2_NUMERATOR, "log10(2) times log10TwoDenominator"),
    ("log10TwoDenominator", LOG10_2_DENOMINATOR, "the scale of log10TwoNumerator"),
    ("decimalOffset", DECIMAL_OFFSET, "added to decimal exponents to keep them non-negative"),
    ("decimalEstimateBias", DECIMAL_OFFSET * LOG10_2_DENOMINATOR - INTEGRAL_EXPONENT * LOG10_2_NUMERATOR,
     "decimalOffset less the binary exponent bias, scaled for the decimal-exponent estimate"),
    ("plainMinExponent", -PLAIN_MIN_EXPONENT - 1, "Number::toString is plain from 10^-6: digits before the point down to -5"),
    ("plainMaxExponent", PLAIN_MAX_EXPONENT, "Number::toString is plain below 10^21"),
    ("log2Levels", LOG2_LEVELS, "floorLog2 handles every value below 2^(2^log2Levels)"),
    ("maxSignificantDecimalDigits", V8_MAX_SIGNIFICANT_DECIMAL_DIGITS, "V8 StringToDouble: later digits only round"),
    # ECMAScript integers
    ("indexBits", INDEX_BITS, "array indices and lengths are below 2^indexBits"),
    ("twoPow32", 2 ** INDEX_BITS, "2^32, the uint32 modulus"),
    ("maxIndex", 2 ** INDEX_BITS - 1, "2^32 - 1, the largest array length"),
    ("int32Bits", INT32_BITS, "ToInt32 width; shift counts are taken mod 32"),
    ("twoPow31", 2 ** (INT32_BITS - 1), "the int32 sign bit"),
    ("decimalBase", 10, "decimal digits"),
    ("hexBase", 16, "hexadecimal digits"),
    ("octalBase", 8, "octal digits"),
    ("binaryBase", 2, "binary digits"),
    ("radixLimit", 36, "the largest radix (digits 0-9 and a-z)"),
    # Unicode
    ("unitBits", UNIT_BITS, "a UTF-16 code unit"),
    ("codePointLimit", CODE_POINT_LIMIT, "one past the last code point"),
    ("highSurrogate", HIGH_SURROGATE, "the first high surrogate"),
    ("lowSurrogate", LOW_SURROGATE, "the first low surrogate, one past the last high surrogate"),
    ("surrogateEnd", SURROGATE_END, "one past the last low surrogate"),
    ("surrogateSpan", 2 ** SURROGATE_BITS, "values per surrogate"),
    ("supplementary", SUPPLEMENTARY, "the first code point beyond the BMP"),
    ("replacementCharacter", 0xFFFD, "U+FFFD, for an ill-formed sequence"),
    ("asciiLimit", ASCII_LIMIT, "one past the last ASCII code; also UTF-8's continuation marker"),
    ("utf8Continuation", 2 ** UTF8_CONTINUATION_BITS, "values per UTF-8 continuation byte"),
    ("utf8TwoBytes", 2 ** (UTF8_CONTINUATION_BITS * 1), "UTF-8: the weight of the first continuation"),
    ("utf8ThreeBytes", 2 ** (UTF8_CONTINUATION_BITS * 2), "UTF-8: the weight of the second continuation"),
    ("utf8FourBytes", 2 ** (UTF8_CONTINUATION_BITS * 3), "UTF-8: the weight of the third continuation"),
    ("utf8TwoLead", 0xC0, "UTF-8: lead byte of a two-byte sequence"),
    ("utf8ThreeLead", 0xE0, "UTF-8: lead byte of a three-byte sequence"),
    ("utf8FourLead", 0xF0, "UTF-8: lead byte of a four-byte sequence"),
    ("utf8TwoLimit", 2 ** (5 + UTF8_CONTINUATION_BITS), "code points below this take two UTF-8 bytes"),
    ("byteLimit", 2 ** 8, "one past the last byte value"),
    ("emojiHighFirst", 0xD83C, "the high surrogates of the emoji planes (no case), first"),
    ("emojiHighLast", 0xD83F, "the high surrogates of the emoji planes (no case), last"),
    ("lowSurrogateLast", SURROGATE_END - 1, "the last low surrogate"),
    # hashing
    ("hashBits", HASH_BITS, "property-key hash width"),
    ("hashModulus", 2 ** HASH_BITS, "2^hashBits"),
    ("hashTopBit", 2 ** (HASH_BITS - 1), "the top bit of a hash"),
    ("hashMultiplier", KNUTH_PRIME, "Knuth's multiplicative-hash prime near 2^32/phi"),
    # symbols (prelude/lib/symbol.js creates the well-known symbols in order,
    # then the private builtin tag)
    ("symbolToPrimitive", WELL_KNOWN.index("toPrimitive"), "Symbol.toPrimitive's number"),
    ("symbolToStringTag", WELL_KNOWN.index("toStringTag"), "Symbol.toStringTag's number"),
    ("symbolBuiltinTag", len(WELL_KNOWN), "the private builtin-tag symbol, created after the well-known ones"),
    ("symbolKeyBase", CODE_POINT_LIMIT + 1, "a symbol's key is one code past the hidden key"),
    ("hiddenKey", CODE_POINT_LIMIT, "the key of an object's integrity level: no string's code"),
]
# characters by their own text
CHARS = {"codeZero": "0", "codeNine": "9", "codeLowerA": "a", "codeLowerF": "f", "codeLowerZ": "z",
         "codeUpperA": "A", "codeUpperF": "F", "codeUpperZ": "Z", "codePlus": "+", "codeMinus": "-",
         "codeDot": ".", "codeLowerE": "e", "codeLowerX": "x", "codeUpperX": "X", "codeLowerO": "o",
         "codeUpperO": "O", "codeLowerB": "b", "codeUpperB": "B", "codeSpace": " ", "codeComma": ",",
         "codeUpperE": "E", "codeUpperN": "N", "codeUpperI": "I", "codeLowerN": "n", "codeLowerI": "i",
         "codeLowerT": "t", "codeLowerY": "y"}
for name, ch in CHARS.items():
    CONSTANTS.append((name, ord(ch), repr(ch)))
CONSTANTS.append(("caseOffset", ord("a") - ord("A"), "ASCII lower case less upper case"))
# ECMAScript WhiteSpace and LineTerminator code points (StrWhiteSpaceChar)
WHITE_SPACE = {"codeTab": 0x9, "codeCarriageReturn": 0xD, "codeNoBreakSpace": 0xA0, "codeOghamSpace": 0x1680,
               "codeEnQuad": 0x2000, "codeHairSpace": 0x200A, "codeLineSeparator": 0x2028,
               "codeParagraphSeparator": 0x2029, "codeNarrowNoBreakSpace": 0x202F,
               "codeMathSpace": 0x205F, "codeIdeographicSpace": 0x3000, "codeByteOrderMark": 0xFEFF}
for name, cp in WHITE_SPACE.items():
    CONSTANTS.append((name, cp, f"U+{cp:04X}"))

CONSTANTS.append(("looseEqualityRounds", 2 * 2 + 1,
                  "IsLooselyEqual: each side converts at most twice (object to primitive, boolean to number), then one comparison"))
CONSTANTS.append(("topLevelFunction", 0,
                  "front.mjs numbers a script's functions in pre-order: its top level is function 0"))
CONSTANTS.append(("unitModulus", 2 ** UNIT_BITS, "2^unitBits: String.fromCharCode keeps a code mod this"))
CONSTANTS.append(("storedNatBits", NUMBER_BITS, "the width of a count, hash or address the runtime keeps in a Value.int"))

# the model's own enumerations: a code is the position in its list
KINDS = ["undefined", "null", "boolean", "number", "string", "object", "other", "symbol"]
for i, k in enumerate(KINDS):
    CONSTANTS.append(("kind" + k[0].upper() + k[1:], i, f"Js.Runtime::kindOf of a {k}"))
CLASSES = ["ordinary", "array", "function", "error", "arguments", "arrow"]
for i, c in enumerate(CLASSES):
    CONSTANTS.append(("class" + c[0].upper() + c[1:], i, f"an object's cls: {c}"))
# integrity levels, as prelude/lib/object.js passes them to __setIntegrity
INTEGRITY = ["extensible", "nonExtensible", "sealed", "frozen"]
for i, c in enumerate(INTEGRITY):
    CONSTANTS.append(("integrity" + c[0].upper() + c[1:], i, f"integrity level: {c}"))

VALUE = {name: value for name, value, _ in CONSTANTS}


def K(name):
    """a reference to a constant from another module"""
    assert name in VALUE, name
    return f"(Js.Constants::{name})"


if __name__ == "__main__":
    decls = [definition(name, [], "Nat", str(value)) for name, value, _ in CONSTANTS]
    out = ROOT / "src/Js/Constants.lex.tex"
    out.write_text(module("Js.Constants", [], decls))
    print("wrote", out, len(decls), "constants")
