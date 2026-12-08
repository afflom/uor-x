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
const __date_msPerSecond = 1000, __date_SecondsPerMinute = 60, __date_MinutesPerHour = 60, __date_HoursPerDay = 24;
const __date_SecondsPerHour = __date_SecondsPerMinute * __date_MinutesPerHour;
const __date_msPerMinute = __date_msPerSecond * __date_SecondsPerMinute;
const __date_msPerHour = __date_msPerMinute * __date_MinutesPerHour;
const __date_kMsPerDay = __date_msPerHour * __date_HoursPerDay;
// ECMA-262 21.4.1.1: a time value is within 10^8 days of the epoch
const __date_kMaxTimeInMs = 100000000 * __date_kMsPerDay;
// V8: a local time may be up to 30 days further out before ToUTC
const __date_kMaxTimeBeforeUTCInMs = __date_kMaxTimeInMs + 30 * __date_kMsPerDay;
// V8's Smi::kMaxValue (31-bit Smis)
var __date_kSmiMax = __intPow(2, 31) - 1;
// V8's DateCache::MakeDay: outside these a day is NaN; kYearDelta shifts years
// to a positive range whose start is a 400-year cycle boundary
const __date_kMinYear = -1000000, __date_kMaxYear = 1000000;
const __date_kMinMonth = -10000000, __date_kMaxMonth = 10000000;
const __date_kYearDelta = 399999;
var __date_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var __date_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var __date_TZNAME = "Coordinated Universal Time";
// the proleptic Gregorian calendar: 365 days a year, a leap day every 4
// years but every 100, yet every 400; the epoch is 1970-01-01, a Thursday
const __date_DaysPerYear = 365, __date_LeapCycle = 4, __date_Century = 100, __date_Era = 400;
const __date_EpochYear = 1970;
var __date_EpochWeekday = __date_WEEKDAYS.indexOf("Thu");
var __date_MonthsPerYear = __date_MONTHS.length, __date_DaysPerWeek = __date_WEEKDAYS.length;
// ECMA-262 MakeFullYear: years 0 to 99 are 1900 to 1999; a parsed date's
// two-digit year below half a century is the next century's (V8's DayComposer)
const __date_TwoDigitYearBase = 1900, __date_TwoDigitYearLast = 99;
var __date_TwoDigitYearPivot = __date_Century / 2;
// fields as the formats write them (ECMA-262 21.4.4.41, 21.4.1.32): two
// digits, years four (six when expanded), milliseconds three
const __date_FieldDigits = 2, __date_YearDigits = 4, __date_ExpandedYearDigits = 6;
var __date_MsDigits = String(__date_msPerSecond - 1).length;

// ------------------------------------------------------------ arithmetic --
// The hot paths read these in place, as expressions: x is finite when
// x - x === 0; an integer a's C quotient by b (truncating) is
// (a - a % b) / b, exact below 2^53, and its floored quotient by b > 0 is
// that of a less its floored remainder, ((a % b) + b) % b.

function __date_isFinite(x) {
  return x - x === 0;
}

// V8's DoubleToInteger: NaN to 0, otherwise toward zero (an integer is
// itself, -0 included)
function __date_toInteger(x) {
  if (x % 1 === 0) return x;
  if (x !== x) return 0;
  if (x - x !== 0) return x;
  return Math.trunc(x);
}

var __date_DAY_FROM_MONTH = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
var __date_DAY_FROM_MONTH_LEAP = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
var __date_MaxDaysInMonth = __date_DAY_FROM_MONTH[1]; // January's 31
// days in 4 years, a century and an era (400 years)
var __date_DaysPer4Years = __date_LeapCycle * __date_DaysPerYear + 1;
var __date_DaysPerCentury = __date_Century * __date_DaysPerYear + __date_Century / __date_LeapCycle - 1;
var __date_DaysPerEra = __date_Era * __date_DaysPerYear + __date_Era / __date_LeapCycle - __date_Era / __date_Century + 1;

