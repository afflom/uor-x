//! The prelude's float definitions, read from its own text and evaluated
//! exactly: natural numbers of any size, a reader of the LexLean subset the
//! definitions are written in, and its evaluator. The embedder evaluates a
//! float literal with it (`float::literal`), so a body holds the literal's
//! bit pattern as data, computed by the definition core itself runs; the
//! tests use it as the differential oracle against the host's arithmetic.

use std::collections::BTreeMap;

#[cfg(test)]
use super::float::Format;

// ---------------------------------------------------------------------------
// Natural numbers of any size.

/// A natural number, little-endian base `2^32`.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub(crate) struct Big(pub(crate) Vec<u32>);

impl From<u128> for Big {
    fn from(mut n: u128) -> Self {
        let mut v = Vec::new();
        while n > 0 {
            v.push(n as u32);
            n >>= 32;
        }
        Big(v)
    }
}

impl Big {
    pub(crate) fn trim(mut self) -> Self {
        while self.0.last() == Some(&0) {
            self.0.pop();
        }
        self
    }
    pub(crate) fn pow2(k: u32) -> Big {
        let mut v = vec![0u32; (k / 32) as usize + 1];
        v[(k / 32) as usize] = 1 << (k % 32);
        Big(v).trim()
    }
    pub(crate) fn is_zero(&self) -> bool {
        self.0.is_empty()
    }
    pub(crate) fn to_u128(&self) -> Option<u128> {
        if self.0.len() > 4 {
            return None;
        }
        Some(
            self.0
                .iter()
                .rev()
                .fold(0u128, |acc, &d| (acc << 32) | u128::from(d)),
        )
    }
    pub(crate) fn bits(&self) -> u32 {
        match self.0.last() {
            None => 0,
            Some(top) => 32 * (self.0.len() as u32 - 1) + (32 - top.leading_zeros()),
        }
    }
    pub(crate) fn bit(&self, i: u32) -> bool {
        self.0
            .get((i / 32) as usize)
            .is_some_and(|d| d >> (i % 32) & 1 == 1)
    }
    pub(crate) fn add(&self, o: &Big) -> Big {
        let mut v = Vec::new();
        let mut carry = 0u64;
        for i in 0..self.0.len().max(o.0.len()) {
            let s = u64::from(*self.0.get(i).unwrap_or(&0))
                + u64::from(*o.0.get(i).unwrap_or(&0))
                + carry;
            v.push(s as u32);
            carry = s >> 32;
        }
        v.push(carry as u32);
        Big(v).trim()
    }
    /// Truncated subtraction, as `Nat`'s.
    pub(crate) fn sub(&self, o: &Big) -> Big {
        if self <= o {
            return Big::default();
        }
        let mut v = Vec::new();
        let mut borrow = 0i64;
        for i in 0..self.0.len() {
            let mut d = i64::from(self.0[i]) - i64::from(*o.0.get(i).unwrap_or(&0)) - borrow;
            borrow = i64::from(d < 0);
            if d < 0 {
                d += 1 << 32;
            }
            v.push(d as u32);
        }
        Big(v).trim()
    }
    pub(crate) fn mul(&self, o: &Big) -> Big {
        let mut v = vec![0u64; self.0.len() + o.0.len() + 1];
        for (i, &a) in self.0.iter().enumerate() {
            let mut carry = 0u64;
            for (j, &b) in o.0.iter().enumerate() {
                let t = v[i + j] + u64::from(a) * u64::from(b) + carry;
                v[i + j] = t & 0xffff_ffff;
                carry = t >> 32;
            }
            let mut k = i + o.0.len();
            while carry > 0 {
                let t = v[k] + carry;
                v[k] = t & 0xffff_ffff;
                carry = t >> 32;
                k += 1;
            }
        }
        Big(v.into_iter().map(|d| d as u32).collect()).trim()
    }
    pub(crate) fn shl(&self, k: u32) -> Big {
        self.mul(&Big::pow2(k))
    }
    /// Quotient and remainder; a zero divisor gives `(0, self)`, as `prim
    /// quotient` and `prim remainder` with their zero case.
    pub(crate) fn divmod(&self, d: &Big) -> (Big, Big) {
        if d.is_zero() {
            return (Big::default(), self.clone());
        }
        let mut q = Big::default();
        let mut r = Big::default();
        for i in (0..self.bits()).rev() {
            r = r.shl(1);
            if self.bit(i) {
                r = r.add(&Big::from(1));
            }
            if *d <= r {
                r = r.sub(d);
                q = q.add(&Big::pow2(i));
            }
        }
        (q, r)
    }
}

