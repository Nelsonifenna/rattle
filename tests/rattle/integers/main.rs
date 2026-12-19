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

    fn add(&mut self, value: u64) {
        self.state = (self.state ^ value).wrapping_mul(0x100_0000_01b3).rotate_left(9);
    }
}

macro_rules! unsigned {
    ($name:ident, $ty:ty) => {
        fn $name(a: $ty, b: $ty, mix: &mut Mix) {
            mix.add(a.wrapping_add(b) as u64);
            mix.add(a.wrapping_sub(b) as u64);
            mix.add(a.wrapping_mul(b) as u64);
            mix.add(a.saturating_add(b) as u64);
            mix.add(a.saturating_sub(b) as u64);
            mix.add(a.saturating_mul(b) as u64);
            mix.add(a.checked_add(b).unwrap_or(7) as u64);
            mix.add(a.checked_sub(b).unwrap_or(8) as u64);
            mix.add(a.checked_mul(b).unwrap_or(9) as u64);
            let (sum, carried) = a.overflowing_add(b);
            mix.add(sum as u64 ^ carried as u64);
            let (product, lost) = a.overflowing_mul(b);
            mix.add(product as u64 ^ lost as u64);
            if b != 0 {
                mix.add((a / b) as u64);
                mix.add((a % b) as u64);
            }
            mix.add(a.wrapping_shl(b as u32) as u64);
            mix.add(a.wrapping_shr(b as u32) as u64);
            mix.add(a.rotate_left(b as u32 & 63) as u64);
            mix.add(a.rotate_right(b as u32 & 63) as u64);
            mix.add(a.leading_zeros() as u64);
            mix.add(a.trailing_zeros() as u64);
            mix.add(a.count_ones() as u64);
            mix.add(a.swap_bytes() as u64);
            mix.add(a.reverse_bits() as u64);
            mix.add((a & b) as u64 ^ (a | b) as u64 ^ (a ^ b) as u64 ^ (!a) as u64);
            mix.add((a < b) as u64 + 2 * (a <= b) as u64 + 4 * (a == b) as u64);
            mix.add(a.min(b) as u64 ^ a.max(b) as u64);
            mix.add(a.abs_diff(b) as u64);
            mix.add(a.wrapping_pow(3) as u64);
        }
    };
}

macro_rules! signed {
    ($name:ident, $ty:ty) => {
        fn $name(a: $ty, b: $ty, mix: &mut Mix) {
            mix.add(a.wrapping_add(b) as u64);
            mix.add(a.wrapping_sub(b) as u64);
            mix.add(a.wrapping_mul(b) as u64);
            mix.add(a.saturating_add(b) as u64);
            mix.add(a.saturating_sub(b) as u64);
            mix.add(a.saturating_mul(b) as u64);
            mix.add(a.checked_add(b).unwrap_or(7) as u64);
            mix.add(a.checked_sub(b).unwrap_or(8) as u64);
            mix.add(a.checked_mul(b).unwrap_or(9) as u64);
            mix.add(a.checked_div(b).unwrap_or(10) as u64);
            mix.add(a.checked_rem(b).unwrap_or(11) as u64);
            let (sum, carried) = a.overflowing_add(b);
            mix.add(sum as u64 ^ carried as u64);
            let (difference, borrowed) = a.overflowing_sub(b);
            mix.add(difference as u64 ^ borrowed as u64);
            let (product, lost) = a.overflowing_mul(b);
            mix.add(product as u64 ^ lost as u64);
            if b != 0 {
                mix.add(a.wrapping_div(b) as u64);
                mix.add(a.wrapping_rem(b) as u64);
                mix.add(a.saturating_div(b) as u64);
            }
            mix.add(a.wrapping_shl(b as u32) as u64);
            mix.add(a.wrapping_shr(b as u32) as u64);
            mix.add(a.rotate_left(b as u32 & 63) as u64);
            mix.add(a.leading_zeros() as u64);
            mix.add(a.trailing_zeros() as u64);
            mix.add(a.count_ones() as u64);
            mix.add(a.swap_bytes() as u64);
            mix.add(a.reverse_bits() as u64);
            mix.add(a.wrapping_abs() as u64);
            mix.add(a.saturating_abs() as u64);
            mix.add(a.wrapping_neg() as u64);
            mix.add(a.signum() as u64);
            mix.add((a & b) as u64 ^ (a | b) as u64 ^ (a ^ b) as u64 ^ (!a) as u64);
            mix.add((a < b) as u64 + 2 * (a <= b) as u64 + 4 * (a == b) as u64);
            mix.add(a.min(b) as u64 ^ a.max(b) as u64);
            mix.add(a.unsigned_abs() as u64);
        }
    };
}

unsigned!(mix_u8, u8);
unsigned!(mix_u16, u16);
unsigned!(mix_u32, u32);
unsigned!(mix_u64, u64);
unsigned!(mix_usize, usize);
signed!(mix_i8, i8);
signed!(mix_i16, i16);
signed!(mix_i32, i32);
signed!(mix_i64, i64);
signed!(mix_isize, isize);

fn edge(index: u64, random: u64) -> u64 {
    match index % 8 {
        0 => 0,
        1 => 1,
        2 => u64::MAX,
        3 => 1 << 63,
        4 => (1 << 63) - 1,
        5 => 0x80,
        6 => 0x8000_0000,
        _ => random,
    }
}

fn main() {
    let mut source = Mix { state: 0x9e37_79b9_7f4a_7c15 };
    let mut mix = Mix { state: 1 };
    let mut round = 0;
    while round < 4000 {
        let a = edge(round, source.next());
        let b = edge(round / 8, source.next());
        mix_u8(a as u8, b as u8, &mut mix);
        mix_u16(a as u16, b as u16, &mut mix);
        mix_u32(a as u32, b as u32, &mut mix);
        mix_u64(a, b, &mut mix);
        mix_usize(a as usize, b as usize, &mut mix);
        mix_i8(a as i8, b as i8, &mut mix);
        mix_i16(a as i16, b as i16, &mut mix);
        mix_i32(a as i32, b as i32, &mut mix);
        mix_i64(a as i64, b as i64, &mut mix);
        mix_isize(a as isize, b as isize, &mut mix);
        if round % 500 == 0 {
            println!("round {round}: {:016x}", mix.state);
        }
        round += 1;
    }
    println!("integers {:016x}", mix.state);
    println!("{} {} {} {}", i8::MIN, i16::MAX, u32::MAX, i64::MIN);
    println!("{:>8} {:<6}| {:+} {:#x} {:#b} {:05}", 42u8, -7i32, 9i64, 255u16, 5u8, 33u32);
    println!("{}", u64::MAX as i8 as i64 as u16 as i32);
    let narrow: Result<u8, _> = u8::try_from(300u32);
    println!("{:?} {:?}", narrow.is_err(), i16::try_from(-5i64));
    println!("{:?} {:?}", "12345".parse::<u32>(), "-9x".parse::<i8>().is_err());
}