// the days before a year shifted by kYearDelta, from the shifted year 0; the
// epoch's year's is kBaseDay
function __date_daysFromShiftedYear(yd) {
  return __date_DaysPerYear * yd + (yd - yd % __date_LeapCycle) / __date_LeapCycle - (yd - yd % __date_Century) / __date_Century + (yd - yd % __date_Era) / __date_Era;
}
var __date_kBaseDay = __date_daysFromShiftedYear(__date_EpochYear + __date_kYearDelta);

// V8's MakeDay
function __date_makeDay(year, month, date) {
  if (__date_kMinYear <= year && year <= __date_kMaxYear && __date_kMinMonth <= month && month <= __date_kMaxMonth && date - date === 0) {
    var y = year % 1 === 0 ? year : Math.trunc(year), m = month % 1 === 0 ? month : Math.trunc(month);
    var mr = m % __date_MonthsPerYear;
    y += (m - mr) / __date_MonthsPerYear;
    m = mr;
    if (m < 0) {
      m += __date_MonthsPerYear;
      y -= 1;
    }
    var dayFromYear = __date_daysFromShiftedYear(y + __date_kYearDelta) - __date_kBaseDay;
    if (y % __date_LeapCycle !== 0 || (y % __date_Century === 0 && y % __date_Era !== 0)) dayFromYear += __date_DAY_FROM_MONTH[m];
    else dayFromYear += __date_DAY_FROM_MONTH_LEAP[m];
    return dayFromYear - 1 + (date % 1 === 0 ? date : Math.trunc(date));
  }
  return NaN;
}

// V8's MakeTime
function __date_makeTime(hour, min, sec, ms) {
  if (hour - hour === 0 && min - min === 0 && sec - sec === 0 && ms - ms === 0) {
    return (hour % 1 === 0 ? hour : Math.trunc(hour)) * __date_msPerHour + (min % 1 === 0 ? min : Math.trunc(min)) * __date_msPerMinute +
      (sec % 1 === 0 ? sec : Math.trunc(sec)) * __date_msPerSecond + (ms % 1 === 0 ? ms : Math.trunc(ms));
  }
  return NaN;
}

function __date_makeDate(day, time) {
  if (day - day === 0 && time - time === 0) return time + day * __date_kMsPerDay;
  return NaN;
}

