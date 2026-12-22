use std::cell::{Cell, RefCell};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

static GREETING: &str = "a static string";
static PRIMES: [u16; 6] = [2, 3, 5, 7, 11, 13];
static COUNTER: AtomicU32 = AtomicU32::new(5);
static TOTAL: AtomicU64 = AtomicU64::new(0);
static NAMES: Mutex<Vec<String>> = Mutex::new(Vec::new());
const LIMIT: usize = 4;
const TABLE: [(u8, &str); 3] = [(1, "one"), (2, "two"), (3, "three")];

thread_local! {
    static DEPTH: Cell<u32> = Cell::new(0);
    static LOG: RefCell<Vec<u32>> = RefCell::new(Vec::new());
}

fn visit(levels: u32) -> u32 {
    DEPTH.with(|depth| depth.set(depth.get() + 1));
    LOG.with(|log| log.borrow_mut().push(levels));
    if levels == 0 { DEPTH.with(|depth| depth.get()) } else { visit(levels - 1) }
}

fn next_id() -> u32 {
    COUNTER.fetch_add(1, Ordering::Relaxed)
}

fn main() {
    println!("{GREETING} {}", GREETING.len());
    println!("{:?} {}", &PRIMES[1..LIMIT], PRIMES.iter().map(|prime| *prime as u32).sum::<u32>());
    println!("{} {} {}", next_id(), next_id(), COUNTER.load(Ordering::SeqCst));
    for (number, name) in TABLE {
        TOTAL.fetch_add(number as u64 * name.len() as u64, Ordering::Relaxed);
    }
    println!("{} {:?}", TOTAL.load(Ordering::Relaxed), COUNTER.compare_exchange(7, 100, Ordering::SeqCst, Ordering::SeqCst));
    println!("{:?} {}", COUNTER.compare_exchange(7, 1, Ordering::SeqCst, Ordering::SeqCst), COUNTER.swap(3, Ordering::SeqCst));
    {
        let mut names = NAMES.lock().unwrap();
        names.push(String::from("first"));
        names.push(format!("id {}", next_id()));
    }
    println!("{:?}", NAMES.lock().unwrap());
    println!("{} {:?}", visit(6), LOG.with(|log| log.borrow().clone()));
    let shared = RefCell::new(vec![1, 2]);
    shared.borrow_mut().push(3);
    println!("{:?} {}", shared.borrow(), shared.try_borrow_mut().is_ok());
}
