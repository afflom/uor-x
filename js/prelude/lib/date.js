// Date, as node 22 (V8) has it, with the local time zone fixed to UTC
// (LocalTZA = 0; the zone's name is "Coordinated Universal Time").
// The string parser is a port of V8's DateParser (src/date/dateparser*):
// the ES5 ISO format first, then V8's legacy heuristics, so Date.parse
// agrees with node on every string, not only the ISO and toString forms.
// MakeDay, MakeTime, the setters' argument handling and the output formats
// follow V8 (src/date/date.cc, src/builtins/builtins-date.cc).
// The clock is a host call: new Date(), Date() and Date.now() call
// __host("Date.now"). toLocaleString, toLocaleDateString and
// toLocaleTimeString give the en-US format with no arguments (or "en-US"
// and no options); anything else is __host("Intl", ...).
// Not here (they need Symbol): Date.prototype[Symbol.toPrimitive] (so
// date + "" adds the number, unless the model's ToPrimitive treats objects
// with the __date_value slot as hint "string"), and the "[object Date]"
// tag of Object.prototype.toString.

var __date_SLOT = __symbolPrivate("DateValue");
var __date_hasOwn = Object.prototype.hasOwnProperty;
// ECMA-262 21.4.1.3: msPerSecond, SecondsPerMinute, MinutesPerHour, HoursPerDay
var __date_msPerSecond = 1000, __date_SecondsPerMinute = 60, __date_MinutesPerHour = 60, __date_HoursPerDay = 24;
var __date_SecondsPerHour = __date_SecondsPerMinute * __date_MinutesPerHour;
var __date_msPerMinute = __date_msPerSecond * __date_SecondsPerMinute;
var __date_msPerHour = __date_msPerMinute * __date_MinutesPerHour;
var __date_kMsPerDay = __date_msPerHour * __date_HoursPerDay;
// ECMA-262 21.4.1.1: a time value is within 10^8 days of the epoch
var __date_kMaxTimeInMs = 100000000 * __date_kMsPerDay;
// V8: a local time may be up to 30 days further out before ToUTC
var __date_kMaxTimeBeforeUTCInMs = __date_kMaxTimeInMs + 30 * __date_kMsPerDay;
// V8's Smi::kMaxValue (31-bit Smis)
var __date_kSmiMax = __intPow(2, 31) - 1;
// V8's DateCache::MakeDay: outside these a day is NaN; kYearDelta shifts years
// to a positive range whose start is a 400-year cycle boundary
var __date_kMinYear = -1000000, __date_kMaxYear = 1000000;
var __date_kMinMonth = -10000000, __date_kMaxMonth = 10000000;
var __date_kYearDelta = 399999;
var __date_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var __date_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var __date_TZNAME = "Coordinated Universal Time";
// the proleptic Gregorian calendar: 365 days a year, a leap day every 4
// years but every 100, yet every 400; the epoch is 1970-01-01, a Thursday
var __date_DaysPerYear = 365, __date_LeapCycle = 4, __date_Century = 100, __date_Era = 400;
var __date_EpochYear = 1970, __date_EpochWeekday = __date_WEEKDAYS.indexOf("Thu");
var __date_MonthsPerYear = __date_MONTHS.length, __date_DaysPerWeek = __date_WEEKDAYS.length;
// ECMA-262 MakeFullYear: years 0 to 99 are 1900 to 1999; a parsed date's
// two-digit year below half a century is the next century's (V8's DayComposer)
var __date_TwoDigitYearBase = 1900, __date_TwoDigitYearLast = 99, __date_TwoDigitYearPivot = __date_Century / 2;
// fields as the formats write them (ECMA-262 21.4.4.41, 21.4.1.32): two
// digits, years four (six when expanded), milliseconds three
var __date_FieldDigits = 2, __date_YearDigits = 4, __date_ExpandedYearDigits = 6;
var __date_MsDigits = String(__date_msPerSecond - 1).length;

// ------------------------------------------------------------ arithmetic --

function __date_isFinite(x) {
  return x - x === 0;
}

// V8's DoubleToInteger: NaN to 0, otherwise toward zero
function __date_toInteger(x) {
  if (x !== x) return 0;
  if (!__date_isFinite(x)) return x;
  return x >= 0 ? Math.floor(x) : Math.ceil(x);
}

// C's truncating integer division and remainder
function __date_idiv(a, b) {
  return Math.trunc(a / b);
}
function __date_irem(a, b) {
  return a - Math.trunc(a / b) * b;
}

var __date_DAY_FROM_MONTH = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
var __date_DAY_FROM_MONTH_LEAP = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
var __date_MaxDaysInMonth = __date_DAY_FROM_MONTH[1]; // January's 31
// days in 4 years, a century and an era (400 years)
var __date_DaysPer4Years = __date_LeapCycle * __date_DaysPerYear + 1;
var __date_DaysPerCentury = __date_Century * __date_DaysPerYear + __date_Century / __date_LeapCycle - 1;
var __date_DaysPerEra = __date_Era * __date_DaysPerYear + __date_Era / __date_LeapCycle - __date_Era / __date_Century + 1;

// V8's MakeDay
function __date_makeDay(year, month, date) {
  if (__date_kMinYear <= year && year <= __date_kMaxYear && __date_kMinMonth <= month && month <= __date_kMaxMonth && __date_isFinite(date)) {
    var y = Math.trunc(year), m = Math.trunc(month);
    y += __date_idiv(m, __date_MonthsPerYear);
    m = __date_irem(m, __date_MonthsPerYear);
    if (m < 0) {
      m += __date_MonthsPerYear;
      y -= 1;
    }
    var yd = y + __date_kYearDelta, base = __date_EpochYear + __date_kYearDelta;
    var kBaseDay = __date_DaysPerYear * base + __date_idiv(base, __date_LeapCycle) - __date_idiv(base, __date_Century) + __date_idiv(base, __date_Era);
    var dayFromYear = __date_DaysPerYear * yd + __date_idiv(yd, __date_LeapCycle) - __date_idiv(yd, __date_Century) + __date_idiv(yd, __date_Era) - kBaseDay;
    if (__date_irem(y, __date_LeapCycle) !== 0 || (__date_irem(y, __date_Century) === 0 && __date_irem(y, __date_Era) !== 0)) dayFromYear += __date_DAY_FROM_MONTH[m];
    else dayFromYear += __date_DAY_FROM_MONTH_LEAP[m];
    return dayFromYear - 1 + __date_toInteger(date);
  }
  return NaN;
}

