// uorx-lanes: the native backend for uor-x lane rules.
//
//   uorx-lanes width   prints {"vectorBytes": N, "source": "...", "l1dBytes": N|null, "words": [...]}, read from the
//                      CPU at run time ("words": the bytes of each machine word an element may be held in).
//   uorx-lanes run     reads a plan on stdin and writes the outputs on stdout.
//
// Framing (both directions): a frame is its byte length as a little-endian u64, then that many bytes.
//   stdin:  frame 1  the rule, as rule.mjs's ruleBytes (canonical JSON, BigInts as {"integer": "<decimal>"})
//           frame 2  canonical JSON {"lengths": {column: element count}, "take": null | k | [k, ...]}
//                    take null (or absent): the host's width; k or a list: strip sizes taken in turn, cycling (each
//                    statement starts the cycle again); {"statements": [[k, ...], ...]}: every statement's strips
//           frame 3… each input column's canonical bytes, in the rule's input order
//   stdout: one frame per output column's canonical bytes, in the rule's output order
// An error prints a line on stderr and exits with failure; nothing is written on stdout.

mod eval;
mod json;
mod lanes;
mod machine;
mod nat;
mod ops;
mod rule;
mod softfloat;
mod wide;
mod width;

use eval::{Run, Take};
use json::{Json, quote};
use lanes::Lanes;
use rule::Rule;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::ExitCode;

const LENGTH_BYTES: usize = size_of::<u64>();

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("width") => width_command(),
        Some("run") => run_command(),
        _ => Err("usage: uorx-lanes width | uorx-lanes run < plan".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("uorx-lanes: {message}");
            ExitCode::FAILURE
        }
    }
}

fn width_command() -> Result<(), String> {
    let w = width::width();
    let words = [size_of::<u8>(), size_of::<u16>(), size_of::<u32>(), size_of::<u64>()];
    let words: Vec<String> = words.iter().map(usize::to_string).collect();
    println!(
        "{{\"vectorBytes\":{},\"source\":{},\"l1dBytes\":{},\"words\":[{}]}}",
        w.vector_bytes,
        quote(&w.source),
        w.l1d_bytes.map_or("null".to_string(), |b| b.to_string()),
        words.join(",")
    );
    Ok(())
}

// Cut the next frame off `input`.
fn frame<'a>(input: &mut &'a [u8], what: &str) -> Result<&'a [u8], String> {
    if input.len() < LENGTH_BYTES {
        return Err(format!("the plan ends before {what}"));
    }
    let (head, rest) = input.split_at(LENGTH_BYTES);
    let length = u64::from_le_bytes(head.try_into().expect("a length's bytes"));
    let length = usize::try_from(length).map_err(|_| format!("{what} is longer than this machine can hold"))?;
    if rest.len() < length {
        return Err(format!("the plan ends inside {what}"));
    }
    let (body, rest) = rest.split_at(length);
    *input = rest;
    Ok(body)
}

fn text(bytes: &[u8], what: &str) -> Result<Json, String> {
    Json::parse(std::str::from_utf8(bytes).map_err(|e| format!("{what} is not UTF-8: {e}"))?)
}

fn run_command() -> Result<(), String> {
    let mut input = Vec::new();
    std::io::stdin().read_to_end(&mut input).map_err(|e| e.to_string())?;
    let mut rest = input.as_slice();
    let rule = Rule::decode(&text(frame(&mut rest, "the rule")?, "the rule")?)?;
    let header = text(frame(&mut rest, "the header")?, "the header")?;
    let take = match header.get("take") {
        None | Some(Json::Null) => Take::Host,
        Some(Json::Array(sizes)) => Take::Cycle(sizes.iter().map(|s| s.integer()?.to_usize("a strip size")).collect::<Result<_, _>>()?),
        Some(listed @ Json::Object(_)) if listed.get("statements").is_some() => Take::Listed(
            listed.field("statements")?.as_array()?.iter()
                .map(|list| list.as_array()?.iter().map(|s| s.integer()?.to_usize("a strip size")).collect::<Result<Vec<_>, String>>())
                .collect::<Result<_, _>>()?,
        ),
        Some(size) => Take::Cycle(vec![size.integer()?.to_usize("a strip size")?]),
    };
    let lengths = header.get("lengths");
    let mut inputs = HashMap::new();
    for (column, ty) in &rule.inputs {
        let bytes = frame(&mut rest, &format!("input {column}"))?;
        let lanes = Lanes::from_canonical(*ty, bytes).map_err(|e| format!("input {column}: {e}"))?;
        if let Some(stated) = lengths.and_then(|l| l.get(column)) {
            let stated = stated.integer()?.to_usize("a length")?;
            if stated != lanes.len() {
                return Err(format!("input {column} has {} elements but the header says {stated}", lanes.len()));
            }
        }
        inputs.insert(column.clone(), lanes);
    }
    if !rest.is_empty() {
        return Err(format!("the plan has {} bytes after its last input", rest.len()));
    }
    let outputs = Run::new(&rule, width::width(), inputs).run(&take)?;
    let mut out = Vec::new();
    for column in &rule.outputs {
        let bytes = outputs[column].to_canonical(rule.columns[column]);
        out.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
        out.extend_from_slice(&bytes);
    }
    std::io::stdout().write_all(&out).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests;
