use core::future::Future;
use core::task::{Context, Poll, Waker};

#[derive(Drop)]
struct Pause {
    left: u32,
}

impl Future for Pause {
    type Output = u32;

    fn poll(&pin mut self, _context: &mut Context<'_>) -> Poll<u32> {
        if self.left == 0 {
            return Poll::Ready(7);
        }
        self.left -= 1;
        Poll::Pending
    }

    fn finish(pin self) {}
}

fn run<F: Future + Drop>(mut future: F) -> (F::Output, u32) {
    let mut context = Context::from_waker(Waker::noop());
    let mut polls = 0;
    loop {
        polls += 1;
        if let Poll::Ready(output) = F::poll(&pin mut future, &mut context) {
            return (output, polls);
        }
    }
}

async fn pause(times: u32) -> u32 {
    Pause { left: times }.await
}

async fn in_loops(rounds: u32) -> u64 {
    let mut sum = 0u64;
    let mut round = 0;
    while round < rounds {
        let mut inner = 0;
        loop {
            if inner == round {
                break;
            }
            sum += pause(inner % 3).await as u64 + inner as u64;
            inner += 1;
        }
        if round % 2 == 0 {
            sum = sum * 3 + pause(1).await as u64;
        } else {
            pause(0).await;
            sum += 1;
        }
        round += 1;
    }
    sum
}

enum Step {
    Wait(u32),
    Add(u64),
    Twice(u32, u32),
    Stop,
}

async fn in_arms(steps: &[Step]) -> u64 {
    let mut total = 0u64;
    let mut index = 0;
    while index < steps.len() {
        match &steps[index] {
            Step::Wait(times) => {
                total += pause(*times).await as u64;
            }
            Step::Add(amount) => total += *amount,
            Step::Twice(first, second) => {
                let one = pause(*first).await;
                let two = pause(*second).await;
                total = total * 2 + (one + two) as u64;
            }
            Step::Stop => return total + 1000,
        }
        index += 1;
    }
    total
}

async fn keeps(text: &str, numbers: Vec<u32>) -> String {
    let mut out = String::new();
    for number in numbers {
        let waited = pause(number).await;
        out.push_str(text);
        out.push_str(&format!("{}", number + waited));
    }
    out
}

async fn early(limit: u32) -> u32 {
    let mut seen = 0;
    loop {
        let got = pause(seen).await;
        seen += 1;
        if seen < limit {
            continue;
        }
        return got + seen;
    }
}

struct Noisy {
    name: u32,
}

impl Drop for Noisy {
    fn drop(&mut self) {
        println!("dropped {}", self.name);
    }
}

async fn holds(first: u32) -> u32 {
    let one = Noisy { name: first };
    let waited = pause(2).await;
    let two = Noisy { name: first + 1 };
    pause(1).await;
    waited + one.name + two.name
}

fn run_for<F: Future + Drop>(mut polls: u32, mut future: F) -> Option<F::Output> {
    let mut context = Context::from_waker(Waker::noop());
    while polls > 0 {
        if let Poll::Ready(output) = F::poll(&pin mut future, &mut context) {
            return Some(output);
        }
        polls -= 1;
    }
    None
}

fn main() -> u8 {
    let (a, polls) = run(in_loops(6));
    println!("{} {}", a, polls);
    let steps = [
        Step::Add(5),
        Step::Wait(2),
        Step::Twice(1, 3),
        Step::Add(9),
        Step::Wait(0),
        Step::Stop,
        Step::Add(1),
    ];
    let (b, polls) = run(in_arms(&steps));
    println!("{} {}", b, polls);
    let (c, polls) = run(keeps("n", vec![3, 0, 2]));
    println!("{} {}", c, polls);
    let (d, polls) = run(async move {
        let first = pause(2).await;
        let second = in_loops(2).await;
        first as u64 + second
    });
    println!("{} {}", d, polls);
    let (e, polls) = run(early(4));
    println!("{} {}", e, polls);
    for polls in [1, 3, 4, 9] {
        match run_for(polls, holds(polls * 10)) {
            Some(sum) => println!("after {} polls {}", polls, sum),
            None => println!("after {} polls nothing", polls),
        }
    }
    ((a + b + d) % 200) as u8
}
