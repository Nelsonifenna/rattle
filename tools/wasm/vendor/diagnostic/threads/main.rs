use std::cell::Cell;
use std::sync::atomic::{AtomicBool, AtomicI8, AtomicU16, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

thread_local! {
    static CALLS: Cell<u32> = Cell::new(0);
}

static TOTAL: AtomicU64 = AtomicU64::new(0);

fn note() -> u32 {
    CALLS.with(|calls| {
        calls.set(calls.get() + 1);
        calls.get()
    })
}

fn collatz(mut n: u64) -> u32 {
    let mut steps = 0;
    while n != 1 {
        n = if n % 2 == 0 { n / 2 } else { 3 * n + 1 };
        steps += 1;
    }
    steps
}

fn sum_bands(threads: usize, pixels: &mut [u32], width: usize) {
    let mut queues: Vec<Vec<(usize, &mut [u32])>> = Vec::new();
    for _ in 0..threads {
        queues.push(Vec::new());
    }
    let mut n = 0;
    for rows in pixels.chunks_mut(width) {
        queues[n % threads].push((n, rows));
        n += 1;
    }
    thread::scope(|scope| {
        for queue in queues {
            scope.spawn(move || {
                for (row, cells) in queue {
                    let mut x = 0;
                    while x < cells.len() {
                        cells[x] = collatz((row * 131 + x + 1) as u64);
                        x += 1;
                    }
                }
            });
        }
    });
}

fn main() {
    let shared = Arc::new(Mutex::new(Vec::new()));
    let counter = Arc::new(AtomicU32::new(0));
    let mut handles = Vec::new();
    for id in 0..6u32 {
        let shared = shared.clone();
        let counter = counter.clone();
        handles.push(thread::spawn(move || {
            let mut local = 0u64;
            for step in 0..60u32 {
                counter.fetch_add(1, Ordering::SeqCst);
                TOTAL.fetch_add((id * step) as u64, Ordering::Relaxed);
                local += note() as u64;
            }
            shared.lock().unwrap().push(id);
            local
        }));
    }
    let mut sums = Vec::new();
    for handle in handles {
        sums.push(handle.join().unwrap());
    }
    let mut seen = shared.lock().unwrap().clone();
    seen.sort();
    println!("{:?} {:?}", seen, sums);
    println!("{} {} {}", counter.load(Ordering::SeqCst), TOTAL.load(Ordering::SeqCst), note());

    let small = AtomicI8::new(-3);
    let middle = AtomicU16::new(65000);
    let bits = AtomicU16::new(0xf0f0);
    let flag = AtomicBool::new(false);
    let most = AtomicUsize::new(0);
    thread::scope(|scope| {
        for id in 0..4usize {
            let small = &small;
            let middle = &middle;
            let bits = &bits;
            let flag = &flag;
            let most = &most;
            scope.spawn(move || {
                for step in 0..25usize {
                    small.fetch_add(1, Ordering::SeqCst);
                    small.fetch_sub(1, Ordering::SeqCst);
                    bits.fetch_xor(1 << id, Ordering::SeqCst);
                    bits.fetch_or(0x100 << id, Ordering::SeqCst);
                    bits.fetch_and(!(0x1000 << id), Ordering::SeqCst);
                    most.fetch_max(id * 1000 + step, Ordering::SeqCst);
                    let mut now = middle.load(Ordering::SeqCst);
                    loop {
                        match middle.compare_exchange(now, now.wrapping_add(3), Ordering::SeqCst, Ordering::SeqCst) {
                            Ok(_) => break,
                            Err(other) => now = other,
                        }
                    }
                }
                flag.store(true, Ordering::Release);
            });
        }
    });
    println!(
        "{} {} {} {} {} {} {}",
        small.load(Ordering::SeqCst),
        middle.load(Ordering::SeqCst),
        bits.fetch_nand(0x0ff0, Ordering::SeqCst),
        bits.load(Ordering::SeqCst),
        flag.swap(false, Ordering::SeqCst),
        most.load(Ordering::SeqCst),
        small.fetch_min(-100, Ordering::SeqCst)
    );

    let width = 16;
    let mut pixels = vec![0u32; width * 12];
    let mut frames = 0u64;
    for round in 0..10usize {
        sum_bands(1 + round % 5, &mut pixels, width);
        let mut sum = 0u64;
        for value in pixels.iter() {
            sum = sum.wrapping_mul(31).wrapping_add(*value as u64);
        }
        frames = frames.wrapping_add(sum);
    }
    println!("{}", frames);

    let deep = thread::Builder::new()
        .stack_size(4 << 20)
        .spawn(|| {
            fn depth(n: u32) -> u32 {
                let pad = [n; 64];
                if n == 0 { pad[0] } else { depth(n - 1) + pad[63] % 2 }
            }
            depth(6000)
        })
        .unwrap();
    println!("{}", deep.join().unwrap());
}
