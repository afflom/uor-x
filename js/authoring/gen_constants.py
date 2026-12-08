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
# ECMAScript's Number is IEEE 754-2019 binary64 (ECMA-262 6.1.6.1). IEEE 754
# Table 3.5 gives binary64 by its storage width k and precision p; the field
# widths follow (w = k - p, t = p - 1) and the bias is core Float's
# floatBias, 2^(w-1) - 1.
STORAGE_BITS, PRECISION = 64, 53                 # IEEE 754 Table 3.5, binary64: k, p
EXPONENT_BITS = STORAGE_BITS - PRECISION         # w
FRACTION_BITS = PRECISION - 1                    # t
NUMBER_BITS = 1 + EXPONENT_BITS + FRACTION_BITS
assert NUMBER_BITS == STORAGE_BITS
BIAS = 2 ** (EXPONENT_BITS - 1) - 1
MAX_BIASED = 2 ** EXPONENT_BITS - 1
assert bits(1.0) == BIAS << FRACTION_BITS        # the host's float is binary64 too: bits() below relies on it
INTEGRAL_EXPONENT = BIAS + FRACTION_BITS         # from this biased exponent on, every value is an integer
INTEGER_BITS = 2 ** (EXPONENT_BITS - 1)          # every finite binary64 is below 2^INTEGER_BITS
LOG10_2 = math.log10(2)
SIGNIFICANT_DIGITS = math.ceil(PRECISION * LOG10_2) + 1   # 17: digits that round-trip any binary64
# decimal exponents are kept non-negative by an offset above the largest
# magnitude of a binary64's decimal exponent (its least subnormal, 10^-324)
# with all its significant digits
SMALLEST_DECIMAL_EXPONENT = math.ceil((INTEGRAL_EXPONENT - 1) * LOG10_2)
DECIMAL_OFFSET = SMALLEST_DECIMAL_EXPONENT + SIGNIFICANT_DIGITS

# --------------------------------------------------------------- ECMAScript
INDEX_BITS = 32                                  # ECMA-262: array indices and lengths are below 2^32 (ToUint32)
INT32_BITS = 32                                  # ECMA-262 ToInt32; shift counts are taken mod 32
# Number::toString (ECMA-262 6.1.6.1.20) writes plain decimals for -6 < n <= 21
PLAIN_MIN_EXPONENT, PLAIN_MAX_EXPONENT = -6, 21
# NumericLiteral digits, by their glyphs (ECMA-262 12.9.3): a radix is the
# number of digit glyphs, and Number.prototype.toString's largest radix
# takes the decimal digits and every Latin letter
DECIMAL_BASE = ord("9") - ord("0") + 1
OCTAL_BASE = ord("7") - ord("0") + 1
BINARY_BASE = ord("1") - ord("0") + 1
LETTERS = ord("z") - ord("a") + 1
HEX_BASE = DECIMAL_BASE + ord("f") - ord("a") + 1
RADIX_LIMIT = DECIMAL_BASE + LETTERS

# A binary64's decimal exponent is first estimated from its binary one with
# log10(2) as the fraction NUMERATOR / DENOMINATOR, then corrected
# (Js.Number::adjustDigits). The denominator is the least power of the
# decimal base whose rounding error, over every binary exponent a binary64
# has, moves the estimate by less than one.
BINARY_EXPONENT_SPAN = MAX_BIASED + FRACTION_BITS
LOG10_2_DENOMINATOR = 1
while abs(round(LOG10_2 * LOG10_2_DENOMINATOR) / LOG10_2_DENOMINATOR - LOG10_2) * BINARY_EXPONENT_SPAN >= 1:
    LOG10_2_DENOMINATOR *= DECIMAL_BASE
LOG10_2_NUMERATOR = round(LOG10_2 * LOG10_2_DENOMINATOR)