// V8's MakeTime
function __date_makeTime(hour, min, sec, ms) {
  if (__date_isFinite(hour) && __date_isFinite(min) && __date_isFinite(sec) && __date_isFinite(ms)) {
    return __date_toInteger(hour) * __date_msPerHour + __date_toInteger(min) * __date_msPerMinute + __date_toInteger(sec) * __date_msPerSecond + __date_toInteger(ms);
  }
  return NaN;
}

function __date_makeDate(day, time) {
  if (__date_isFinite(day) && __date_isFinite(time)) return time + day * __date_kMsPerDay;
  return NaN;
}

function __date_timeClip(t) {
  if (-__date_kMaxTimeInMs <= t && t <= __date_kMaxTimeInMs) return __date_toInteger(t) + 0;
  return NaN;
}

// a local time value (the arguments of the constructor, of the local
// setters) to a time value: V8's range check, ToUTC (the identity here)
// and TimeClip
function __date_fromLocal(t) {
  if (t >= -__date_kMaxTimeBeforeUTCInMs && t <= __date_kMaxTimeBeforeUTCInMs) return __date_timeClip(t);
  return NaN;
}

// Civil from days (H. Hinnant's algorithm): years counted from March, so
// the leap day ends a year. From March the months' lengths repeat every
// five (31 30 31 30 31): MarchSpan days. A day d of the March-based year is
// in month floor((5 d + 2) / MarchSpan).
var __date_March = __date_MONTHS.indexOf("Mar"), __date_MarchMonths = __date_MONTHS.indexOf("Aug") - __date_March;
var __date_MarchSpan = __date_DAY_FROM_MONTH[__date_March + __date_MarchMonths] - __date_DAY_FROM_MONTH[__date_March];
// 0000-03-01 to day d of month mp (from March) of the March-based year y
function __date_daysFromMarchCivil(y, mp, d) {
  var era = Math.floor(y / __date_Era), yoe = y - era * __date_Era;
  var doy = Math.floor((__date_MarchSpan * mp + 2) / __date_MarchMonths) + d - 1;
  return era * __date_DaysPerEra + yoe * __date_DaysPerYear + Math.floor(yoe / __date_LeapCycle) - Math.floor(yoe / __date_Century) + doy;
}
// the epoch, 1970-01-01, is in the March-based year 1969, ten months from March
var __date_EpochFromMarchCivil = __date_daysFromMarchCivil(__date_EpochYear - 1, __date_MonthsPerYear - __date_March, 1);

// The fields of a valid time value t.
function __date_breakDown(t) {
  var days = Math.floor(t / __date_kMsPerDay);
  var inDay = t - days * __date_kMsPerDay;
  var z = days + __date_EpochFromMarchCivil;
  var era = Math.floor(z / __date_DaysPerEra);
  var doe = z - era * __date_DaysPerEra;
  var yoe = Math.floor((doe - Math.floor(doe / (__date_DaysPer4Years - 1)) + Math.floor(doe / __date_DaysPerCentury) - Math.floor(doe / (__date_DaysPerEra - 1))) / __date_DaysPerYear);
  var doy = doe - (__date_DaysPerYear * yoe + Math.floor(yoe / __date_LeapCycle) - Math.floor(yoe / __date_Century));
  var mp = Math.floor((__date_MarchMonths * doy + 2) / __date_MarchSpan);
  var day = doy - Math.floor((__date_MarchSpan * mp + 2) / __date_MarchMonths) + 1;
  var month = mp < __date_MonthsPerYear - __date_March ? mp + __date_March : mp - (__date_MonthsPerYear - __date_March);
  var year = yoe + era * __date_Era + (month < __date_March ? 1 : 0);
  var wd = (((days + __date_EpochWeekday) % __date_DaysPerWeek) + __date_DaysPerWeek) % __date_DaysPerWeek;
  return {
    days: days,
    inDay: inDay,
    year: year,
    month: month,
    day: day,
    weekday: wd,
    hour: Math.floor(inDay / __date_msPerHour),
    minute: Math.floor(inDay / __date_msPerMinute) % __date_MinutesPerHour,
    second: Math.floor(inDay / __date_msPerSecond) % __date_SecondsPerMinute,
    ms: inDay % __date_msPerSecond,
  };
}

// ---------------------------------------------------------------- parser --
// A port of V8's DateParser. Characters are read as code units; code 0
// (and the end) is the end of input, as in V8.

// ECMA-262 WhiteSpace (TAB, VT, FF, SPACE, NBSP, ZWNBSP and the other
// Space_Separator code points) and LineTerminator (LF, CR, LS, PS)
function __date_isWhiteSpace(c) {
  return c === "\t".charCodeAt(0) || c === "\v".charCodeAt(0) || c === "\f".charCodeAt(0) || c === " ".charCodeAt(0) ||
    c === "\u00a0".charCodeAt(0) || c === "\u1680".charCodeAt(0) || (c >= "\u2000".charCodeAt(0) && c <= "\u200a".charCodeAt(0)) ||
    c === "\u202f".charCodeAt(0) || c === "\u205f".charCodeAt(0) || c === "\u3000".charCodeAt(0) || c === "\ufeff".charCodeAt(0);
}

function __date_isWhiteSpaceOrLT(c) {
  return __date_isWhiteSpace(c) || c === "\n".charCodeAt(0) || c === "\r".charCodeAt(0) || c === "\u2028".charCodeAt(0) || c === "\u2029".charCodeAt(0);
}

