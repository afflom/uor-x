//! A script evaluated by Boa (`boa_engine`), the ECMAScript engine uor-x compiles through the Rust lowering
//! (docs/js-lowering.md). [`run`] gives a script's completion value as a string; the tests cover one area of the
//! language each and compare with the value ECMA-262 gives.

use boa_engine::builtins::promise::PromiseState;
use boa_engine::object::builtins::JsPromise;
use boa_engine::{Context, JsError, JsValue, Source};

/// Evaluate `source` as a script in a fresh realm, drain the job queue, and give the completion value as a string
/// (`ToString` of it; a promise gives its settled value, a rejection an error). An abrupt completion gives the
/// thrown value's string as the error.
pub fn run(source: &str) -> Result<String, String> {
    let mut context = Context::default();
    let shown = |e: JsError, context: &mut Context| -> String {
        match e.into_opaque(context) {
            Ok(thrown) => show(&thrown, context).unwrap_or_else(|e| e),
            Err(e) => e.to_string(),
        }
    };
    let value = match context.eval(Source::from_bytes(source)) {
        Ok(v) => v,
        Err(e) => return Err(shown(e, &mut context)),
    };
    if let Err(e) = context.run_jobs() {
        return Err(shown(e, &mut context));
    }
    let settled = match value.as_object().and_then(|o| JsPromise::from_object(o.clone()).ok()) {
        None => value,
        Some(promise) => match promise.state() {
            PromiseState::Fulfilled(v) => v,
            PromiseState::Rejected(reason) => return Err(show(&reason, &mut context)?),
            PromiseState::Pending => return Err("a promise the job queue leaves pending".into()),
        },
    };
    show(&settled, &mut context)
}

