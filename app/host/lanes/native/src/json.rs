// A small JSON reader and the few writers the binary needs. The rule arrives as rule.mjs's ruleBytes: canonical JSON
// in which every integer the rule holds as a BigInt is written {"integer": "<decimal>"}. Plain JSON numbers also
// appear (bit counts, element counts); both read through `Json::integer`.

use crate::nat::Nat;

// No Clone or Debug: both would recurse on the nesting. Drop is written out below for the same reason.
pub enum Json {
    Null,
    Bool(bool),
    // A number kept as its text, so an integer of any size reads exactly.
    Number(String),
    String(String),
    Array(Vec<Json>),
    // Keys in the order they were written.
    Object(Vec<(String, Json)>),
}

// Dropping a value takes its children out first and drops them from a list, so no drop recurses on the nesting.
impl Drop for Json {
    fn drop(&mut self) {
        let mut pending = Vec::new();
        self.move_children(&mut pending);
        while let Some(mut child) = pending.pop() {
            // `child` drops at the end of this step with no children left, so its own drop does no work.
            child.move_children(&mut pending);
        }
    }
}

impl Json {
    fn move_children(&mut self, into: &mut Vec<Json>) {
        match self {
            Json::Array(items) => into.append(items),
            Json::Object(fields) => into.extend(fields.drain(..).map(|(_, value)| value)),
            _ => {}
        }
    }
}

// The key rule.mjs marks an integer with.
const INTEGER: &str = "integer";

// A signed integer of any size, read from a rule.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Integer {
    pub negative: bool,
    pub magnitude: Nat,
}

impl Integer {
    // The value modulo `m`, as the least non-negative residue.
    pub fn modulo(&self, m: u64) -> u64 {
        let r = self.magnitude.rem_u64(m);
        if self.negative && r != 0 { m - r } else { r }
    }
    pub fn to_usize(&self, what: &str) -> Result<usize, String> {
        if self.negative || self.magnitude.bit_length() > u64::from(usize::BITS) {
            return Err(format!("{what} is not a count this machine can hold"));
        }
        usize::try_from(self.magnitude.low_u64()).map_err(|_| format!("{what} is not a count this machine can hold"))
    }
    pub fn to_u32(&self, what: &str) -> Result<u32, String> {
        u32::try_from(self.to_usize(what)?).map_err(|_| format!("{what} is too large"))
    }
}

impl Json {
    pub fn parse(text: &str) -> Result<Json, String> {
        let mut reader = Reader { bytes: text.as_bytes(), at: 0 };
        let value = reader.value()?;
        reader.space();
        if reader.at != reader.bytes.len() {
            return Err(format!("JSON has trailing text at byte {}", reader.at));
        }
        Ok(value)
    }

    pub fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Object(fields) => fields.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn field(&self, key: &str) -> Result<&Json, String> {
        self.get(key).ok_or_else(|| format!("missing field {key:?} in {}", self.brief()))
    }
    pub fn as_str(&self) -> Result<&str, String> {
        match self {
            Json::String(s) => Ok(s),
            _ => Err(format!("expected a string, found {}", self.brief())),
        }
    }
    pub fn as_array(&self) -> Result<&[Json], String> {
        match self {
            Json::Array(items) => Ok(items),
            _ => Err(format!("expected an array, found {}", self.brief())),
        }
    }
    pub fn as_object(&self) -> Result<&[(String, Json)], String> {
        match self {
            Json::Object(fields) => Ok(fields),
            _ => Err(format!("expected an object, found {}", self.brief())),
        }
    }
    pub fn as_bool(&self) -> Result<bool, String> {
        match self {
            Json::Bool(b) => Ok(*b),
            _ => Err(format!("expected true or false, found {}", self.brief())),
        }
    }
    // A tagged union is written as an object with one key: {"kind": {...}}.
    pub fn tagged(&self) -> Result<(&str, &Json), String> {
        match self.as_object()? {
            [(kind, body)] => Ok((kind, body)),
            _ => Err(format!("expected an object with one key, found {}", self.brief())),
        }
    }
    // An integer: {"integer": "<decimal>"} (a BigInt in the rule), a JSON number, or a decimal string.
    pub fn integer(&self) -> Result<Integer, String> {
        let text = match self {
            Json::Object(fields) if fields.len() == 1 && fields[0].0 == INTEGER => fields[0].1.as_str()?,
            Json::Number(text) | Json::String(text) => text.as_str(),
            _ => return Err(format!("expected an integer, found {}", self.brief())),
        };
        let (negative, digits) = match text.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, text),
        };
        Ok(Integer { negative, magnitude: Nat::from_decimal(digits)? })
    }

    // A short description of a value for error messages.
    fn brief(&self) -> String {
        match self {
            Json::Null => "null".into(),
            Json::Bool(b) => b.to_string(),
            Json::Number(n) => n.clone(),
            Json::String(s) => quote(s),
            Json::Array(items) => format!("an array of {}", items.len()),
            Json::Object(fields) => {
                let keys: Vec<String> = fields.iter().map(|(k, _)| quote(k)).collect();
                format!("{{{}}}", keys.join(", "))
            }
        }
    }
}

// A JSON string literal.
pub fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