var __date_kNone = __date_kSmiMax; // V8's kNone
// token tags (keyword tags are the keyword types, >= 0)
const __date_T_INVALID = -6, __date_T_UNKNOWN = -5, __date_T_WS = -4, __date_T_NUMBER = -3, __date_T_SYMBOL = -2, __date_T_END = -1;
const __date_K_INVALID = 0, __date_K_MONTH = 1, __date_K_TZ = 2, __date_K_TSEP = 3, __date_K_AMPM = 4;

// V8's KeywordTable: each month by its first three letters, then the
// meridiems, the time zones it names (offsets in hours) and the ISO time
// separator, each with its keyword kind
var __date_KEYWORDS = __date_MONTHS.map((m, i) => [m.toLowerCase(), __date_K_MONTH, i + 1]).concat([
  ["am", __date_K_AMPM, 0], ["pm", __date_K_AMPM, __date_HoursPerDay / 2],
  ["ut", __date_K_TZ, 0], ["utc", __date_K_TZ, 0], ["z", __date_K_TZ, 0], ["gmt", __date_K_TZ, 0],
  ["cdt", __date_K_TZ, -5], ["cst", __date_K_TZ, -6], ["edt", __date_K_TZ, -4], ["est", __date_K_TZ, -5],
  ["mdt", __date_K_TZ, -6], ["mst", __date_K_TZ, -7], ["pdt", __date_K_TZ, -7], ["pst", __date_K_TZ, -8],
  ["t", __date_K_TSEP, 0],
]);
// V8's KeywordTable::Lookup compares a word's first kPrefixLength code units
// (lowered, zero past its end); a longer word matches only a month. The table
// is keyed by those units, so a word finds its keyword in one lookup.
var __date_kPrefixLength = 3;
function __date_prefixKey(p0, p1, p2) {
  return String.fromCharCode(p0, p1, p2);
}
var __date_KEYWORD_OF = (function () {
  var t = Object.create(null);
  for (var k = 0; k < __date_KEYWORDS.length; k++) {
    var w = __date_KEYWORDS[k][0];
    t[__date_prefixKey(w.charCodeAt(0), w.length > 1 ? w.charCodeAt(1) : 0, w.length > 2 ? w.charCodeAt(2) : 0)] = __date_KEYWORDS[k];
  }
  return t;
})();

function __date_token(tag, length, value) {
  return { tag: tag, length: length, value: value };
}

function __date_reader(s) {
  var r = { s: s, index: 0, ch: 0 };
  __date_next(r);
  return r;
}

function __date_next(r) {
  r.ch = r.index < r.s.length ? r.s.charCodeAt(r.index) : 0;
  r.index++;
}

function __date_isDigit(c) {
  return c >= "0".charCodeAt(0) && c <= "9".charCodeAt(0);
}
// V8's DateParser: a numeral keeps its first kMaxSignificantDigits digits
var __date_kMaxSignificantDigits = 9;

function __date_scan(r) {
  var pre = r.index;
  var ch = r.ch;
  if (ch === 0) return __date_token(__date_T_END, 0, -1);
  if (__date_isDigit(ch)) {
    var n = 0, i = 0;
    while (r.ch === "0".charCodeAt(0)) __date_next(r);
    while (__date_isDigit(r.ch)) {
      if (i < __date_kMaxSignificantDigits) n = n * 10 + r.ch - "0".charCodeAt(0);
      i++;
      __date_next(r);
    }
    return __date_token(__date_T_NUMBER, r.index - pre, n);
  }
  if (ch === ":".charCodeAt(0) || ch === "-".charCodeAt(0) || ch === "+".charCodeAt(0) || ch === ".".charCodeAt(0) || ch === ")".charCodeAt(0)) {
    __date_next(r);
    return __date_token(__date_T_SYMBOL, 1, ch);
  }
  if (ch >= "A".charCodeAt(0) && !__date_isWhiteSpace(ch)) {
    var len = 0, p0 = 0, p1 = 0, p2 = 0;
    while (r.ch >= "A".charCodeAt(0) && !__date_isWhiteSpace(r.ch)) {
      var lower = r.ch | ("a".charCodeAt(0) - "A".charCodeAt(0)); // V8: ch | 32, ASCII's case bit
      if (len === 0) p0 = lower;
      else if (len === 1) p1 = lower;
      else if (len === 2) p2 = lower;
      len++;
      __date_next(r);
    }
    var kw = __date_KEYWORD_OF[__date_prefixKey(p0, p1, p2)];
    if (kw !== undefined && (len <= __date_kPrefixLength || kw[1] === __date_K_MONTH)) return __date_token(kw[1], len, kw[2]);
    return __date_token(__date_K_INVALID, len, 0);
  }
  if (__date_isWhiteSpaceOrLT(ch)) {
    __date_next(r);
    return __date_token(__date_T_WS, r.index - pre, -1);
  }
  if (ch === "(".charCodeAt(0)) {
    var balance = 0;
    do {
      if (r.ch === ")".charCodeAt(0)) --balance;
      else if (r.ch === "(".charCodeAt(0)) ++balance;
      __date_next(r);
    } while (balance > 0 && r.ch !== 0);
    return __date_token(__date_T_UNKNOWN, 1, -1);
  }
  __date_next(r);
  return __date_token(__date_T_UNKNOWN, 1, -1);
}