function __date_timeClip(t) {
  if (-__date_kMaxTimeInMs <= t && t <= __date_kMaxTimeInMs) return (t % 1 === 0 ? t : Math.trunc(t)) + 0;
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

// The fields of a valid time value t (an integer). Every quotient here is of
// integers, floored by the remainder (see arithmetic). A getter, a format
// and a setter each break the time down, and a program reads one date's
// fields together, so the last time's fields are kept: they are never
// written.
var __date_lastTime = NaN, __date_lastFields = null;
function __date_breakDown(t) {
  if (t === __date_lastTime) return __date_lastFields;
  var inDay = ((t % __date_kMsPerDay) + __date_kMsPerDay) % __date_kMsPerDay;
  var days = (t - inDay) / __date_kMsPerDay;
  var z = days + __date_EpochFromMarchCivil;
  var doe = ((z % __date_DaysPerEra) + __date_DaysPerEra) % __date_DaysPerEra;
  var era = (z - doe) / __date_DaysPerEra;
  var yoeDays = doe - (doe - doe % (__date_DaysPer4Years - 1)) / (__date_DaysPer4Years - 1) + (doe - doe % __date_DaysPerCentury) / __date_DaysPerCentury -
    (doe - doe % (__date_DaysPerEra - 1)) / (__date_DaysPerEra - 1);
  var yoe = (yoeDays - yoeDays % __date_DaysPerYear) / __date_DaysPerYear;
  var doy = doe - (__date_DaysPerYear * yoe + (yoe - yoe % __date_LeapCycle) / __date_LeapCycle - (yoe - yoe % __date_Century) / __date_Century);
  var mpDays = __date_MarchMonths * doy + 2, mp = (mpDays - mpDays % __date_MarchSpan) / __date_MarchSpan;
  var dayDays = __date_MarchSpan * mp + 2;
  var day = doy - (dayDays - dayDays % __date_MarchMonths) / __date_MarchMonths + 1;
  var month = mp < __date_MonthsPerYear - __date_March ? mp + __date_March : mp - (__date_MonthsPerYear - __date_March);
  var year = yoe + era * __date_Era + (month < __date_March ? 1 : 0);
  var wd = (((days + __date_EpochWeekday) % __date_DaysPerWeek) + __date_DaysPerWeek) % __date_DaysPerWeek;
  var ms = inDay % __date_msPerSecond, inSecond = (inDay - ms) / __date_msPerSecond;
  var second = inSecond % __date_SecondsPerMinute, inMinute = (inSecond - second) / __date_SecondsPerMinute;
  var minute = inMinute % __date_MinutesPerHour;
  __date_lastFields = {
    days: days,
    inDay: inDay,
    year: year,
    month: month,
    day: day,
    weekday: wd,
    hour: (inMinute - minute) / __date_MinutesPerHour,
    minute: minute,
    second: second,
    ms: ms,
  };
  __date_lastTime = t;
  return __date_lastFields;
}

// ---------------------------------------------------------------- parser --
// A port of V8's DateParser. Characters are read as code units; code 0
// (and the end) is the end of input, as in V8.

// A unit of a word: from "A" up, and no ECMA-262 WhiteSpace, which is
// __isSpace (native) but LineTerminator; from "A" up those are LS and PS.
// Below U+0080 every unit from "A" up is a word's (ASCII's white space is
// below "A"), so only a unit from U+0080 up asks __isSpace.
const __date_ASCII_END = "\u0080".charCodeAt(0);
function __date_isWordUnit(c) {
  return c >= "A".charCodeAt(0) && (c < __date_ASCII_END || !__isSpace(c) || c === " ".charCodeAt(0) || c === " ".charCodeAt(0));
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
const __date_kPrefixLength = 3;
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

// V8's DateParser: a numeral keeps its first kMaxSignificantDigits digits
const __date_kMaxSignificantDigits = 9;
// a field of two digits, as a number of four is read as two: its scale
var __date_FieldScale = __intPow(10, __date_FieldDigits);

// V8's DateStringTokenizer, run over the whole string at once: a token
// depends on the text alone, never on the parser, so the parser reads the
// same tokens from the list. Code 0 is the end of input, as in V8, and so is
// the end of the string: the units read are the string's, then a code 0. A
// token is { tag, length, value }.
function __date_tokens(s) {
  var units = __codeUnits(s + "\u0000"), tokens = [], i = 0, ch = units[0];
  while (ch !== 0) {
    var pre = i;
    if (ch >= "0".charCodeAt(0) && ch <= "9".charCodeAt(0)) {
      var n = 0, digits = 0;
      while (ch === "0".charCodeAt(0)) ch = units[++i];
      while (ch >= "0".charCodeAt(0) && ch <= "9".charCodeAt(0)) {
        if (digits < __date_kMaxSignificantDigits) n = n * 10 + ch - "0".charCodeAt(0);
        digits++;
        ch = units[++i];
      }
      tokens.push({ tag: __date_T_NUMBER, length: i - pre, value: n });
    } else if (ch === ":".charCodeAt(0) || ch === "-".charCodeAt(0) || ch === "+".charCodeAt(0) || ch === ".".charCodeAt(0) || ch === ")".charCodeAt(0)) {
      tokens.push({ tag: __date_T_SYMBOL, length: 1, value: ch });
      ch = units[++i];
    } else if (__date_isWordUnit(ch)) {
      // V8 lowers a unit by ch | 32, ASCII's case bit
      var p0 = ch | ("a".charCodeAt(0) - "A".charCodeAt(0)), p1 = 0, p2 = 0;
      ch = units[++i];
      if (__date_isWordUnit(ch)) {
        p1 = ch | ("a".charCodeAt(0) - "A".charCodeAt(0));
        ch = units[++i];
        if (__date_isWordUnit(ch)) {
          p2 = ch | ("a".charCodeAt(0) - "A".charCodeAt(0));
          ch = units[++i];
          while (__date_isWordUnit(ch)) ch = units[++i];
        }
      }
      var len = i - pre, kw = __date_KEYWORD_OF[__date_prefixKey(p0, p1, p2)];
      if (kw !== undefined && (len <= __date_kPrefixLength || kw[1] === __date_K_MONTH)) tokens.push({ tag: kw[1], length: len, value: kw[2] });
      else tokens.push({ tag: __date_K_INVALID, length: len, value: 0 });
    } else if (__isSpace(ch)) {
      tokens.push({ tag: __date_T_WS, length: 1, value: -1 });
      ch = units[++i];
    } else if (ch === "(".charCodeAt(0)) {
      var balance = 0;
      do {
        if (ch === ")".charCodeAt(0)) --balance;
        else if (ch === "(".charCodeAt(0)) ++balance;
        ch = units[++i];
      } while (balance > 0 && ch !== 0);
      tokens.push({ tag: __date_T_UNKNOWN, length: 1, value: -1 });
    } else {
      tokens.push({ tag: __date_T_UNKNOWN, length: 1, value: -1 });
      ch = units[++i];
    }
  }
  tokens.push({ tag: __date_T_END, length: 0, value: -1 });
  return tokens;
}

// The parser's place in the tokens, t.at: reading the token there (tok =
// t.tokens[t.at]) and taking it (t.at++), except the end of input, which
// stays. The parser reads its tokens' fields in place.
function __date_tnext(t) {
  var tok = t.tokens[t.at];
  if (tok.tag !== __date_T_END) t.at++;
  return tok;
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
  return n >= 0 && ((tm.index === 1 && n < __date_MinutesPerHour) || (tm.index === 2 && n < __date_SecondsPerMinute) || (tm.index === 3 && n < __date_msPerSecond));
}
function __date_tzSet(tz, hours) {
  tz.sign = hours < 0 ? -1 : 1;
  tz.hour = hours * tz.sign;
  tz.minute = 0;
}
function __date_dayAdd(day, n) {
  if (day.index < day.comp.length) {
    day.comp[day.index++] = n;
    return true;
  }
  return false;
}

// The ES5 format: its composers are empty, so each field goes in its place.
function __date_parseES5(t, day, time, tz) {
  var toks = t.tokens, tok = toks[t.at];
  if (tok.tag === __date_T_SYMBOL && (tok.value === "-".charCodeAt(0) || tok.value === "+".charCodeAt(0))) {
    var signTok = tok;
    tok = toks[++t.at];
    if (tok.tag !== __date_T_NUMBER || tok.length !== __date_ExpandedYearDigits) return signTok;
    t.at++;
    if (signTok.value === "-".charCodeAt(0) && tok.value === 0) return signTok;
    day.comp[day.index++] = signTok.value === "-".charCodeAt(0) ? -tok.value : tok.value;
  } else if (tok.tag === __date_T_NUMBER && tok.length === __date_YearDigits) {
    t.at++;
    day.comp[day.index++] = tok.value;
  } else {
    return __date_tnext(t);
  }
  tok = toks[t.at];
  if (tok.tag === __date_T_SYMBOL && tok.value === "-".charCodeAt(0)) {
    tok = toks[++t.at];
    if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value < 1 || tok.value > __date_MonthsPerYear) return __date_tnext(t);
    t.at++;
    day.comp[day.index++] = tok.value;
    tok = toks[t.at];
    if (tok.tag === __date_T_SYMBOL && tok.value === "-".charCodeAt(0)) {
      tok = toks[++t.at];
      if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value < 1 || tok.value > __date_MaxDaysInMonth) return __date_tnext(t);
      t.at++;
      day.comp[day.index++] = tok.value;
      tok = toks[t.at];
    }
  }
  if (tok.tag !== __date_K_TSEP) {
    if (tok.tag !== __date_T_END) return __date_tnext(t);
  } else {
    var INVALID = { tag: __date_T_INVALID, length: 0, value: -1 };
    tok = toks[++t.at];
    if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value > __date_HoursPerDay) return INVALID;
    var hourIs24 = tok.value === __date_HoursPerDay;
    t.at++;
    time.comp[time.index++] = tok.value;
    tok = toks[t.at];
    if (tok.tag !== __date_T_SYMBOL || tok.value !== ":".charCodeAt(0)) return INVALID;
    tok = toks[++t.at];
    if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value >= __date_MinutesPerHour || (hourIs24 && tok.value > 0)) return INVALID;
    t.at++;
    time.comp[time.index++] = tok.value;
    tok = toks[t.at];
    if (tok.tag === __date_T_SYMBOL && tok.value === ":".charCodeAt(0)) {
      tok = toks[++t.at];
      if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value >= __date_SecondsPerMinute || (hourIs24 && tok.value > 0)) return INVALID;
      t.at++;
      time.comp[time.index++] = tok.value;
      tok = toks[t.at];
      if (tok.tag === __date_T_SYMBOL && tok.value === ".".charCodeAt(0)) {
        tok = toks[++t.at];
        if (tok.tag !== __date_T_NUMBER || (hourIs24 && tok.value > 0)) return INVALID;
        t.at++;
        time.comp[time.index++] = __date_readMilliseconds(tok);
        tok = toks[t.at];
      }
    }
    if (tok.tag === __date_K_TZ && tok.length === 1 && tok.value === 0) {
      t.at++;
      __date_tzSet(tz, 0);
    } else if (tok.tag === __date_T_SYMBOL && (tok.value === "+".charCodeAt(0) || tok.value === "-".charCodeAt(0))) {
      tz.sign = tok.value === "+".charCodeAt(0) ? 1 : -1;
      tok = toks[++t.at];
      if (tok.tag === __date_T_NUMBER && tok.length === 2 * __date_FieldDigits) {
        t.at++;
        var min = tok.value % __date_FieldScale, hour = (tok.value - min) / __date_FieldScale;
        if (hour >= __date_HoursPerDay || min >= __date_MinutesPerHour) return INVALID;
        tz.hour = hour;
        tz.minute = min;
      } else {
        if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value >= __date_HoursPerDay) return INVALID;
        t.at++;
        tz.hour = tok.value;
        tok = toks[t.at];
        if (tok.tag !== __date_T_SYMBOL || tok.value !== ":".charCodeAt(0)) return INVALID;
        tok = toks[++t.at];
        if (tok.tag !== __date_T_NUMBER || tok.length !== __date_FieldDigits || tok.value >= __date_MinutesPerHour) return INVALID;
        t.at++;
        tz.minute = tok.value;
      }
    }
    if (toks[t.at].tag !== __date_T_END) return INVALID;
  }
  if (tz.hour === __date_kNone && time.index === 0) __date_tzSet(tz, 0);
  day.iso = true;
  return { tag: __date_T_END, length: 0, value: -1 };
}

