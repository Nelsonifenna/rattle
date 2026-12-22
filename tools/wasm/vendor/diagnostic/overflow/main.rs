fn deeper(level: u64, carried: [u64; 16]) -> u64 {
    let mut next = carried;
    next[(level % 16) as usize] += level;
    if level == u64::MAX {
        return next[0];
    }
    deeper(level + 1, next) + next[3]
}

fn main() {
    println!("going down");
    println!("{}", deeper(0, [1; 16]));
}