function __date_tokenizer(s) {
  var r = __date_reader(s);
  return { r: r, nextTok: __date_scan(r) };
}
function __date_tnext(t) {
  var result = t.nextTok;
  t.nextTok = __date_scan(t.r);
  return result;
}
function __date_tpeek(t) {
  return t.nextTok;
}
function __date_isSymbol(tok, c) {
  return tok.tag === __date_T_SYMBOL && tok.value === c;
}
function __date_tskip(t, c) {
  if (__date_isSymbol(t.nextTok, c)) {
    t.nextTok = __date_scan(t.r);
    return true;
  }
  return false;
}
function __date_isNumber(tok) {
  return tok.tag === __date_T_NUMBER;
}
function __date_isFixedNumber(tok, len) {
  return tok.tag === __date_T_NUMBER && tok.length === len;
}
function __date_isSign(tok) {
  return tok.tag === __date_T_SYMBOL && (tok.value === "-".charCodeAt(0) || tok.value === "+".charCodeAt(0));
}
function __date_isKeywordZ(tok) {
  return tok.tag === __date_K_TZ && tok.length === 1 && tok.value === 0;
}
function __date_between(x, lo, hi) {
  return x >= lo && x <= hi;
}

function __date_readMilliseconds(tok) {
  var number = tok.value, length = tok.length;
  if (length < __date_MsDigits) {
    for (; length < __date_MsDigits; length++) number *= 10;
  } else if (length > __date_MsDigits) {
    if (length > __date_kMaxSignificantDigits) length = __date_kMaxSignificantDigits;
    var factor = 1;
    do {
      factor *= 10;
      length--;
    } while (length > __date_MsDigits);
    number = Math.floor(number / factor);
  }
  return number;
}

// composers: V8's TimeComposer (hour, minute, second, millisecond) and
// DayComposer (three numbers), each of kSize components
function __date_timeAdd(tm, n) {
  if (tm.index < tm.comp.length) {
    tm.comp[tm.index++] = n;
    return true;
  }
  return false;
}
function __date_timeAddFinal(tm, n) {
  if (!__date_timeAdd(tm, n)) return false;
  while (tm.index < tm.comp.length) tm.comp[tm.index++] = 0;
  return true;
}
function __date_timeExpecting(tm, n) {
  return (tm.index === 1 && __date_between(n, 0, __date_MinutesPerHour - 1)) || (tm.index === 2 && __date_between(n, 0, __date_SecondsPerMinute - 1)) ||
    (tm.index === 3 && __date_between(n, 0, __date_msPerSecond - 1));
}
function __date_tzSet(tz, hours) {
  tz.sign = hours < 0 ? -1 : 1;
  tz.hour = hours * tz.sign;
  tz.minute = 0;
}
function __date_tzExpecting(tz, n) {
  return tz.hour !== __date_kNone && tz.minute === __date_kNone && __date_between(n, 0, __date_MinutesPerHour - 1);
}
function __date_dayAdd(day, n) {
  if (day.index < day.comp.length) {
    day.comp[day.index++] = n;
    return true;
  }
  return false;
}

function __date_parseES5(t, day, time, tz) {
  var tok;
  if (__date_isSign(__date_tpeek(t))) {
    var signTok = __date_tnext(t);
    if (!__date_isFixedNumber(__date_tpeek(t), __date_ExpandedYearDigits)) return signTok;
    var sign = signTok.value === "+".charCodeAt(0) ? 1 : -1;
    var year = __date_tnext(t).value;
    if (sign < 0 && year === 0) return signTok;
    __date_dayAdd(day, sign * year);
  } else if (__date_isFixedNumber(__date_tpeek(t), __date_YearDigits)) {
    __date_dayAdd(day, __date_tnext(t).value);
  } else {
    return __date_tnext(t);
  }
  if (__date_tskip(t, "-".charCodeAt(0))) {
    tok = __date_tpeek(t);
    if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 1, __date_MonthsPerYear)) return __date_tnext(t);
    __date_dayAdd(day, __date_tnext(t).value);
    if (__date_tskip(t, "-".charCodeAt(0))) {
      tok = __date_tpeek(t);
      if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 1, __date_MaxDaysInMonth)) return __date_tnext(t);
      __date_dayAdd(day, __date_tnext(t).value);
    }
  }
  if (__date_tpeek(t).tag !== __date_K_TSEP) {
    if (__date_tpeek(t).tag !== __date_T_END) return __date_tnext(t);
  } else {
    __date_tnext(t);
    var INVALID = __date_token(__date_T_INVALID, 0, -1);
    tok = __date_tpeek(t);
    if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 0, __date_HoursPerDay)) return INVALID;
    var hourIs24 = tok.value === __date_HoursPerDay;
    __date_timeAdd(time, __date_tnext(t).value);
    if (!__date_tskip(t, ":".charCodeAt(0))) return INVALID;
    tok = __date_tpeek(t);
    if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 0, __date_MinutesPerHour - 1) || (hourIs24 && tok.value > 0)) return INVALID;
    __date_timeAdd(time, __date_tnext(t).value);
    if (__date_tskip(t, ":".charCodeAt(0))) {
      tok = __date_tpeek(t);
      if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 0, __date_SecondsPerMinute - 1) || (hourIs24 && tok.value > 0)) return INVALID;
      __date_timeAdd(time, __date_tnext(t).value);
      if (__date_tskip(t, ".".charCodeAt(0))) {
        tok = __date_tpeek(t);
        if (!__date_isNumber(tok) || (hourIs24 && tok.value > 0)) return INVALID;
        __date_timeAdd(time, __date_readMilliseconds(__date_tnext(t)));
      }
    }
    tok = __date_tpeek(t);
    if (__date_isKeywordZ(tok)) {
      __date_tnext(t);
      __date_tzSet(tz, 0);
    } else if (__date_isSymbol(tok, "+".charCodeAt(0)) || __date_isSymbol(tok, "-".charCodeAt(0))) {
      tz.sign = __date_tnext(t).value === "+".charCodeAt(0) ? 1 : -1;
      if (__date_isFixedNumber(__date_tpeek(t), 2 * __date_FieldDigits)) {
        var hourmin = __date_tnext(t).value, field = __intPow(10, __date_FieldDigits);
        var hour = Math.floor(hourmin / field), min = hourmin % field;
        if (!__date_between(hour, 0, __date_HoursPerDay - 1) || !__date_between(min, 0, __date_MinutesPerHour - 1)) return INVALID;
        tz.hour = hour;
        tz.minute = min;
      } else {
        tok = __date_tpeek(t);
        if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 0, __date_HoursPerDay - 1)) return INVALID;
        tz.hour = __date_tnext(t).value;
        if (!__date_tskip(t, ":".charCodeAt(0))) return INVALID;
        tok = __date_tpeek(t);
        if (!__date_isFixedNumber(tok, __date_FieldDigits) || !__date_between(tok.value, 0, __date_MinutesPerHour - 1)) return INVALID;
        tz.minute = __date_tnext(t).value;
      }
    }
    if (__date_tpeek(t).tag !== __date_T_END) return INVALID;
  }
  if (tz.hour === __date_kNone && time.index === 0) __date_tzSet(tz, 0);
  day.iso = true;
  return __date_token(__date_T_END, 0, -1);
}

