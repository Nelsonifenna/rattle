struct Mix {
    state: u64,
}

impl Mix {
    fn next(&mut self) -> u64 {
        self.state ^= self.state << 13;
        self.state ^= self.state >> 7;
        self.state ^= self.state << 17;
        self.state
    }

    fn add(&mut self, value: u128) {
        self.state = (self.state ^ value as u64).wrapping_mul(0x100_0000_01b3).rotate_left(9);
        self.state = (self.state ^ (value >> 64) as u64).wrapping_mul(0x100_0000_01b3).rotate_left(9);
    }
}

fn unsigned(a: u128, b: u128, mix: &mut Mix) {
    mix.add(a.wrapping_add(b));
    mix.add(a.wrapping_sub(b));
    mix.add(a.wrapping_mul(b));
    mix.add(a.checked_add(b).unwrap_or(7));
    mix.add(a.checked_sub(b).unwrap_or(8));
    mix.add(a.checked_mul(b).unwrap_or(9));
    let (sum, carried) = a.overflowing_add(b);
    mix.add(sum ^ carried as u128);
    if b != 0 {
        mix.add(a / b);
        mix.add(a % b);
    }
    mix.add(a.wrapping_shl(b as u32));
    mix.add(a.wrapping_shr(b as u32));
    mix.add(a.rotate_left(b as u32 & 127));
    mix.add(a.leading_zeros() as u128);
    mix.add(a.trailing_zeros() as u128);
    mix.add(a.count_ones() as u128);
    mix.add(a.swap_bytes() ^ a.reverse_bits().rotate_left(3));
    mix.add((a & b) ^ (a | b) ^ !a);
    mix.add((a < b) as u128 + 2 * (a <= b) as u128 + 4 * (a == b) as u128);
    mix.add(a.min(b) ^ a.max(b));
    mix.add(a as u8 as u128 + a as u16 as u128 + a as u32 as u128 + a as u64 as u128);
}

fn signed(a: i128, b: i128, mix: &mut Mix) {
    mix.add(a.wrapping_add(b) as u128);
    mix.add(a.wrapping_sub(b) as u128);
    mix.add(a.wrapping_mul(b) as u128);
    mix.add(a.checked_add(b).unwrap_or(7) as u128);
    mix.add(a.checked_sub(b).unwrap_or(8) as u128);
    mix.add(a.wrapping_shl(b as u32) as u128);
    mix.add(a.wrapping_shr(b as u32) as u128);
    mix.add(a.wrapping_neg() as u128);
    if b != 0 {
        mix.add(a.wrapping_div(b) as u128);
        mix.add(a.wrapping_rem(b) as u128);
        mix.add(a.checked_div(b).unwrap_or(11) as u128);
    }
    mix.add((a < b) as u128 + 2 * (a <= b) as u128 + 4 * (a == b) as u128);
    mix.add(a.min(b) as u128 ^ a.max(b) as u128);
    mix.add(a as i8 as i128 as u128 ^ a as i64 as i128 as u128);
}

fn edge(index: u64, random: u128) -> u128 {
    match index % 8 {
        0 => 0,
        1 => 1,
        2 => u128::MAX,
        3 => 1 << 127,
        4 => (1 << 127) - 1,
        5 => 1 << 64,
        6 => u64::MAX as u128,
        _ => random,
    }
}

fn main() {
    let mut source = Mix { state: 0x9e37_79b9_7f4a_7c15 };
    let mut mix = Mix { state: 1 };
    let mut round = 0;
    while round < 3000 {
        let wide = (source.next() as u128) << 64 | source.next() as u128;
        let short = source.next() as u128 >> (source.next() % 64);
        let a = edge(round, wide);
        let b = edge(round / 8, if round % 3 == 0 { short } else { wide >> (round % 100) });
        unsigned(a, b, &mut mix);
        signed(a as i128, b as i128, &mut mix);
        round += 1;
    }
    println!("wide {:016x}", mix.state);
    println!("{} {}", u128::MAX, u128::MAX / 3);
    println!("{:x} {:#b}", 0x1234_5678_9abc_def0_0fed_cba9_8765_4321u128, 5u128);
    println!("{}", i128::MAX);
    println!("{}", -170141183460469231731687303715884105727i128);
    println!("{}", (7u64 as u128 * u64::MAX as u128) % 1_000_000_007);
    println!("{}", (-5i64) as i128 as u128 >> 100);
}