# ---------------------------------------------------------------- Unicode
BYTE_BITS = 8                                    # an octet (UTF-8's code unit, RFC 3629)
ASCII_BITS = 7                                   # ASCII is a 7-bit code
UNIT_BITS = 16                                   # a UTF-16 code unit
SURROGATE_BITS = 10                              # each surrogate carries ten bits (Unicode 3.9, D91)
HIGH_SURROGATE = 0xD800                          # the surrogate block starts here (Unicode 3.8, D71)
LOW_SURROGATE = HIGH_SURROGATE + 2 ** SURROGATE_BITS
SURROGATE_END = LOW_SURROGATE + 2 ** SURROGATE_BITS
SUPPLEMENTARY = 2 ** UNIT_BITS
CODE_POINT_LIMIT = SUPPLEMENTARY + 2 ** (2 * SURROGATE_BITS)   # what a surrogate pair reaches: U+10FFFF and no further
UTF8_CONTINUATION_BITS = 6
ASCII_LIMIT = 2 ** ASCII_BITS
BYTE_LIMIT = 2 ** BYTE_BITS
# a UTF-8 lead byte of an n-byte sequence starts with n ones and a zero
# (RFC 3629 3): its marker is the byte range less 2^(8 - n - 1)
UTF8_LEAD = {n: BYTE_LIMIT - 2 ** (BYTE_BITS - n) for n in (2, 3, 4)}
UTF8_TWO_LIMIT = 2 ** (BYTE_BITS - 3 + UTF8_CONTINUATION_BITS)  # a two-byte sequence carries 5 + 6 bits
assert UTF8_LEAD[2] == ASCII_LIMIT + 2 ** UTF8_CONTINUATION_BITS
# The planes' U+1F000..U+1FFFF block (symbols and emoji) has no case
# mapping (UnicodeData.txt); Js.Runtime's case conversion passes its
# surrogate pairs through, so it names their high surrogates.
CASELESS_FIRST, CASELESS_LAST = 0x1F000, 0x1FFFF
high_surrogate = lambda cp: HIGH_SURROGATE + (cp - SUPPLEMENTARY) // 2 ** SURROGATE_BITS

# ----------------------------------------------------------------- symbols
# the well-known symbols in the order the prelude creates them, as the
# front end's TypeScript parser reads prelude/lib/symbol.js
def prelude_strings(file, name):
    """the strings of an array a prelude file declares, as the front end's
    TypeScript parser reads them (frontend/prelude.mjs)"""
    return json.loads(subprocess.run(["node", str(ROOT / "frontend/prelude.mjs"), "--strings", file, name],
                                     check=True, capture_output=True, text=True).stdout)


WELL_KNOWN = prelude_strings("prelude/lib/symbol.js", "wellKnown")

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
    ("halfBits", bits(0.5), "0.5 (Math.pow's square-root case)"),
    ("twoBits", bits(2.0), "2 (Math.pow and ** square their base exactly)"),
    ("tenBits", bits(float(DECIMAL_BASE)), "10 (the default radix)"),
    ("maxIndexBits", bits(2.0 ** INDEX_BITS - 1), "2^32 - 1, the largest array length"),
    ("twoPow53Bits", bits(2.0 ** PRECISION), "2^53, from which a binary64's last bit weighs more than one"),
    ("minValueBits", bits(math.ulp(0.0)), "Number.MIN_VALUE, the least positive binary64"),
    ("significantDigits", SIGNIFICANT_DIGITS, "decimal digits that round-trip every binary64"),
    ("log10TwoNumerator", LOG10_2_NUMERATOR, "log10(2) times log10TwoDenominator"),
    ("log10TwoDenominator", LOG10_2_DENOMINATOR, "the scale of log10TwoNumerator"),
    ("decimalOffset", DECIMAL_OFFSET, "added to decimal exponents to keep them non-negative"),
    ("decimalEstimateBias", DECIMAL_OFFSET * LOG10_2_DENOMINATOR - INTEGRAL_EXPONENT * LOG10_2_NUMERATOR,
     "decimalOffset less the binary exponent bias, scaled for the decimal-exponent estimate"),
    ("plainMinExponent", -PLAIN_MIN_EXPONENT - 1, "Number::toString is plain from 10^-6: digits before the point down to -5"),
    ("plainMaxExponent", PLAIN_MAX_EXPONENT, "Number::toString is plain below 10^21"),
    # ECMAScript integers
    ("indexBits", INDEX_BITS, "array indices and lengths are below 2^indexBits"),
    ("twoPow32", 2 ** INDEX_BITS, "2^32, the uint32 modulus"),
    ("maxIndex", 2 ** INDEX_BITS - 1, "2^32 - 1, the largest array length"),
    ("int32Bits", INT32_BITS, "ToInt32 width; shift counts are taken mod 32"),
    ("twoPow31", 2 ** (INT32_BITS - 1), "the int32 sign bit"),
    ("decimalBase", DECIMAL_BASE, "the decimal digit glyphs 0-9"),
    ("hexBase", HEX_BASE, "the hexadecimal digit glyphs 0-9, a-f"),
    ("octalBase", OCTAL_BASE, "the octal digit glyphs 0-7"),
    ("binaryBase", BINARY_BASE, "the binary digit glyphs 0-1"),
    ("radixLimit", RADIX_LIMIT, "the largest radix (digits 0-9 and a-z)"),
    # Unicode
    ("unitBits", UNIT_BITS, "a UTF-16 code unit"),
    ("codePointLimit", CODE_POINT_LIMIT, "one past the last code point"),
    ("highSurrogate", HIGH_SURROGATE, "the first high surrogate"),
    ("lowSurrogate", LOW_SURROGATE, "the first low surrogate, one past the last high surrogate"),
    ("surrogateEnd", SURROGATE_END, "one past the last low surrogate"),
    ("surrogateSpan", 2 ** SURROGATE_BITS, "values per surrogate"),
    ("supplementary", SUPPLEMENTARY, "the first code point beyond the BMP"),
    ("replacementCharacter", 0xFFFD, "U+FFFD REPLACEMENT CHARACTER, for an ill-formed sequence (Unicode 3.9, U+FFFD substitution)"),
    ("asciiLimit", ASCII_LIMIT, "one past the last ASCII code; also UTF-8's continuation marker"),
    ("utf8Continuation", 2 ** UTF8_CONTINUATION_BITS, "values per UTF-8 continuation byte"),
    ("utf8TwoBytes", 2 ** (UTF8_CONTINUATION_BITS * 1), "UTF-8: the weight of the first continuation"),
    ("utf8ThreeBytes", 2 ** (UTF8_CONTINUATION_BITS * 2), "UTF-8: the weight of the second continuation"),
    ("utf8FourBytes", 2 ** (UTF8_CONTINUATION_BITS * 3), "UTF-8: the weight of the third continuation"),
    ("utf8TwoLead", UTF8_LEAD[2], "UTF-8: lead byte of a two-byte sequence"),
    ("utf8ThreeLead", UTF8_LEAD[3], "UTF-8: lead byte of a three-byte sequence"),
    ("utf8FourLead", UTF8_LEAD[4], "UTF-8: lead byte of a four-byte sequence"),
    ("utf8TwoLimit", UTF8_TWO_LIMIT, "code points below this take two UTF-8 bytes"),
    ("caselessHighFirst", high_surrogate(CASELESS_FIRST), "the first high surrogate of U+1F000..U+1FFFF (no case mapping)"),
    ("caselessHighLast", high_surrogate(CASELESS_LAST), "the last high surrogate of U+1F000..U+1FFFF (no case mapping)"),
    ("lowSurrogateLast", SURROGATE_END - 1, "the last low surrogate"),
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
         "codeLowerT": "t", "codeLowerY": "y", "codeColon": ":", "codeLeftParen": "(", "codeRightParen": ")"}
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