// The fields [year, month, day, hour, minute, second, ms, utcOffset] of a
// date string, or null.
function __date_parseFields(s) {
  var t = __date_tokenizer(s);
  var tz = { sign: __date_kNone, hour: __date_kNone, minute: __date_kNone };
  var time = { comp: [0, 0, 0, 0], index: 0, hourOffset: __date_kNone };
  var day = { comp: [0, 0, 0], index: 0, namedMonth: __date_kNone, iso: false };
  var token = __date_parseES5(t, day, time, tz);
  if (token.tag === __date_T_INVALID) return null;
  var hasReadNumber = day.index !== 0;
  for (; token.tag !== __date_T_END; token = __date_tnext(t)) {
    if (token.tag === __date_T_NUMBER) {
      hasReadNumber = true;
      var n = token.value;
      if (__date_tskip(t, ":".charCodeAt(0))) {
        if (__date_tskip(t, ":".charCodeAt(0))) {
          if (time.index !== 0) return null;
          __date_timeAdd(time, n);
          __date_timeAdd(time, 0);
        } else {
          if (!__date_timeAdd(time, n)) return null;
          if (__date_isSymbol(__date_tpeek(t), ".".charCodeAt(0))) __date_tnext(t);
        }
      } else if (__date_tskip(t, ".".charCodeAt(0)) && __date_timeExpecting(time, n)) {
        __date_timeAdd(time, n);
        if (!__date_isNumber(__date_tpeek(t))) return null;
        var ms = __date_readMilliseconds(__date_tnext(t));
        if (ms < 0) return null;
        __date_timeAddFinal(time, ms);
      } else if (__date_tzExpecting(tz, n)) {
        tz.minute = n;
      } else if (__date_timeExpecting(time, n)) {
        __date_timeAddFinal(time, n);
        var peek = __date_tpeek(t);
        if (peek.tag !== __date_T_END && peek.tag !== __date_T_WS && !__date_isKeywordZ(peek) && !__date_isSign(peek)) return null;
      } else {
        if (!__date_dayAdd(day, n)) return null;
        __date_tskip(t, "-".charCodeAt(0));
      }
    } else if (token.tag >= 0) {
      var type = token.tag, value = token.value;
      if (type === __date_K_AMPM && time.index !== 0) {
        time.hourOffset = value;
      } else if (type === __date_K_MONTH) {
        day.namedMonth = value;
        __date_tskip(t, "-".charCodeAt(0));
      } else if (type === __date_K_TZ && hasReadNumber) {
        __date_tzSet(tz, value);
      } else {
        if (hasReadNumber) return null;
        if (__date_isNumber(__date_tpeek(t))) return null;
      }
    } else if (__date_isSign(token) && ((tz.hour === 0 && tz.minute === 0) || time.index !== 0)) {
      tz.sign = token.value === "-".charCodeAt(0) ? -1 : 1;
      var num = 0, length = 0;
      if (__date_isNumber(__date_tpeek(t))) {
        var nt = __date_tnext(t);
        length = nt.length;
        num = nt.value;
      }
      hasReadNumber = true;
      if (__date_isSymbol(__date_tpeek(t), ":".charCodeAt(0))) {
        tz.hour = num;
        tz.minute = __date_kNone;
      } else if (length >= 1 && length <= __date_FieldDigits) {
        tz.hour = num;
        tz.minute = 0;
      } else if (length > __date_FieldDigits && length <= 2 * __date_FieldDigits) {
        tz.hour = Math.floor(num / __intPow(10, __date_FieldDigits));
        tz.minute = num % __intPow(10, __date_FieldDigits);
      } else {
        return null;
      }
    } else if ((__date_isSign(token) || __date_isSymbol(token, ")".charCodeAt(0))) && hasReadNumber) {
      return null;
    }
  }
  var out = [0, 0, 0, 0, 0, 0, 0, 0];
  if (!__date_dayWrite(day, out) || !__date_timeWrite(time, out) || !__date_tzWrite(tz, out)) return null;
  return out;
}

function __date_dayWrite(d, out) {
  if (d.index < 1) return false;
  while (d.index < 3) d.comp[d.index++] = 1;
  var c = d.comp;
  var year = 0, month = __date_kNone, day = __date_kNone;
  if (d.namedMonth === __date_kNone) {
    if (d.iso || (d.index === 3 && !__date_between(c[0], 1, __date_MaxDaysInMonth))) {
      year = c[0];
      month = c[1];
      day = c[2];
    } else {
      month = c[0];
      day = c[1];
      if (d.index === 3) year = c[2];
    }
  } else {
    month = d.namedMonth;
    if (d.index === 1) {
      day = c[0];
    } else if (!__date_between(c[0], 1, __date_MaxDaysInMonth)) {
      year = c[0];
      day = c[1];
    } else {
      day = c[0];
      year = c[1];
    }
  }
  if (!d.iso) {
    // V8's DayComposer::Write: two-digit years 0..49 are 2000.., 50..99 are 1950..
    if (__date_between(year, 0, __date_TwoDigitYearPivot - 1)) year += __date_TwoDigitYearBase + __date_Century;
    else if (__date_between(year, __date_TwoDigitYearPivot, __date_TwoDigitYearLast)) year += __date_TwoDigitYearBase;
  }
  if (!__date_between(month, 1, __date_MonthsPerYear) || !__date_between(day, 1, __date_MaxDaysInMonth)) return false;
  out[0] = year;
  out[1] = month - 1;
  out[2] = day;
  return true;
}

