use std::fmt::Display;

trait Animal {
    fn name(&self) -> String;
    fn legs(&self) -> u32;
    fn describe(&self) -> String {
        format!("{} has {} legs", self.name(), self.legs())
    }
}

struct Dog {
    name: String,
}

struct Bird;

struct Insect {
    pairs: u32,
}

impl Animal for Dog {
    fn name(&self) -> String {
        self.name.clone()
    }
    fn legs(&self) -> u32 {
        4
    }
}

impl Animal for Bird {
    fn name(&self) -> String {
        String::from("a bird")
    }
    fn legs(&self) -> u32 {
        2
    }
    fn describe(&self) -> String {
        String::from("a bird flies")
    }
}

impl Animal for Insect {
    fn name(&self) -> String {
        String::from("an insect")
    }
    fn legs(&self) -> u32 {
        self.pairs * 2
    }
}

trait Stack<T> {
    fn put(&mut self, value: T);
    fn take(&mut self) -> Option<T>;
}

impl<T> Stack<T> for Vec<T> {
    fn put(&mut self, value: T) {
        self.push(value);
    }
    fn take(&mut self) -> Option<T> {
        self.pop()
    }
}

fn largest<T: PartialOrd + Copy>(values: &[T]) -> T {
    let mut best = values[0];
    for value in values {
        if *value > best {
            best = *value;
        }
    }
    best
}

fn show_all<T: Display>(values: &[T]) -> String {
    let mut text = String::new();
    for value in values {
        text.push_str(&format!("<{value}>"));
    }
    text
}

fn apply<F: Fn(i64) -> i64>(times: u32, start: i64, step: F) -> i64 {
    let mut value = start;
    for _ in 0..times {
        value = step(value);
    }
    value
}

fn count_calls(mut each: impl FnMut() -> u32) -> u32 {
    each() + each() + each()
}

fn double(value: i64) -> i64 {
    value * 2
}

fn negate(value: i64) -> i64 {
    -value
}

fn total_legs(animals: &[Box<dyn Animal>]) -> u32 {
    animals.iter().map(|animal| animal.legs()).sum()
}

fn make(kind: u32) -> Box<dyn Fn(u32) -> u32> {
    if kind == 0 { Box::new(move |value| value + 1) } else { Box::new(move |value| value * kind) }
}

struct Countdown {
    left: u32,
}

impl Iterator for Countdown {
    type Item = u32;
    fn next(&mut self) -> Option<u32> {
        if self.left == 0 {
            return None;
        }
        self.left -= 1;
        Some(self.left)
    }
}

fn main() {
    let animals: Vec<Box<dyn Animal>> = vec![
        Box::new(Dog { name: String::from("Rex") }),
        Box::new(Bird),
        Box::new(Insect { pairs: 3 }),
    ];
    for animal in &animals {
        println!("{}", animal.describe());
    }
    println!("{}", total_legs(&animals));
    let one: &dyn Animal = &Bird;
    println!("{}", one.name());

    let mut stack: Vec<&str> = Vec::new();
    stack.put("a");
    stack.put("b");
    println!("{:?} {:?} {:?}", stack.take(), stack.take(), stack.take());

    println!("{} {} {}", largest(&[3, 9, 2]), largest(&[1.5, -2.0]), largest(&['x', 'b']));
    println!("{} {}", show_all(&[1u8, 2, 3]), show_all(&["p", "q"]));

    let offset = 5;
    println!("{} {}", apply(3, 1, |value| value * 3 + offset), apply(4, 1, double));
    let table: [fn(i64) -> i64; 3] = [double, negate, double];
    let mut value = 7;
    for step in table {
        value = step(value);
    }
    println!("{value}");
    let mut calls = 0;
    println!("{}", count_calls(|| { calls += 10; calls }));
    println!("{calls}");
    let makers = [make(0), make(3), make(10)];
    println!("{:?}", makers.iter().map(|maker| maker(4)).collect::<Vec<u32>>());

    let evens: Vec<u32> = Countdown { left: 10 }.filter(|value| value % 2 == 0).collect();
    let folded = Countdown { left: 6 }.zip(evens.iter()).fold(0, |sum, (a, b)| sum + a * b);
    println!("{:?} {folded}", evens);
    let words = ["delta", "alpha", "charlie", "bravo"];
    let mut sorted: Vec<&str> = words.iter().copied().filter(|word| word.len() == 5).collect();
    sorted.sort();
    let lengths: Vec<(usize, char)> = words.iter().enumerate().map(|(at, word)| (at + word.len(), word.chars().last().unwrap_or('?'))).collect();
    println!("{:?} {:?}", sorted, lengths);
    println!("{:?}", (1..=5).rev().skip(1).step_by(2).chain(7..9).collect::<Vec<i32>>());
    println!("{:?} {:?}", words.iter().position(|word| *word == "charlie"), words.iter().any(|word| word.is_empty()));
}