/// `ToString(value)`, or the string of what it threw.
fn show(value: &JsValue, context: &mut Context) -> Result<String, String> {
    match value.to_string(context) {
        Ok(s) => Ok(s.to_std_string_escaped()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::run;

    fn gives(source: &str, expected: &str) {
        assert_eq!(run(source), Ok(expected.to_string()), "{source}");
    }

    #[test]
    fn arithmetic() {
        gives("(1 + 2) * 7 - 2 ** 10 / 4 % 5", "20");
        gives("0.1 + 0.2", "0.30000000000000004");
        gives("[1 / 0, -1 / 0, 0 / 0, -0 === 0, Object.is(-0, 0)].join()", "Infinity,-Infinity,NaN,true,false");
        gives("(255).toString(16) + (1e21).toString() + (-7 >>> 28)", "ff1e+2115");
    }

    #[test]
    fn objects_and_prototypes() {
        gives(
            "function A(x) { this.x = x } A.prototype.get = function () { return this.x * 2 };\
             const b = Object.create(new A(4)); b.y = 1; [b.get(), Object.keys(b), 'x' in b, b.hasOwnProperty('x')].join()",
            "8,y,true,false",
        );
        gives("const o = { a: 1, get b() { return this.a + 1 }, ['c' + 1]: 3 }; JSON.stringify([o.b, o.c1, Object.entries(o)])", "[2,3,[[\"a\",1],[\"b\",2],[\"c1\",3]]]");
    }

    #[test]
    fn closures() {
        gives("function counter() { let n = 0; return () => ++n } const c = counter(); c(); c(); c()", "3");
        gives("const fs = []; for (let i = 0; i < 3; i++) fs.push(() => i); fs.map(f => f()).join()", "0,1,2");
    }

    #[test]
    fn generators() {
        gives("function* g() { let x = yield 1; yield x * 2; return 7 } const it = g(); [it.next().value, it.next(5).value, it.next().value, it.next().done].join()", "1,10,7,true");
        gives("function* nat() { for (let i = 0; ; i++) yield i } const out = []; for (const n of nat()) { if (n > 4) break; out.push(n) } out.join('')", "01234");
    }

    #[test]
    fn async_and_promises() {
        gives("const log = []; Promise.resolve().then(() => log.push('micro')); log.push('sync'); (async () => { await null; return log.join() })()", "sync,micro");
        gives("async function f(x) { const y = await new Promise(r => r(x + 1)); return y * 2 } Promise.all([f(1), f(2)]).then(v => v.join())", "4,6");
        assert_eq!(run("Promise.reject(new Error('no'))"), Err("Error: no".to_string()));
    }

    #[test]
    fn classes() {
        gives(
            "class Shape { #id; static count = 0; constructor(id) { this.#id = id; Shape.count++ } get id() { return this.#id } area() { return 0 } }\
             class Square extends Shape { constructor(s) { super('sq'); this.s = s } area() { return this.s ** 2 + super.area() } }\
             const q = new Square(3); [q.area(), q.id, Shape.count, q instanceof Shape].join()",
            "9,sq,1,true",
        );
    }

    #[test]
    fn destructuring_and_spread() {
        gives("const [x, , y = 9, ...more] = [2, 3, undefined, 6, 7]; const { a, c: z = 0, ...rest } = { a: 1, c: 4, d: 5 }; [a, x, y, z, more, JSON.stringify(rest)].join()", "1,2,9,4,6,7,{\"d\":5}");
        gives("const f = (...xs) => Math.max(...xs, 0); f(...[3, 8], 1)", "8");
    }

    /// Boa 0.22's gap: an object rest element keeps a property whose value the pattern destructures further (ECMA-262
    /// §14.3.3.1 PropertyBindingInitialization collects every key the pattern names, nested or not, and
    /// CopyDataProperties excludes them). Node gives `{"c":2}`; the test passes while Boa keeps `b`.
    #[test]
    #[should_panic(expected = "{\\\"b\\\":[1],\\\"c\\\":2}")]
    fn object_rest_after_a_nested_pattern() {
        gives("const { b: [x], ...rest } = { b: [1], c: 2 }; JSON.stringify(rest)", "{\"c\":2}");
    }

    #[test]
    fn regexp() {
        gives("'2026-12-11'.replace(/(\\d+)-(\\d+)-(\\d+)/, '$3/$2/$1')", "11/12/2026");
        gives("[...'a1b22c333'.matchAll(/(?<d>\\d+)/g)].map(m => m.groups.d.length).join()", "1,2,3");
        gives("/^\\p{Lu}\\w*$/u.test('Éclair') + ',' + /a.c/s.test('a\\nc')", "true,true");
    }

    #[test]
    fn bigint() {
        gives("(2n ** 100n).toString()", "1267650600228229401496703205376");
        gives("[BigInt.asIntN(8, 255n), -7n / 2n, -7n % 2n, typeof 1n].join()", "-1,-3,-1,bigint");
    }

    #[test]
    fn json() {
        gives(
            "JSON.stringify(JSON.parse('{\"a\":[1,2,{\"b\":null}],\"c\":\"\\\\u00e9\"}'), null, 1)",
            "{\n \"a\": [\n  1,\n  2,\n  {\n   \"b\": null\n  }\n ],\n \"c\": \"é\"\n}",
        );
        gives("JSON.stringify({ d: new Date(0), u: undefined, f() {}, n: NaN }, (k, v) => typeof v === 'number' ? String(v) : v)", "{\"d\":\"1970-01-01T00:00:00.000Z\",\"n\":\"NaN\"}");
    }

    #[test]
    fn typed_arrays() {
        gives("const b = new ArrayBuffer(8); const v = new DataView(b); v.setFloat64(0, Math.PI); Array.from(new Uint8Array(b)).join()", "64,9,33,251,84,68,45,24");
        gives("const a = Int16Array.from([3, -1, 2]); a.sort(); [a.join(), new Float16Array([1.1])[0], Math.f16round(65520)].join(';')", "-1,2,3;1.099609375;Infinity");
    }

    #[test]
    fn map_and_set() {
        gives("const m = new Map([[1, 'a'], ['1', 'b']]); m.set(NaN, 'n'); [m.get(1), m.get('1'), m.get(NaN), m.size].join()", "a,b,n,3");
        gives("const s = new Set([3, 1, 3, 2]); s.delete(1); [...s].join() + ';' + [...new Set([1,2]).union(new Set([2,3]))].join()", "3,2;1,2,3");
    }

    #[test]
    fn exceptions() {
        gives("let r; try { null.x } catch (e) { r = e instanceof TypeError } finally { r += '!' } r", "true!");
        gives("function f() { try { return 'try' } finally { return 'finally' } } f()", "finally");
        assert_eq!(run("throw new RangeError('far')"), Err("RangeError: far".to_string()));
        assert_eq!(run("let x = ;").map_err(|e| e.starts_with("SyntaxError")), Err(true));
    }
}