function __date_timeWrite(tm, out) {
  while (tm.index < tm.comp.length) tm.comp[tm.index++] = 0;
  var hour = tm.comp[0], minute = tm.comp[1], second = tm.comp[2], ms = tm.comp[3];
  if (tm.hourOffset !== __date_kNone) {
    if (!__date_between(hour, 0, __date_HoursPerDay / 2)) return false;
    hour = hour % (__date_HoursPerDay / 2);
    hour += tm.hourOffset;
  }
  if (!__date_between(hour, 0, __date_HoursPerDay - 1) || !__date_between(minute, 0, __date_MinutesPerHour - 1) ||
    !__date_between(second, 0, __date_SecondsPerMinute - 1) || !__date_between(ms, 0, __date_msPerSecond - 1)) {
    if (hour !== __date_HoursPerDay || minute !== 0 || second !== 0 || ms !== 0) return false;
  }
  out[3] = hour;
  out[4] = minute;
  out[5] = second;
  out[6] = ms;
  return true;
}

function __date_tzWrite(tz, out) {
  if (tz.sign !== __date_kNone) {
    if (tz.hour === __date_kNone) tz.hour = 0;
    if (tz.minute === __date_kNone) tz.minute = 0;
    // unsigned 32-bit arithmetic, as V8's
    var u32 = __intPow(2, 32);
    var total = ((tz.hour * __date_SecondsPerHour) % u32 + (tz.minute * __date_SecondsPerMinute) % u32) % u32;
    if (total > __date_kSmiMax) return false;
    out[7] = tz.sign < 0 ? -total : total;
  } else {
    out[7] = NaN;
  }
  return true;
}

function __date_parse(s) {
  var f = __date_parseFields(s);
  if (f === null) return NaN;
  var date = __date_makeDate(__date_makeDay(f[0], f[1], f[2]), __date_makeTime(f[3], f[4], f[5], f[6]));
  if (f[7] !== f[7]) {
    if (!(date >= -__date_kMaxTimeBeforeUTCInMs && date <= __date_kMaxTimeBeforeUTCInMs)) return NaN;
  } else {
    date -= f[7] * __date_msPerSecond;
  }
  return __date_timeClip(date);
}

// ------------------------------------------------------------ formatting --

function __date_pad(n, width) {
  var s = String(n);
  while (s.length < width) s = "0" + s;
  return s;
}

// C's %0Nd: the sign counts toward the width
function __date_padSigned(n, width) {
  if (n < 0) return "-" + __date_pad(-n, width - 1);
  return __date_pad(n, width);
}

function __date_dateString(b) {
  return __date_WEEKDAYS[b.weekday] + " " + __date_MONTHS[b.month] + " " + __date_pad(b.day, __date_FieldDigits) + " " + __date_padSigned(b.year, b.year < 0 ? __date_YearDigits + 1 : __date_YearDigits);
}

function __date_timeString(b) {
  return __date_pad(b.hour, __date_FieldDigits) + ":" + __date_pad(b.minute, __date_FieldDigits) + ":" + __date_pad(b.second, __date_FieldDigits) + " GMT+0000 (" + __date_TZNAME + ")";
}

function __date_utcString(b) {
  return __date_WEEKDAYS[b.weekday] + ", " + __date_pad(b.day, __date_FieldDigits) + " " + __date_MONTHS[b.month] + " " + __date_padSigned(b.year, b.year < 0 ? __date_YearDigits + 1 : __date_YearDigits) + " " +
    __date_pad(b.hour, __date_FieldDigits) + ":" + __date_pad(b.minute, __date_FieldDigits) + ":" + __date_pad(b.second, __date_FieldDigits) + " GMT";
}

function __date_isoString(b) {
  var y;
  if (b.year >= 0 && b.year < __intPow(10, __date_YearDigits)) y = __date_pad(b.year, __date_YearDigits);
  else if (b.year < 0) y = "-" + __date_pad(-b.year, __date_ExpandedYearDigits);
  else y = "+" + __date_pad(b.year, __date_ExpandedYearDigits);
  return y + "-" + __date_pad(b.month + 1, __date_FieldDigits) + "-" + __date_pad(b.day, __date_FieldDigits) + "T" + __date_pad(b.hour, __date_FieldDigits) + ":" + __date_pad(b.minute, __date_FieldDigits) + ":" +
    __date_pad(b.second, __date_FieldDigits) + "." + __date_pad(b.ms, __date_MsDigits) + "Z";
}

// en-US, as ICU formats it: numeric month/day/year (the era year, so
// 1 BC is 1 and 2 BC is 2), and h:mm:ss AM/PM
function __date_localeDate(b) {
  return String(b.month + 1) + "/" + String(b.day) + "/" + String(b.year > 0 ? b.year : 1 - b.year);
}
function __date_localeTime(b) {
  var half = __date_HoursPerDay / 2, h = b.hour % half;
  if (h === 0) h = half;
  return String(h) + ":" + __date_pad(b.minute, __date_FieldDigits) + ":" + __date_pad(b.second, __date_FieldDigits) + " " + (b.hour < half ? "AM" : "PM");
}

// ------------------------------------------------------------- the class --

function __date_value(d, method) {
  if (typeof d === "object" && d !== null && __date_hasOwn.call(d, __date_SLOT)) return d[__date_SLOT];
  throw new TypeError("this is not a Date object.");
}

function __date_set(d, t) {
  if (!__date_hasOwn.call(d, __date_SLOT)) __setBuiltinTag(d, "Date");
  d[__date_SLOT] = t;
  return t;
}

