use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

fn main() {
    let text = "the quick brown fox jumps over the lazy dog and the quick cat naps";
    let mut counts: HashMap<&str, u32> = HashMap::new();
    for word in text.split(' ') {
        *counts.entry(word).or_insert(0) += 1;
    }
    let mut pairs: Vec<(&str, u32)> = counts.iter().map(|(word, count)| (*word, *count)).collect();
    pairs.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    println!("{:?}", &pairs[..4]);
    println!("{} {:?} {:?}", counts.len(), counts.get("the"), counts.get("wolf"));

    let mut ordered: BTreeMap<u32, String> = BTreeMap::new();
    let mut seed = 12345u32;
    for _ in 0..200 {
        seed = seed.wrapping_mul(1103515245).wrapping_add(12345);
        ordered.insert(seed >> 20, format!("v{}", seed % 97));
    }
    let first: Vec<(&u32, &String)> = ordered.iter().take(3).collect();
    println!("{} {:?} {:?}", ordered.len(), first, ordered.range(1000..1100).count());
    let removed = ordered.remove(&first_key(&ordered));
    println!("{:?} {}", removed.is_some(), ordered.len());

    let mut seen: HashSet<u64> = HashSet::new();
    let mut tree: BTreeSet<u64> = BTreeSet::new();
    let mut value = 1u64;
    for _ in 0..5000 {
        value = value.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        seen.insert(value >> 52);
        tree.insert(value >> 52);
    }
    println!("{} {} {:?} {:?}", seen.len(), tree.len(), tree.iter().next(), tree.iter().next_back());
    println!("{}", tree.iter().all(|key| seen.contains(key)));

    let mut queue: VecDeque<i32> = VecDeque::new();
    for at in 0..20 {
        if at % 3 == 0 {
            queue.push_front(at);
        } else {
            queue.push_back(-at);
        }
        if at % 5 == 4 {
            queue.pop_front();
        }
    }
    println!("{:?}", queue);

    let mut numbers: Vec<u64> = (0..1000).map(|at| (at * 7919 + 13) % 1009).collect();
    numbers.sort_unstable();
    numbers.dedup();
    let sum: u64 = numbers.iter().sum();
    println!("{} {} {:?}", numbers.len(), sum, &numbers[numbers.len() - 3..]);
    numbers.retain(|number| number % 10 == 3);
    numbers.truncate(5);
    numbers.insert(1, 99);
    numbers.extend_from_slice(&[1, 2]);
    println!("{:?} {:?}", numbers, numbers.iter().rev().take(2).collect::<Vec<&u64>>());

    let mut line = String::new();
    for (at, word) in text.split_whitespace().enumerate() {
        if at % 2 == 0 {
            line.push_str(&word.to_uppercase());
        } else {
            line.push_str(word);
        }
        line.push('-');
    }
    println!("{line}");
    println!("{:?} {:?} {:?}", text.find("fox"), text.rfind("the"), text.find("wolf"));
    println!("{} {} {}", text.contains("lazy dog"), text.starts_with("the"), text.replace("the ", ""));
    println!("{:?}", "a,b,,c".split(',').collect::<Vec<&str>>());
    println!("{:?}", "  padded\t\n".trim());
    println!("{:?}", "line one\nline two\r\nline three".lines().map(|line| line.len()).collect::<Vec<usize>>());
    println!("{:?} {:?}", "ünïcödé".char_indices().map(|(at, _)| at).collect::<Vec<usize>>(), "ünïcödé".len());
    println!("{:?}", "key=value=more".split_once('='));
    println!("{:?}", "10 20 x 40".split(' ').map(|part| part.parse::<i32>().unwrap_or(-1)).collect::<Vec<i32>>());
    let bytes = text.as_bytes();
    println!("{:?} {}", bytes.iter().position(|byte| *byte == b'z'), bytes.iter().filter(|byte| **byte == b' ').count());
    let long = "x".repeat(300) + "needle" + &"y".repeat(200);
    println!("{:?} {:?} {}", long.find("needle"), long.find('y'), long.is_ascii());
    println!("{:>10}|{:<10}|{:^10}|{:*>6}", "right", "left", "mid", 42);
}

fn first_key(map: &BTreeMap<u32, String>) -> u32 {
    match map.keys().next() {
        Some(key) => *key,
        None => 0,
    }
}
