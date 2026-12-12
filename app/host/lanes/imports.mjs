// The host's side of a lowered package's imports (docs/completeness.md C10): the answerers for what the import
// register (rust/intake/src/imports.rs, rust/intake/IMPORTS.md) gives to the host, for a program to run
// deterministically from its request.
//
// `openImports(host, kernel, request)` gives `{ answer, report }`. `answer` is the drive's (reference.mjs `drive`):
// it is given a waiting lane's operation, arguments, state and index and gives the effect's result. `report(index)`
// is what the host saw of a lane: its stdout and stderr bytes, and how the host ended it (`exit` with a status,
// `abort`, or `refused` naming the import), if it did. `host` is the lowered package's `host` (uorx-lower: the imports
// with their effects and signatures, the types their arguments point at with rustc's layouts, the libc constants,
// the operations), `kernel` its kernel (as a model-eval value, for the statics an argument may point into).
//
// The request: `args` (the program's arguments, its name first), `env` (`NAME=value` strings), `stdin` (bytes),
// `clock` ({ realtime, monotonic }: nanoseconds each clock reads), `utcOffset` (the local time zone: seconds east of
// UTC, 0 by default), `seed` (bytes: the randomness `getrandom` answers is
// BLAKE3's extended output of the seed, read in order). Every answer is a function of the request and of the lane's own
// state, so every width gets the same answers.
//
// A host import's writes come back to the lane as `data` answers (the operation's chunks of the bytes the import
// wrote, `region`, `offset`, `size`), which the lowering stores. An import the host does not return from (`exit`,
// `abort`, a refused import) ends the lane with the fault `terminated`, and `report` says why.
import { blake3 } from "prism-code";
import { ctor, items } from "./value.mjs";

const BYTE_BITS = 8n;
const BYTE_RADIX = 1n << BYTE_BITS;
const TEXT = new TextEncoder();

const VALUE = "Rule::Value.";
const word = (n) => ctor(`${VALUE}word`, n);
const loose = (n) => ctor(`${VALUE}loose`, n);
const pointer = (allocation, offset) => ctor(`${VALUE}pointer`, allocation, offset);
const terminated = { outcome: ctor("Rule::Outcome.faulted", ctor("Rule::Fault.terminated")) };

/** The little-endian natural number of `bytes`. */
const littleEndian = (bytes) => bytes.reduceRight((acc, b) => acc * BYTE_RADIX + BigInt(b), 0n);
/** `n` as `count` little-endian bytes (two's complement for a negative `n`). */
function bytesOf(n, count) {
  const out = new Uint8Array(count);
  let v = BigInt.asUintN(Number(BigInt(count) * BYTE_BITS), BigInt(n));
  for (let i = 0; i < count; i++, v >>= BYTE_BITS) out[i] = Number(v % BYTE_RADIX);
  return out;
}

// ---- the civil calendar (proleptic Gregorian), for local time ----

const SECONDS_PER_MINUTE = 60n;
const MINUTES_PER_HOUR = 60n;
const SECONDS_PER_HOUR = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;
const HOURS_PER_DAY = 24n;
const SECONDS_PER_DAY = SECONDS_PER_HOUR * HOURS_PER_DAY;
const DAYS_PER_WEEK = 7n;
/** The weekday of 1 January 1970 (Sunday is 0): a Thursday. */
const EPOCH_WEEKDAY = 4n;
/** `struct tm`'s years count from 1900 (C's `tm_year`). */
const TM_YEAR_BASE = 1900n;
/** A Gregorian era: 400 years, 146097 days, after which the calendar repeats. */
const YEARS_PER_ERA = 400n;
const DAYS_PER_ERA = 146097n;
/** Days in a common year, and in the four-, hundred- and four-hundred-year cycles less one day (the leap rules). */
const DAYS_PER_YEAR = 365n;
const LEAP_EVERY = 4n;
const CENTURY = 100n;
/** The calendar counted from 1 March (so a leap day ends a year): days from 0000-03-01 to 1970-01-01. */
const MARCH_EPOCH_DAYS = 719468n;
/** Days from 1 March to 1 January, and from 1 January to 1 March in a common year. */
const MARCH_TO_JANUARY = 306n;
const JANUARY_TO_MARCH = 59n;
/** Months from March: their lengths (31, 30, 31, 30, 31 repeating) give a month as (5 * day + 2) / 153. */
const MONTH_SPAN_DAYS = 153n;
const MONTH_SPAN_MONTHS = 5n;
/** The rounding that places each month's first day in that formula. */
const MONTH_ROUNDING = 2n;
const MONTHS_FROM_MARCH = 10n;
const MONTHS_PER_YEAR = 12n;
const MARCH = 3n;