function __date_now() {
  return __host("Date.now");
}

// OrdinaryToPrimitive(o, hint)
function __date_toPrimitive(o, hint) {
  if ((typeof o !== "object" || o === null) && typeof o !== "function") return o;
  var order = hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"];
  for (var i = 0; i < order.length; i++) {
    var f = o[order[i]];
    if (typeof f === "function") {
      var r = f.call(o);
      if ((typeof r !== "object" || r === null) && typeof r !== "function") return r;
    }
  }
  throw new TypeError("Cannot convert object to primitive value");
}

var __date_Date = function Date(year, month, date, hours, minutes, seconds, ms) {
  if (!(this instanceof __date_Date) || __date_hasOwn.call(this, __date_SLOT)) {
    var now = __date_now();
    return __date_dateString(__date_breakDown(now)) + " " + __date_timeString(__date_breakDown(now));
  }
  var argc = arguments.length, tv;
  if (argc === 0) tv = __date_timeClip(__date_now());
  else if (argc === 1) {
    var v = arguments[0];
    if (typeof v === "object" && v !== null && __date_hasOwn.call(v, __date_SLOT)) tv = v[__date_SLOT];
    else {
      v = __date_toPrimitive(v, "default");
      tv = typeof v === "string" ? __date_parse(v) : __date_timeClip(Number(v));
    }
  } else {
    var a = [NaN, NaN, 1, 0, 0, 0, 0];
    for (var i = 0; i < argc && i < a.length; i++) a[i] = Number(arguments[i]);
    if (a[0] === a[0]) {
      var y = __date_toInteger(a[0]);
      if (0 <= y && y <= __date_TwoDigitYearLast) a[0] = __date_TwoDigitYearBase + y;
    }
    tv = __date_fromLocal(__date_makeDate(__date_makeDay(a[0], a[1], a[2]), __date_makeTime(a[3], a[4], a[5], a[6])));
  }
  Object.defineProperty(this, __date_SLOT, { value: tv, writable: true, enumerable: false, configurable: false });
  __setBuiltinTag(this, "Date");
};

