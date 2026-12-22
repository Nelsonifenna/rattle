fn pick(values: &[u32], index: usize) -> u32 {
    values[index]
}

fn main() {
    let values = [3, 5, 8];
    println!("{}", pick(&values, 2));
    let wanted: Option<u32> = None;
    println!("{}", wanted.unwrap_or(4));
    let total = values.iter().sum::<u32>();
    if total == 16 {
        panic!("the total is {total}, as it has to be");
    }
    println!("not reached");
}
