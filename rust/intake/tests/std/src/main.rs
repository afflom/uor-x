//! A std program whose standard output does not depend on the host's clock or randomness: it prints what it
//! computes, its arguments after the program's name, and facts about the clock and the hash map that hold whatever
//! the host answers.
use std::collections::HashMap;
use std::time::Instant;

fn main() {
    let started = Instant::now();
    println!("hello from std");
    let name = "lanes";
    let count = 3u32;
    println!("{name} has {count} parts, {:>6}|{:<4}|{:08.3}", "right", "left", 3.14159f64);

    let mut words: HashMap<String, usize> = HashMap::new();
    for word in "the quick brown fox jumps over the lazy dog the end".split(' ') {
        *words.entry(word.to_string()).or_insert(0) += 1;
    }
    let mut counted: Vec<(&String, &usize)> = words.iter().collect();
    counted.sort();
    for (word, n) in counted {
        println!("{word}: {n}");
    }

    let args: Vec<String> = std::env::args().skip(1).collect();
    println!("{} arguments: {:?}", args.len(), args);

    let later = Instant::now();
    println!("the clock is monotonic: {}", later >= started);
}