// The fields [year, month, day, hour, minute, second, ms, utcOffset] of a
// date string, or null.
function __date_parseFields(s) {
  var t = { tokens: __date_tokens(s), at: 0 }, toks = t.tokens;
  var tz = { sign: __date_kNone, hour: __date_kNone, minute: __date_kNone };
  var time = { comp: [0, 0, 0, 0], index: 0, hourOffset: __date_kNone };
  var day = { comp: [0, 0, 0], index: 0, namedMonth: __date_kNone, iso: false };
  var token = __date_parseES5(t, day, time, tz);
  if (token.tag === __date_T_INVALID) return null;
  var hasReadNumber = day.index !== 0;
  while (token.tag !== __date_T_END) {
    var next = toks[t.at];
    if (token.tag === __date_T_NUMBER) {
      hasReadNumber = true;
      var n = token.value;
      var colon = next.tag === __date_T_SYMBOL && next.value === ":".charCodeAt(0);
      var dot = next.tag === __date_T_SYMBOL && next.value === ".".charCodeAt(0);
      if (colon || dot) next = toks[++t.at];
      if (colon) {
        if (next.tag === __date_T_SYMBOL && next.value === ":".charCodeAt(0)) {
          t.at++;
          if (time.index !== 0) return null;
          __date_timeAdd(time, n);
          __date_timeAdd(time, 0);
        } else {
          if (!__date_timeAdd(time, n)) return null;
          if (next.tag === __date_T_SYMBOL && next.value === ".".charCodeAt(0)) t.at++;
        }
      } else if (dot && __date_timeExpecting(time, n)) {
        __date_timeAdd(time, n);
        if (next.tag !== __date_T_NUMBER) return null;
        t.at++;
        var ms = __date_readMilliseconds(next);
        if (ms < 0) return null;
        __date_timeAddFinal(time, ms);
      } else if (tz.hour !== __date_kNone && tz.minute === __date_kNone && n >= 0 && n < __date_MinutesPerHour) {
        tz.minute = n;
      } else if (__date_timeExpecting(time, n)) {
        __date_timeAddFinal(time, n);
        if (next.tag !== __date_T_END && next.tag !== __date_T_WS && !(next.tag === __date_K_TZ && next.length === 1 && next.value === 0) &&
          !(next.tag === __date_T_SYMBOL && (next.value === "-".charCodeAt(0) || next.value === "+".charCodeAt(0)))) return null;
      } else {
        if (!__date_dayAdd(day, n)) return null;
        if (next.tag === __date_T_SYMBOL && next.value === "-".charCodeAt(0)) t.at++;
      }
    } else if (token.tag >= 0) {
      var type = token.tag, value = token.value;
      if (type === __date_K_AMPM && time.index !== 0) {
        time.hourOffset = value;
      } else if (type === __date_K_MONTH) {
        day.namedMonth = value;
        if (next.tag === __date_T_SYMBOL && next.value === "-".charCodeAt(0)) t.at++;
      } else if (type === __date_K_TZ && hasReadNumber) {
        __date_tzSet(tz, value);
      } else {
        if (hasReadNumber) return null;
        if (next.tag === __date_T_NUMBER) return null;
      }
    } else if (token.tag === __date_T_SYMBOL && (token.value === "-".charCodeAt(0) || token.value === "+".charCodeAt(0)) &&
      ((tz.hour === 0 && tz.minute === 0) || time.index !== 0)) {
      tz.sign = token.value === "-".charCodeAt(0) ? -1 : 1;
      var num = 0, length = 0;
      if (next.tag === __date_T_NUMBER) {
        length = next.length;
        num = next.value;
        next = toks[++t.at];
      }
      hasReadNumber = true;
      if (next.tag === __date_T_SYMBOL && next.value === ":".charCodeAt(0)) {
        tz.hour = num;
        tz.minute = __date_kNone;
      } else if (length >= 1 && length <= __date_FieldDigits) {
        tz.hour = num;
        tz.minute = 0;
      } else if (length > __date_FieldDigits && length <= 2 * __date_FieldDigits) {
        tz.minute = num % __date_FieldScale;
        tz.hour = (num - tz.minute) / __date_FieldScale;
      } else {
        return null;
      }
    } else if (token.tag === __date_T_SYMBOL && (token.value === "-".charCodeAt(0) || token.value === "+".charCodeAt(0) || token.value === ")".charCodeAt(0)) && hasReadNumber) {
      return null;
    }
    token = __date_tnext(t);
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
    if (d.iso || (d.index === 3 && (c[0] < 1 || c[0] > __date_MaxDaysInMonth))) {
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
    } else if (c[0] < 1 || c[0] > __date_MaxDaysInMonth) {
      year = c[0];
      day = c[1];
    } else {
      day = c[0];
      year = c[1];
    }
  }
  if (!d.iso) {
    // V8's DayComposer::Write: two-digit years 0..49 are 2000.., 50..99 are 1950..
    if (year >= 0 && year < __date_TwoDigitYearPivot) year += __date_TwoDigitYearBase + __date_Century;
    else if (year >= __date_TwoDigitYearPivot && year <= __date_TwoDigitYearLast) year += __date_TwoDigitYearBase;
  }
  if (!(month >= 1 && month <= __date_MonthsPerYear) || !(day >= 1 && day <= __date_MaxDaysInMonth)) return false;
  out[0] = year;
  out[1] = month - 1;
  out[2] = day;
  return true;
}