const floorDiv = (a, b) => (a >= 0n ? a / b : -((-a + b - 1n) / b));
const leap = (y) => (y % LEAP_EVERY === 0n && y % CENTURY !== 0n) || y % (CENTURY * LEAP_EVERY) === 0n;

/** The civil date and time of `seconds` after the epoch (H. Hinnant's days-from-civil, inverted). */
function civil(seconds) {
  const days = floorDiv(seconds, SECONDS_PER_DAY);
  const second = seconds - days * SECONDS_PER_DAY;
  const z = days + MARCH_EPOCH_DAYS;
  const era = floorDiv(z, DAYS_PER_ERA);
  const dayOfEra = z - era * DAYS_PER_ERA;
  const fourYears = DAYS_PER_YEAR * LEAP_EVERY;
  const centuryDays = DAYS_PER_YEAR * CENTURY + CENTURY / LEAP_EVERY - 1n;
  const yearOfEra = (dayOfEra - dayOfEra / fourYears + dayOfEra / centuryDays - dayOfEra / (DAYS_PER_ERA - 1n)) / DAYS_PER_YEAR;
  const dayOfYear = dayOfEra - (DAYS_PER_YEAR * yearOfEra + yearOfEra / LEAP_EVERY - yearOfEra / CENTURY);
  const monthFromMarch = (MONTH_SPAN_MONTHS * dayOfYear + MONTH_ROUNDING) / MONTH_SPAN_DAYS;
  const day = dayOfYear - (MONTH_SPAN_DAYS * monthFromMarch + MONTH_ROUNDING) / MONTH_SPAN_MONTHS + 1n;
  const month = monthFromMarch < MONTHS_FROM_MARCH ? monthFromMarch + MARCH : monthFromMarch + MARCH - MONTHS_PER_YEAR;
  const year = yearOfEra + era * YEARS_PER_ERA + (month < MARCH ? 1n : 0n);
  const yearDay = month < MARCH ? dayOfYear - MARCH_TO_JANUARY : dayOfYear + JANUARY_TO_MARCH + (leap(year) ? 1n : 0n);
  const weekday = ((days + EPOCH_WEEKDAY) % DAYS_PER_WEEK + DAYS_PER_WEEK) % DAYS_PER_WEEK;
  return { year, month, day, weekday, yearDay, second };
}