impl PartialOrd for Big {
    fn partial_cmp(&self, o: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Big {
    fn cmp(&self, o: &Self) -> std::cmp::Ordering {
        self.0
            .len()
            .cmp(&o.0.len())
            .then_with(|| self.0.iter().rev().cmp(o.0.iter().rev()))
    }
}

// ---------------------------------------------------------------------------
// The LexLean the prelude's float definitions are written in: a reader
// and an exact evaluator of that subset.

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum V {
    N(Big),
    B(bool),
}

impl V {
    pub(crate) fn n(self) -> Big {
        match self {
            V::N(b) => b,
            V::B(_) => panic!("a Bool where a Nat is due"),
        }
    }
    pub(crate) fn b(self) -> bool {
        match self {
            V::B(b) => b,
            V::N(_) => panic!("a Nat where a Bool is due"),
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) enum T {
    Num(Big),
    Var(String),
    App(String, Vec<T>),
    Prim(String, Vec<T>),
    Bin(String, Box<T>, Box<T>),
    Not(Box<T>),
    If(Box<T>, Box<T>, Box<T>),
    Let(String, Box<T>, Box<T>),
    /// `match x | Nat.zero => z | Nat.succ r => s`.
    Match(Box<T>, Box<T>, String, Box<T>),
}

pub(crate) fn tokens(s: &str) -> Vec<String> {
    let cs: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < cs.len() {
        let c = cs[i];
        if c.is_whitespace() {
            i += 1;
        } else if c == '|' && cs.get(i + 1) == Some(&'|') {
            out.push("||".into());
            i += 2;
        } else if "();|,".contains(c) {
            out.push(c.to_string());
            i += 1;
        } else if c.is_ascii_alphanumeric() || c == '_' {
            let start = i;
            while i < cs.len()
                && (cs[i].is_ascii_alphanumeric()
                    || cs[i] == '_'
                    || cs[i] == '.'
                    || (cs[i] == ':' && cs.get(i + 1) == Some(&':'))
                    || (cs[i] == ':' && i > 0 && cs[i - 1] == ':'))
            {
                i += 1;
            }
            out.push(cs[start..i].iter().collect());
        } else {
            let start = i;
            while i < cs.len() && "<=?:+&>".contains(cs[i]) {
                i += 1;
            }
            assert!(
                i > start,
                "a character LexLean's float subset has none of: {c:?}"
            );
            out.push(cs[start..i].iter().collect());
        }
    }
    out
}

pub(crate) struct Reader {
    toks: Vec<String>,
    at: usize,
}

impl Reader {
    pub(crate) fn next(&mut self) -> String {
        self.at += 1;
        self.toks[self.at - 1].clone()
    }
    pub(crate) fn peek(&self) -> &str {
        &self.toks[self.at]
    }
    pub(crate) fn expect(&mut self, t: &str) {
        let got = self.next();
        assert_eq!(got, t, "at token {}", self.at);
    }
    pub(crate) fn term(&mut self) -> T {
        let t = self.next();
        if t != "(" {
            return match t.parse::<u128>() {
                Ok(n) => T::Num(Big::from(n)),
                Err(_) => T::Var(t),
            };
        }
        match self.peek() {
            "match" => {
                self.next();
                let x = self.term();
                self.expect("|");
                self.expect("Nat.zero");
                self.expect("=>");
                let z = self.term();
                self.expect("|");
                self.expect("Nat.succ");
                let r = self.next();
                self.expect("=>");
                let s = self.term();
                self.expect(")");
                T::Match(Box::new(x), Box::new(z), r, Box::new(s))
            }
            "if" => {
                self.next();
                let c = self.term();
                self.expect("then");
                let a = self.term();
                self.expect("else");
                let b = self.term();
                self.expect(")");
                T::If(Box::new(c), Box::new(a), Box::new(b))
            }
            "let" => {
                self.next();
                let x = self.next();
                self.expect(":");
                self.next();
                self.expect(":=");
                let v = self.term();
                self.expect(";");
                let b = self.term();
                self.expect(")");
                T::Let(x, Box::new(v), Box::new(b))
            }
            "prim" => {
                self.next();
                let op = self.next();
                let mut args = Vec::new();
                while self.peek() != ":" {
                    args.push(self.term());
                }
                self.next();
                self.next();
                self.expect(")");
                T::Prim(op, args)
            }
            "not" => {
                self.next();
                let a = self.term();
                self.expect(")");
                T::Not(Box::new(a))
            }
            _ => {
                let first = self.term();
                if ["+", "<?", "<=?", "=?", "&&", "||"].contains(&self.peek()) {
                    let op = self.next();
                    let b = self.term();
                    self.expect(")");
                    return T::Bin(op, Box::new(first), Box::new(b));
                }
                let T::Var(f) = first else {
                    panic!("an application of a non-name")
                };
                let mut args = Vec::new();
                while self.peek() != ")" {
                    args.push(self.term());
                }
                self.next();
                T::App(f.trim_start_matches("Prelude::").to_string(), args)
            }
        }
    }
}

pub(crate) fn read(text: &str) -> T {
    let mut r = Reader {
        toks: tokens(text),
        at: 0,
    };
    r.term()
}

/// The prelude's float definitions: each one's parameters and body.
pub(crate) type Defs = BTreeMap<String, (Vec<String>, T)>;

pub(crate) fn prelude() -> Defs {
    let mut out = Defs::new();
    for chunk in crate::lift::PRELUDE_SOURCE.split("definition{").skip(1) {
        // A definition ends at its own closing brace: on a line of its own,
        // or the last character of a one-line definition.
        let chunk = match chunk.strip_prefix('\n') {
            Some(rest) => &rest[..rest.find("\n}").unwrap_or(rest.len()) + 2],
            None => chunk.lines().next().unwrap_or(chunk),
        };
        let field = |key: &str| chunk.split_once(key).map(|(_, r)| r);
        let name = field("name: ").unwrap().split(',').next().unwrap().trim();
        if !name.starts_with("float") {
            continue;
        }
        let params = field("parameters: [").unwrap().split(']').next().unwrap();
        let params = params
            .split(',')
            .map(|p| p.split(':').next().unwrap().trim().to_string())
            .collect();
        let body = field("body: ").unwrap();
        let end = body
            .find(",\n  recursive_argument")
            .or_else(|| body.find(", recursive_argument"))
            .unwrap_or_else(|| body.rfind('}').unwrap());
        out.insert(name.to_string(), (params, read(&body[..end])));
    }
    out
}

pub(crate) struct Eval {
    defs: Defs,
    memo: std::cell::RefCell<BTreeMap<(String, Vec<V>), V>>,
}

impl Eval {
    pub(crate) fn new() -> Eval {
        Eval {
            defs: prelude(),
            memo: Default::default(),
        }
    }
    pub(crate) fn eval(&self, t: &T, env: &BTreeMap<String, V>) -> V {
        let e = |t: &T| self.eval(t, env);
        match t {
            T::Num(b) => V::N(b.clone()),
            T::Var(x) if x == "true" => V::B(true),
            T::Var(x) if x == "false" => V::B(false),
            T::Var(x) => env.get(x).cloned().unwrap_or_else(|| panic!("unbound {x}")),
            T::Not(a) => V::B(!e(a).b()),
            T::If(c, a, b) => {
                if e(c).b() {
                    e(a)
                } else {
                    e(b)
                }
            }
            T::Let(x, v, b) => {
                let mut inner = env.clone();
                inner.insert(x.clone(), e(v));
                self.eval(b, &inner)
            }
            T::Match(x, z, r, s) => {
                let n = e(x).n();
                if n.is_zero() {
                    e(z)
                } else {
                    let mut inner = env.clone();
                    inner.insert(r.clone(), V::N(n.sub(&Big::from(1))));
                    self.eval(s, &inner)
                }
            }
            T::Bin(op, a, b) => match op.as_str() {
                "&&" => V::B(e(a).b() && e(b).b()),
                "||" => V::B(e(a).b() || e(b).b()),
                _ => {
                    let (x, y) = (e(a).n(), e(b).n());
                    match op.as_str() {
                        "+" => V::N(x.add(&y)),
                        "<?" => V::B(x < y),
                        "<=?" => V::B(x <= y),
                        "=?" => V::B(x == y),
                        _ => panic!("operator {op}"),
                    }
                }
            },
            T::Prim(op, args) => {
                let a: Vec<Big> = args.iter().map(|t| e(t).n()).collect();
                V::N(match op.as_str() {
                    "subtract" => a[0].sub(&a[1]),
                    "multiply" => a[0].mul(&a[1]),
                    // The third operand is the value at a zero divisor.
                    "quotient" if a[1].is_zero() => a[2].clone(),
                    "remainder" if a[1].is_zero() => a[2].clone(),
                    "quotient" => a[0].divmod(&a[1]).0,
                    "remainder" => a[0].divmod(&a[1]).1,
                    _ => panic!("primitive {op}"),
                })
            }
            T::App(f, args) => {
                let vals: Vec<V> = args.iter().map(e).collect();
                self.call(f, vals)
            }
        }
    }
    pub(crate) fn call(&self, f: &str, vals: Vec<V>) -> V {
        let key = (f.to_string(), vals);
        if let Some(v) = self.memo.borrow().get(&key) {
            return v.clone();
        }
        let (params, body) = self
            .defs
            .get(f)
            .unwrap_or_else(|| panic!("no definition {f}"));
        let env = params.iter().cloned().zip(key.1.iter().cloned()).collect();
        let v = self.eval(body, &env);
        // The format's constants: calls on small arguments only, so the
        // table stays small.
        let small = key.1.iter().all(|a| match a {
            V::N(n) => n.bits() <= 16,
            V::B(_) => true,
        });
        if small {
            self.memo.borrow_mut().insert(key, v.clone());
        }
        v
    }
    /// An operation of `f` on bit patterns.
    #[cfg(test)]
    pub(crate) fn op(&self, f: Format, op: &str, args: &[u128]) -> V {
        let mut vals = vec![
            V::N(Big::from(u128::from(f.exp))),
            V::N(Big::from(u128::from(f.frac))),
        ];
        vals.extend(args.iter().map(|a| V::N(Big::from(*a))));
        self.call(&format!("float{op}"), vals)
    }
    #[cfg(test)]
    pub(crate) fn nat(&self, f: Format, op: &str, args: &[u128]) -> u128 {
        self.op(f, op, args).n().to_u128().unwrap()
    }
    #[cfg(test)]
    pub(crate) fn term(&self, text: &str) -> u128 {
        self.eval(&read(text), &BTreeMap::new())
            .n()
            .to_u128()
            .unwrap()
    }
}

impl Big {
    /// The number in decimal, as a LexLean `Nat` literal writes it.
    pub(crate) fn decimal(&self) -> String {
        let ten = Big::from(10u128);
        let mut digits = Vec::new();
        let mut n = self.clone().trim();
        while !n.is_zero() {
            let (q, r) = n.divmod(&ten);
            digits.push(char::from(b'0' + r.to_u128().and_then(|d| u8::try_from(d).ok()).unwrap_or_default()));
            n = q.trim();
        }
        if digits.is_empty() {
            digits.push('0');
        }
        digits.iter().rev().collect()
    }
}

thread_local! {
    /// The prelude, read once per thread: its text does not change in a run.
    static PRELUDE: Eval = Eval::new();
}

/// The value of a closed term of the prelude's float definitions (a float
/// literal's term, `float::literal`), as a decimal `Nat` literal.
pub(crate) fn value_of(term: &str) -> String {
    PRELUDE.with(|ev| ev.eval(&read(term), &BTreeMap::new()).n().decimal())
}