function __date_timeWrite(tm, out) {
  while (tm.index < tm.comp.length) tm.comp[tm.index++] = 0;
  var hour = tm.comp[0], minute = tm.comp[1], second = tm.comp[2], ms = tm.comp[3];
  if (tm.hourOffset !== __date_kNone) {
    if (!(hour >= 0 && hour <= __date_HoursPerDay / 2)) return false;
    hour = hour % (__date_HoursPerDay / 2);
    hour += tm.hourOffset;
  }
  if (!(hour >= 0 && hour < __date_HoursPerDay) || !(minute >= 0 && minute < __date_MinutesPerHour) ||
    !(second >= 0 && second < __date_SecondsPerMinute) || !(ms >= 0 && ms < __date_msPerSecond)) {
    if (hour !== __date_HoursPerDay || minute !== 0 || second !== 0 || ms !== 0) return false;
  }
  out[3] = hour;
  out[4] = minute;
  out[5] = second;
  out[6] = ms;
  return true;
}

var __date_U32 = __intPow(2, 32);
function __date_tzWrite(tz, out) {
  if (tz.sign !== __date_kNone) {
    if (tz.hour === __date_kNone) tz.hour = 0;
    if (tz.minute === __date_kNone) tz.minute = 0;
    // unsigned 32-bit arithmetic, as V8's
    var total = ((tz.hour * __date_SecondsPerHour) % __date_U32 + (tz.minute * __date_SecondsPerMinute) % __date_U32) % __date_U32;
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
  var s = "" + n;
  while (s.length < width) s = "0" + s;
  return s;
}
// a field of __date_FieldDigits (0 to 99) is padded in place: the "0" a
// field below FieldPadBelow takes, then the field
var __date_FieldPadBelow = __intPow(10, __date_FieldDigits - 1);
// the first year an ISO string writes expanded
var __date_YearLimit = __intPow(10, __date_YearDigits);

// a year as C's %04d writes it: the sign counts toward the width
function __date_yearString(year) {
  return year < 0 ? "-" + __date_pad(-year, __date_YearDigits) : __date_pad(year, __date_YearDigits);
}

function __date_dateString(b) {
  return __date_WEEKDAYS[b.weekday] + " " + __date_MONTHS[b.month] + " " + (b.day < __date_FieldPadBelow ? "0" : "") + b.day + " " + __date_yearString(b.year);
}

// hh:mm:ss
function __date_clockString(b) {
  return (b.hour < __date_FieldPadBelow ? "0" : "") + b.hour + ":" + (b.minute < __date_FieldPadBelow ? "0" : "") + b.minute + ":" +
    (b.second < __date_FieldPadBelow ? "0" : "") + b.second;
}

function __date_timeString(b) {
  return __date_clockString(b) + " GMT+0000 (" + __date_TZNAME + ")";
}

function __date_utcString(b) {
  return __date_WEEKDAYS[b.weekday] + ", " + (b.day < __date_FieldPadBelow ? "0" : "") + b.day + " " + __date_MONTHS[b.month] + " " + __date_yearString(b.year) + " " +
    __date_clockString(b) + " GMT";
}

function __date_isoString(b) {
  var y, month = b.month + 1;
  if (b.year >= 0 && b.year < __date_YearLimit) y = __date_pad(b.year, __date_YearDigits);
  else if (b.year < 0) y = "-" + __date_pad(-b.year, __date_ExpandedYearDigits);
  else y = "+" + __date_pad(b.year, __date_ExpandedYearDigits);
  return y + "-" + (month < __date_FieldPadBelow ? "0" : "") + month + "-" + (b.day < __date_FieldPadBelow ? "0" : "") + b.day + "T" + __date_clockString(b) + "." +
    __date_pad(b.ms, __date_MsDigits) + "Z";
}

// en-US, as ICU formats it: numeric month/day/year (the era year, so
// 1 BC is 1 and 2 BC is 2), and h:mm:ss AM/PM
function __date_localeDate(b) {
  return (b.month + 1) + "/" + b.day + "/" + (b.year > 0 ? b.year : 1 - b.year);
}
function __date_localeTime(b) {
  var half = __date_HoursPerDay / 2, h = b.hour % half;
  if (h === 0) h = half;
  return h + ":" + (b.minute < __date_FieldPadBelow ? "0" : "") + b.minute + ":" + (b.second < __date_FieldPadBelow ? "0" : "") + b.second + " " + (b.hour < half ? "AM" : "PM");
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