/** The answerers over a lowered package's `host` description, `kernel` and a request. */
export function openImports(host, kernel, request = {}) {
  const { imports, types, operations } = host;
  const given = (name) => {
    const v = host.constants[name];
    if (v === undefined) throw new Error(`the intake gives no libc constant ${name}`);
    return v;
  };
  const constant = (name) => BigInt(given(name));
  /** Whether the argument `v` is the libc constant `name`: the number, or the address of the foreign static the
   * target's libc defines it as (wasi-libc's clocks are `&_CLOCK_MONOTONIC`), by the static's allocation. */
  const isConstant = (v, name, symbol, n) => {
    const c = given(name);
    if (typeof c === "string") return v.c !== `${VALUE}pointer` && integer(symbol, n, v) === BigInt(c);
    const allocation = host.statics[c.static];
    return v.c === `${VALUE}pointer` && allocation !== undefined && v.a[0] === BigInt(allocation) && v.a[1] === 0n;
  };
  const page = BigInt(host.page);
  const statics = items(kernel.fields.statics);
  const args = request.args ?? [];
  const env = request.env ?? [];
  const stdin = request.stdin ?? new Uint8Array();
  const clock = { realtime: 0n, monotonic: 0n, ...(request.clock ?? {}) };
  const seed = request.seed ?? new Uint8Array();
  const utcOffset = BigInt(request.utcOffset ?? 0);
  const lanes = new Map();
  const state = (index) => {
    if (!lanes.has(index)) {
      lanes.set(index, { stdout: [], stderr: [], pending: [], stdinAt: 0, randomAt: 0, keys: 0n, ended: null });
    }
    return lanes.get(index);
  };

  // ---- the lane's memory, as its state holds it ----

  const allocation = (lane, index) => {
    const i = BigInt(index);
    const count = BigInt(statics.length);
    if (i < count) return items(statics[Number(i)].fields.bytes);
    const found = items(lane.fields.memory)[Number(i - count)];
    if (!found || !found.fields.live) throw new Error(`the lane has no live allocation ${index}`);
    return items(found.fields.bytes);
  };
  /** `count` bytes at the pointer value `at`, each a plain byte. */
  const read = (lane, at, count) => {
    if (at.c !== `${VALUE}pointer`) throw new Error(`not a pointer: ${at.c}`);
    const [index, offset] = at.a;
    const bytes = allocation(lane, index).slice(Number(offset), Number(offset + BigInt(count)));
    if (bytes.length !== Number(count)) throw new Error("a read past an allocation's end");
    return bytes.map((b) => {
      if (b.c !== "Rule::Byte.plain") throw new Error(`an answer reads a ${b.c} byte`);
      return Number(b.a[0]);
    });
  };
  /** The pointer stored at the pointer value `at` (a pointer's bytes keep its provenance as pieces). */
  const readPointer = (lane, at) => {
    const [index, offset] = at.a;
    const bytes = allocation(lane, index).slice(Number(offset), Number(offset) + host.pointer_bytes);
    if (bytes.every((b) => b.c === "Rule::Byte.plain")) return loose(littleEndian(bytes.map((b) => Number(b.a[0]))));
    const [piece] = bytes;
    return pointer(piece.a[0], piece.a[1]);
  };
  /** The C string at `at` (its bytes before the first zero). */
  const cString = (lane, at) => {
    const [index, offset] = at.a;
    const bytes = allocation(lane, index);
    const out = [];
    for (let i = Number(offset); bytes[i].c === "Rule::Byte.plain" && bytes[i].a[0] !== 0n; i++) out.push(Number(bytes[i].a[0]));
    return Uint8Array.from(out);
  };
  const advance = (at, by) => pointer(at.a[0], at.a[1] + BigInt(by));
  const isNull = (v) => v.c !== `${VALUE}pointer` && v.a[0] === 0n;

  // ---- types, by the layouts the lowering gives ----

  const type = (id) => types[String(id)];
  const field = (t, name) => {
    const f = type(t).fields?.find((x) => x.name === name);
    if (!f) throw new Error(`${type(t).name} has no field ${name}`);
    return f;
  };
  /** The bytes of a `t` structure with each named field set and every other byte zero. */
  const structure = (t, values) => {
    const out = new Uint8Array(Number(type(t).size));
    for (const [name, value] of Object.entries(values)) {
      const f = field(t, name);
      out.set(bytesOf(value, Number(type(f.type).size)), Number(f.offset));
    }
    return out;
  };
  const signature = (symbol) => imports[symbol];
  const pointee = (symbol, n) => type(signature(symbol).inputs[n]).pointee;
  /** A result of the import's return type. */
  const result = (symbol, n) => {
    const out = type(signature(symbol).output);
    return word(out.int ? BigInt.asUintN(Number(out.int.bits), BigInt(n)) : BigInt(n));
  };
  const integer = (symbol, n, v) => {
    const t = type(signature(symbol).inputs[n]);
    return t.int?.signed ? BigInt.asIntN(Number(t.int.bits), v.a[0]) : v.a[0];
  };

  // ---- answers ----

  const end = (s, why) => {
    s.ended = why;
    return terminated;
  };
  const refuse = (s, symbol, reason) => end(s, { refused: symbol, reason });
  /** The bytes an import wrote, as the lowering asks for them (`data`), and the result it returns. */
  const writes = (s, regions, value) => {
    s.pending = regions;
    return value;
  };
  const random = (s, count) => {
    const upto = s.randomAt + count;
    const bytes = blake3(seed, upto).slice(s.randomAt, upto);
    s.randomAt = upto;
    return bytes;
  };
  const stdio = (s, fd) => (fd === constant("STDOUT_FILENO") ? s.stdout : fd === constant("STDERR_FILENO") ? s.stderr : null);
  /** The environment entry `NAME=value` for `name` in the lane's `environ`, as a pointer to its value. */
  const lookup = (lane, name) => {
    if (host.environ === null) return null;
    let entry = readPointer(lane, pointer(BigInt(host.environ), 0n));
    if (isNull(entry)) return null;
    for (let at = entry; ; at = advance(at, host.pointer_bytes)) {
      const item = readPointer(lane, at);
      if (isNull(item)) return null;
      const text = cString(lane, item);
      if (text.length > name.length && text[name.length] === TEXT.encode("=")[0] && name.every((b, i) => text[i] === b)) {
        return advance(item, name.length + 1);
      }
    }
  };

  const answers = {
    write(s, lane, [fd, buf, count]) {
      const out = stdio(s, integer("write", 0, fd));
      if (!out) return refuse(s, "write", `file descriptor ${integer("write", 0, fd)}: the request supplies no file system`);
      out.push(...read(lane, buf, count.a[0]));
      return result("write", count.a[0]);
    },
    writev(s, lane, [fd, iov, iovcnt]) {
      const out = stdio(s, integer("writev", 0, fd));
      if (!out) return refuse(s, "writev", `file descriptor ${integer("writev", 0, fd)}: the request supplies no file system`);
      const iovec = pointee("writev", 1);
      const [base, length] = [field(iovec, "iov_base"), field(iovec, "iov_len")];
      let total = 0n;
      for (let i = 0n; i < iovcnt.a[0]; i++) {
        const at = advance(iov, i * BigInt(type(iovec).size));
        const n = littleEndian(read(lane, advance(at, length.offset), type(length.type).size));
        out.push(...read(lane, readPointer(lane, advance(at, base.offset)), n));
        total += n;
      }
      return result("writev", total);
    },
    read(s, lane, [fd, , count]) {
      if (integer("read", 0, fd) !== constant("STDIN_FILENO")) {
        return refuse(s, "read", `file descriptor ${integer("read", 0, fd)}: the request supplies no file system`);
      }
      const bytes = stdin.slice(s.stdinAt, s.stdinAt + Number(count.a[0]));
      s.stdinAt += bytes.length;
      return writes(s, [bytes], result("read", bytes.length));
    },
    isatty: () => result("isatty", 0n),
    getenv(s, lane, [name]) {
      const found = lookup(lane, cString(lane, name));
      return found ?? loose(0n);
    },
    clock_gettime(s, lane, [clk]) {
      const is = (name) => isConstant(clk, name, "clock_gettime", 0);
      const ns = is("CLOCK_REALTIME") ? clock.realtime : is("CLOCK_MONOTONIC") ? clock.monotonic : null;
      if (ns === null) return refuse(s, "clock_gettime", `clock ${JSON.stringify(clk, (k, x) => (typeof x === "bigint" ? x.toString() : x))}: the request supplies no such clock`);
      const second = 1_000_000_000n;
      const spec = structure(pointee("clock_gettime", 1), { tv_sec: ns / second, tv_nsec: ns % second });
      return writes(s, [spec], result("clock_gettime", 0n));
    },
    getrandom(s, lane, [, length]) {
      const bytes = random(s, Number(length.a[0]));
      return writes(s, [bytes], result("getrandom", bytes.length));
    },
    getentropy(s, lane, [, length]) {
      return writes(s, [random(s, Number(length.a[0]))], result("getentropy", 0n));
    },
    // WASI preview 1's randomness (std's `wasip1` crate passes the buffer's address as an integer).
    "wasi_snapshot_preview1::random_get"(s, lane, [, length]) {
      return writes(s, [random(s, Number(length.a[0]))], result("wasi_snapshot_preview1::random_get", 0n));
    },
    // A system call by number: `getrandom` (its arguments after the number are getrandom's), and `futex`, which a
    // lane, one thread, never waits on (a wait returns at once, a wake wakes nobody).
    syscall(s, lane, [number, , length]) {
      const n = integer("syscall", 0, number);
      if (n === constant("SYS_getrandom")) {
        const bytes = random(s, Number(length.a[0]));
        return writes(s, [bytes], result("syscall", bytes.length));
      }
      if (n === constant("SYS_futex")) return writes(s, [], result("syscall", 0n));
      return refuse(s, "syscall", `system call ${n}: the host has no answer for it`);
    },
    localtime_r(s, lane, [time, out]) {
      const t = type(pointee("localtime_r", 0));
      const seconds = BigInt.asIntN(Number(t.size) * Number(BYTE_BITS), littleEndian(read(lane, time, t.size))) + utcOffset;
      const { year, month, day, weekday, yearDay, second } = civil(seconds);
      const tmType = pointee("localtime_r", 1);
      // The offset's field: glibc's `tm_gmtoff`, or `__tm_gmtoff` (wasi-libc and musl reserve the name).
      const gmtoff = ["tm_gmtoff", "__tm_gmtoff"].find((n) => type(tmType).fields?.some((f) => f.name === n));
      const tm = structure(tmType, {
        tm_sec: second % SECONDS_PER_MINUTE,
        tm_min: (second / SECONDS_PER_MINUTE) % MINUTES_PER_HOUR,
        tm_hour: second / SECONDS_PER_HOUR,
        tm_mday: day,
        tm_mon: month - 1n,
        tm_year: year - TM_YEAR_BASE,
        tm_wday: weekday,
        tm_yday: yearDay,
        tm_isdst: 0n,
        ...(gmtoff ? { [gmtoff]: utcOffset } : {}),
      });
      // `tm_zone` is left null: the request names the zone by its offset alone.
      return writes(s, [tm], out);
    },
    poll(s, lane, [fds, count]) {
      // Every descriptor the request gives is open and has no event pending: each `revents` is zero.
      const pollfd = pointee("poll", 0);
      const size = Number(type(pollfd).size);
      const revents = field(pollfd, "revents");
      const bytes = Uint8Array.from(read(lane, fds, BigInt(size) * count.a[0]));
      for (let i = 0; i < Number(count.a[0]); i++) bytes.fill(0, i * size + Number(revents.offset), i * size + Number(revents.offset) + Number(type(revents.type).size));
      return writes(s, [bytes], result("poll", 0n));
    },
    // A lane receives no signals: every disposition is the default, and no alternate stack is set.
    signal: () => result("signal", constant("SIG_DFL")),
    sigaction: (s) => writes(s, [structure(pointee("sigaction", 2), {})], result("sigaction", 0n)),
    sigaltstack: (s) => writes(s, [structure(pointee("sigaltstack", 1), { ss_flags: constant("SS_DISABLE") })], result("sigaltstack", 0n)),
    sysconf(s, lane, [name]) {
      const n = integer("sysconf", 0, name);
      // A lane is one processor; its page is the lane machine's (rust/intake/src/imports.rs PAGE). Any other limit is
      // indeterminate (-1).
      if (n === constant("_SC_PAGESIZE")) return result("sysconf", page);
      if (n === constant("_SC_NPROCESSORS_ONLN")) return result("sysconf", 1n);
      return result("sysconf", -1n);
    },
    // No auxiliary vector: every entry is absent (0).
    getauxval: () => result("getauxval", 0n),
    // A lane's memory has no protection to change.
    mprotect: () => result("mprotect", 0n),
    // A lane is one thread. pthread_t is never 0, so its handle (and its id) is its index plus one.
    pthread_self: (s, lane, a, index) => result("pthread_self", BigInt(index) + 1n),
    gettid: (s, lane, a, index) => result("gettid", BigInt(index) + 1n),
    // A lane has no stack of its own to describe.
    pthread_getattr_np: () => result("pthread_getattr_np", constant("ENOSYS")),
    pthread_key_create(s) {
      const key = s.keys;
      s.keys += 1n;
      return writes(s, [bytesOf(key, Number(type(pointee("pthread_key_create", 0)).size))], result("pthread_key_create", 0n));
    },
    pthread_key_delete: () => result("pthread_key_delete", 0n),
    pthread_setspecific: () => result("pthread_setspecific", 0n),
  };

  /** A request string's bytes: the lowering asks for its length, then its bytes as `data`. */
  const requestString = (s, list, i) => {
    const bytes = TEXT.encode(list[Number(i.a[0])]);
    return writes(s, [bytes], word(BigInt(bytes.length)));
  };

  function answer(operation, values, lane, index) {
    const s = state(index);
    switch (operation) {
      case operations.data: {
        const [region, offset, size] = values.map((v) => v.a[0]);
        const bytes = s.pending[Number(region)].slice(Number(offset), Number(offset + size));
        return word(littleEndian(Array.from(bytes)));
      }
      case operations.arguments: return word(BigInt(args.length));
      case operations.argument: return requestString(s, args, values[0]);
      case operations.environment: return word(BigInt(env.length));
      case operations.variable: return requestString(s, env, values[0]);
    }
    const imported = imports[operation];
    if (!imported) return refuse(s, operation, "not an import of the package");
    const effect = imported.effect;
    if (effect?.End === "Exit") return end(s, { exit: integer(operation, 0, values[0]) });
    if (effect?.End === "Abort") return end(s, { abort: operation });
    const answerer = effect?.Host && answers[operation];
    if (!answerer) return refuse(s, operation, "the host has no answerer for it");
    s.pending = [];
    return answerer(s, lane, values, index);
  }

  function report(index) {
    const s = state(index);
    return { stdout: Uint8Array.from(s.stdout), stderr: Uint8Array.from(s.stderr), ended: s.ended };
  }

  return { answer, report };
}