# the model's own enumerations: a code is the position in its list
KINDS = ["undefined", "null", "boolean", "number", "string", "object", "other", "symbol"]
for i, k in enumerate(KINDS):
    CONSTANTS.append(("kind" + k[0].upper() + k[1:], i, f"Js.Runtime::kindOf of a {k}"))
# the arrayish classes (whose objects keep elements) come last, so a class is
# arrayish exactly when it is at least classArray: one comparison
CLASSES = ["ordinary", "function", "error", "arrow", "array", "arguments"]
ARRAYISH = ["array", "arguments"]
assert CLASSES[-len(ARRAYISH):] == ARRAYISH
for i, c in enumerate(CLASSES):
    CONSTANTS.append(("class" + c[0].upper() + c[1:], i, f"an object's cls: {c}"))
# an object's heap cell: an adt of these fields, in this order (Js.Runtime's
# encodeObj and objAt; Js.Lower reads a function's closure there in place)
OBJECT_FIELDS = ["props", "proto", "call", "elements"]
CONSTANTS.append(("objectCallField", OBJECT_FIELDS.index("call"), "the field of an object's heap cell that holds what calling it calls"))
# integrity levels, as prelude/lib/object.js lists them (__object_LEVELS)
# and passes them to __setIntegrity
INTEGRITY = prelude_strings("prelude/lib/object.js", "__object_LEVELS")
for i, c in enumerate(INTEGRITY):
    CONSTANTS.append(("integrity" + c[0].upper() + c[1:], i, f"integrity level: {c}"))
# ToPrimitive's hints, as Js.Runtime passes them to the prelude's __toPrimitive
HINTS = ["default", "number", "string"]
for i, h in enumerate(HINTS):
    CONSTANTS.append(("hint" + h[0].upper() + h[1:], i, f"ToPrimitive hint {h!r}"))

VALUE = {name: value for name, value, _ in CONSTANTS}


def K(name):
    """a reference to a constant from another module"""
    assert name in VALUE, name
    return f"(Js.Constants::{name})"


if __name__ == "__main__":
    generating("Js.Constants")
    decls = [definition(name, [], "Nat", str(value)) for name, value, _ in CONSTANTS]
    out = ROOT / "src/Js/Constants.lex.tex"
    out.write_text(module("Js.Constants", [], decls))
    print("wrote", out, len(decls), "constants")