(function () {
  var D = __date_Date, P = D.prototype;
  Object.defineProperty(D, "prototype", { writable: false, enumerable: false, configurable: false });
  __define(P, "constructor", D);

  __define(D, "now", function now() {
    return __date_now();
  });
  __define(D, "parse", function parse(string) {
    return __date_parse(String(string));
  });
  __define(D, "UTC", function UTC(year, month, date, hours, minutes, seconds, ms) {
    var argc = arguments.length;
    var a = [NaN, 0, 1, 0, 0, 0, 0];
    for (var i = 0; i < argc && i < a.length; i++) a[i] = Number(arguments[i]);
    if (a[0] === a[0]) {
      var y = __date_toInteger(a[0]);
      if (0 <= y && y <= __date_TwoDigitYearLast) a[0] = __date_TwoDigitYearBase + y;
    }
    return __date_timeClip(__date_makeDate(__date_makeDay(a[0], a[1], a[2]), __date_makeTime(a[3], a[4], a[5], a[6])));
  });

  // strings
  __define(P, "toString", function toString() {
    var t = __date_value(this, "toString");
    if (t !== t) return "Invalid Date";
    var b = __date_breakDown(t);
    return __date_dateString(b) + " " + __date_timeString(b);
  });
  __define(P, "toDateString", function toDateString() {
    var t = __date_value(this, "toDateString");
    return t !== t ? "Invalid Date" : __date_dateString(__date_breakDown(t));
  });
  __define(P, "toTimeString", function toTimeString() {
    var t = __date_value(this, "toTimeString");
    return t !== t ? "Invalid Date" : __date_timeString(__date_breakDown(t));
  });
  __define(P, "toISOString", function toISOString() {
    var t = __date_value(this, "toISOString");
    if (t !== t) throw new RangeError("Invalid time value");
    return __date_isoString(__date_breakDown(t));
  });
  var toUTCString = function toUTCString() {
    var t = __date_value(this, "toUTCString");
    return t !== t ? "Invalid Date" : __date_utcString(__date_breakDown(t));
  };
  __define(P, "toUTCString", toUTCString);
  __define(P, "toGMTString", toUTCString);

  // getters
  function getter(name, field) {
    __define(P, name, function () {
      var t = __date_value(this, name);
      return t !== t ? NaN : __date_breakDown(t)[field];
    });
  }
  var fields = [["Date", "day"], ["Day", "weekday"], ["FullYear", "year"], ["Hours", "hour"], ["Milliseconds", "ms"], ["Minutes", "minute"], ["Month", "month"], ["Seconds", "second"]];
  for (var i = 0; i < fields.length; i++) {
    getter("get" + fields[i][0], fields[i][1]);
    getter("getUTC" + fields[i][0], fields[i][1]);
  }
  __define(P, "getTime", function getTime() {
    return __date_value(this, "getTime");
  });
  __define(P, "valueOf", function valueOf() {
    return __date_value(this, "valueOf");
  });
  __define(P, "getTimezoneOffset", function getTimezoneOffset() {
    var t = __date_value(this, "getTimezoneOffset");
    return t !== t ? NaN : 0;
  });
  __define(P, "getYear", function getYear() {
    var t = __date_value(this, "getYear");
    return t !== t ? NaN : __date_breakDown(t).year - __date_TwoDigitYearBase;
  });

  // setters (local time is UTC, so each local setter is its UTC one)
  __define(P, "setTime", function setTime(time) {
    __date_value(this, "setTime");
    return __date_set(this, __date_timeClip(Number(time)));
  });
  function timeSetter(name, first) {
    // first: index of the first field the arguments set (0 hours ..
    // 3 milliseconds); V8 converts the first argument always and the
    // others only when the date is valid
    var f = function () {
      var t = __date_value(this, name);
      var argc = arguments.length;
      var v0 = Number(arguments[0]);
      if (t !== t) return NaN;
      var b = __date_breakDown(t);
      var parts = [b.hour, b.minute, b.second, b.ms];
      parts[first] = v0;
      for (var k = 1; k < argc && first + k < parts.length; k++) parts[first + k] = Number(arguments[k]);
      return __date_set(this, __date_timeClip(__date_makeDate(b.days, __date_makeTime(parts[0], parts[1], parts[2], parts[3]))));
    };
    // the lengths of setHours (4), setMinutes (3), setSeconds (2), setMilliseconds (1)
    var g = f;
    if (first === 0) g = function (hour, min, sec, ms) { return f.apply(this, arguments); };
    else if (first === 1) g = function (min, sec, ms) { return f.apply(this, arguments); };
    else if (first === 2) g = function (sec, ms) { return f.apply(this, arguments); };
    else g = function (ms) { return f.apply(this, arguments); };
    __define(P, name, g);
  }
  var timeSetters = [["Hours", 0], ["Minutes", 1], ["Seconds", 2], ["Milliseconds", 3]];
  for (var j = 0; j < timeSetters.length; j++) {
    timeSetter("set" + timeSetters[j][0], timeSetters[j][1]);
    timeSetter("setUTC" + timeSetters[j][0], timeSetters[j][1]);
  }
  function setDate(name) {
    __define(P, name, function (date) {
      var t = __date_value(this, name);
      var dt = Number(date);
      if (t !== t) return NaN;
      var b = __date_breakDown(t);
      return __date_set(this, __date_timeClip(__date_makeDate(__date_makeDay(b.year, b.month, dt), b.inDay)));
    });
  }
  setDate("setDate");
  setDate("setUTCDate");
  function setMonth(name) {
    __define(P, name, function (month, date) {
      var t = __date_value(this, name);
      var m = Number(month);
      if (t !== t) return NaN;
      var b = __date_breakDown(t);
      var dt = arguments.length >= 2 ? Number(date) : b.day;
      return __date_set(this, __date_timeClip(__date_makeDate(__date_makeDay(b.year, m, dt), b.inDay)));
    });
  }
  setMonth("setMonth");
  setMonth("setUTCMonth");
  function setFullYear(name) {
    __define(P, name, function (year, month, date) {
      var t = __date_value(this, name);
      var y = Number(year), m = 0, dt = 1, inDay = 0;
      if (t === t) {
        var b = __date_breakDown(t);
        m = b.month;
        dt = b.day;
        inDay = b.inDay;
      }
      if (arguments.length >= 2) {
        m = Number(month);
        if (arguments.length >= 3) dt = Number(date);
      }
      return __date_set(this, __date_timeClip(__date_makeDate(__date_makeDay(y, m, dt), inDay)));
    });
  }
  setFullYear("setFullYear");
  setFullYear("setUTCFullYear");
  __define(P, "setYear", function setYear(year) {
    var t = __date_value(this, "setYear");
    var y = Number(year), m = 0, dt = 1, inDay = 0;
    if (y === y) {
      var yi = __date_toInteger(y);
      if (0 <= yi && yi <= __date_TwoDigitYearLast) y = __date_TwoDigitYearBase + yi;
    }
    if (t === t) {
      var b = __date_breakDown(t);
      m = b.month;
      dt = b.day;
      inDay = b.inDay;
    }
    return __date_set(this, __date_fromLocal(__date_makeDate(__date_makeDay(y, m, dt), inDay)));
  });

  __define(P, "toJSON", function toJSON(key) {
    if (this === undefined || this === null) throw new TypeError("Date.prototype.toJSON called on null or undefined");
    var o = typeof this === "object" || typeof this === "function" ? this : Object(this);
    var tv = __date_toPrimitive(o, "number");
    if (typeof tv === "number" && !__date_isFinite(tv)) return null;
    var f = o.toISOString;
    if (typeof f !== "function") throw new TypeError("toISOString is not a function");
    return f.call(o);
  });

  function localeDefault(locales, options) {
    return (locales === undefined || locales === "en-US") && options === undefined;
  }
  __define(P, "toLocaleString", function toLocaleString() {
    var t = __date_value(this, "toLocaleString");
    if (!localeDefault(arguments[0], arguments[1])) return __host("Intl", "Date.prototype.toLocaleString", t, arguments[0], arguments[1]);
    if (t !== t) return "Invalid Date";
    var b = __date_breakDown(t);
    return __date_localeDate(b) + ", " + __date_localeTime(b);
  });
  __define(P, "toLocaleDateString", function toLocaleDateString() {
    var t = __date_value(this, "toLocaleDateString");
    if (!localeDefault(arguments[0], arguments[1])) return __host("Intl", "Date.prototype.toLocaleDateString", t, arguments[0], arguments[1]);
    return t !== t ? "Invalid Date" : __date_localeDate(__date_breakDown(t));
  });
  __define(P, "toLocaleTimeString", function toLocaleTimeString() {
    var t = __date_value(this, "toLocaleTimeString");
    if (!localeDefault(arguments[0], arguments[1])) return __host("Intl", "Date.prototype.toLocaleTimeString", t, arguments[0], arguments[1]);
    return t !== t ? "Invalid Date" : __date_localeTime(__date_breakDown(t));
  });

  __define(globalThis, "Date", D);
})();

// Date.prototype[@@toPrimitive]: hint "default" is "string"
Object.defineProperty(__date_Date.prototype, Symbol.toPrimitive, {
  value: function (hint) {
    if ((typeof this !== "object" || this === null) && typeof this !== "function")
      throw new TypeError("Date.prototype [ @@toPrimitive ] called on non-object");
    if (hint === "string" || hint === "default") return __date_toPrimitive(this, "string");
    if (hint === "number") return __date_toPrimitive(this, "number");
    throw new TypeError("Invalid hint: " + String(hint));
  },
  writable: false, enumerable: false, configurable: true,
});
