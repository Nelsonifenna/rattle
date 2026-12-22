export const nested = (body) =>
    Buffer.from(`#![dialect(Rust)]
use std::thread;

fn main() {
    let outer = thread::spawn(|| {
        let inner = thread::spawn(|| -> u32 { ${body} });
        inner.join().unwrap()
    });
    println!("{}", outer.join().unwrap());
}`)
export const exhausted = Buffer.from(`#![dialect(Rust)]
use std::thread;

fn main() {
    let mut workers = Vec::new();
    for _ in 0..17 {
        workers.push(thread::spawn(|| -> u32 { loop {} }));
    }
    for worker in workers {
        println!("{}", worker.join().unwrap());
    }
}`)