// An array or object the reader is inside: what it holds so far (and, in an object, the key of the value being read).
enum Open {
    Array(Vec<Json>),
    Object(Vec<(String, Json)>, String),
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn space(&mut self) {
        while self.at < self.bytes.len() && self.bytes[self.at].is_ascii_whitespace() {
            self.at += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }
    fn expect(&mut self, byte: u8) -> Result<(), String> {
        self.space();
        if self.peek() == Some(byte) {
            self.at += 1;
            Ok(())
        } else {
            Err(format!("JSON expected {:?} at byte {}", char::from(byte), self.at))
        }
    }
    fn word(&mut self, word: &str, value: Json) -> Result<Json, String> {
        if self.bytes[self.at..].starts_with(word.as_bytes()) {
            self.at += word.len();
            Ok(value)
        } else {
            Err(format!("JSON has an unknown word at byte {}", self.at))
        }
    }
    // A value, read with a stack of the arrays and objects still open, so a value may nest to any depth.
    fn value(&mut self) -> Result<Json, String> {
        let mut open: Vec<Open> = Vec::new();
        loop {
            self.space();
            let mut value = match self.peek() {
                Some(b'{') => {
                    self.at += 1;
                    self.space();
                    if self.peek() == Some(b'}') {
                        self.at += 1;
                        Json::Object(Vec::new())
                    } else {
                        open.push(Open::Object(Vec::new(), self.key()?));
                        continue;
                    }
                }
                Some(b'[') => {
                    self.at += 1;
                    self.space();
                    if self.peek() == Some(b']') {
                        self.at += 1;
                        Json::Array(Vec::new())
                    } else {
                        open.push(Open::Array(Vec::new()));
                        continue;
                    }
                }
                _ => self.scalar()?,
            };
            // A finished value goes into the innermost open container; each container it finishes goes into the
            // next one out, until one has more to read (or the outermost value is done).
            loop {
                let Some(container) = open.last_mut() else { return Ok(value) };
                match container {
                    Open::Array(items) => items.push(value),
                    Open::Object(fields, key) => fields.push((std::mem::take(key), value)),
                }
                self.space();
                match (self.peek(), container) {
                    (Some(b','), Open::Array(_)) => {
                        self.at += 1;
                        break;
                    }
                    (Some(b','), Open::Object(_, key)) => {
                        self.at += 1;
                        *key = self.key()?;
                        break;
                    }
                    (Some(b']'), Open::Array(_)) | (Some(b'}'), Open::Object(..)) => {
                        self.at += 1;
                        value = match open.pop().expect("the container just read into") {
                            Open::Array(items) => Json::Array(items),
                            Open::Object(fields, _) => Json::Object(fields),
                        };
                    }
                    (_, Open::Array(_)) => return Err(format!("JSON expected ',' or ']' at byte {}", self.at)),
                    (_, Open::Object(..)) => return Err(format!("JSON expected ',' or '}}' at byte {}", self.at)),
                }
            }
        }
    }
    // An object's key and the colon after it.
    fn key(&mut self) -> Result<String, String> {
        self.space();
        let key = self.string()?;
        self.expect(b':')?;
        Ok(key)
    }
    // A string, a word or a number.
    fn scalar(&mut self) -> Result<Json, String> {
        match self.peek() {
            Some(b'"') => Ok(Json::String(self.string()?)),
            Some(b't') => self.word("true", Json::Bool(true)),
            Some(b'f') => self.word("false", Json::Bool(false)),
            Some(b'n') => self.word("null", Json::Null),
            Some(c) if c == b'-' || c.is_ascii_digit() => {
                let from = self.at;
                if c == b'-' {
                    self.at += 1;
                }
                while self.peek().is_some_and(|c| c.is_ascii_digit()) {
                    self.at += 1;
                }
                if matches!(self.peek(), Some(b'.' | b'e' | b'E')) {
                    return Err(format!("JSON number at byte {from} is not an integer; a rule holds only integers"));
                }
                Ok(Json::Number(String::from_utf8_lossy(&self.bytes[from..self.at]).into_owned()))
            }
            _ => Err(format!("JSON value expected at byte {}", self.at)),
        }
    }
    fn string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err(format!("JSON string expected at byte {}", self.at));
        }
        self.at += 1;
        let mut out: Vec<u8> = Vec::new();
        loop {
            let Some(c) = self.peek() else { return Err("JSON string is not closed".into()) };
            self.at += 1;
            match c {
                b'"' => return String::from_utf8(out).map_err(|e| e.to_string()),
                b'\\' => {
                    let Some(e) = self.peek() else { return Err("JSON escape is cut off".into()) };
                    self.at += 1;
                    let ch = match e {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let first = self.hex4()?;
                            if char::from_u32(first).is_some() {
                                char::from_u32(first).unwrap()
                            } else {
                                // A surrogate pair: \uD8xx\uDCxx.
                                self.expect_raw(b"\\u")?;
                                let second = self.hex4()?;
                                char::decode_utf16([first as u16, second as u16])
                                    .next()
                                    .and_then(Result::ok)
                                    .ok_or("JSON has a broken surrogate pair")?
                            }
                        }
                        _ => return Err(format!("JSON has an unknown escape at byte {}", self.at)),
                    };
                    out.extend_from_slice(ch.to_string().as_bytes());
                }
                c => out.push(c),
            }
        }
    }
    fn expect_raw(&mut self, text: &[u8]) -> Result<(), String> {
        if self.bytes[self.at..].starts_with(text) {
            self.at += text.len();
            Ok(())
        } else {
            Err(format!("JSON expected {:?} at byte {}", String::from_utf8_lossy(text), self.at))
        }
    }
    fn hex4(&mut self) -> Result<u32, String> {
        // \u is followed by the hex digits of one UTF-16 code unit, as many as u16::MAX has.
        let digits = format!("{:x}", u16::MAX).len();
        let end = self.at + digits;
        let text = self.bytes.get(self.at..end).ok_or("JSON \\u escape is cut off")?;
        let text = std::str::from_utf8(text).map_err(|e| e.to_string())?;
        self.at = end;
        u32::from_str_radix(text, 16).map_err(|e| e.to_string())
    }
}
