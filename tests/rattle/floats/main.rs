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

    fn double(&mut self, value: f64) {
        self.add(if value.is_nan() { 0x7ff8_0000_0000_0000 } else { value.to_bits() });
    }

    fn single(&mut self, value: f32) {
        self.add(if value.is_nan() { 0x7fc0_0000 } else { value.to_bits() as u64 });
    }
}

fn doubles(a: f64, b: f64, mix: &mut Mix) {
    mix.double(a + b);
    mix.double(a - b);
    mix.double(a * b);
    mix.double(a / b);
    mix.double(a % b);
    mix.double(-a);
    mix.double(a.abs());
    mix.double(a.sqrt());
    mix.double(a.floor());
    mix.double(a.ceil());
    mix.double(a.trunc());
    mix.double(a.round());
    mix.double(a.min(b));
    mix.double(a.max(b));
    mix.double(a.copysign(b));
    mix.add((a < b) as u64 + 2 * (a <= b) as u64 + 4 * (a == b) as u64 + 8 * (a != b) as u64);
    mix.add(a.is_nan() as u64 + 2 * a.is_finite() as u64 + 4 * a.is_infinite() as u64);
    mix.add(a as i8 as u64);
    mix.add(a as u8 as u64);
    mix.add(a as i16 as u64);
    mix.add(a as u16 as u64);
    mix.add(a as i32 as u64);
    mix.add(a as u32 as u64);
    mix.add(a as i64 as u64);
    mix.add(a as u64);
    mix.single(a as f32);
}

fn singles(a: f32, b: f32, mix: &mut Mix) {
    mix.single(a + b);
    mix.single(a - b);
    mix.single(a * b);
    mix.single(a / b);
    mix.single(a % b);
    mix.single(a.sqrt());
    mix.single(a.floor());
    mix.single(a.ceil());
    mix.single(a.trunc());
    mix.single(a.round());
    mix.single(a.min(b));
    mix.single(a.max(b));
    mix.add((a < b) as u64 + 2 * (a <= b) as u64 + 4 * (a == b) as u64);
    mix.add(a as i32 as u64);
    mix.add(a as u64);
    mix.add(a as i64 as u64);
    mix.double(a as f64);
}

fn edge(index: u64, random: u64) -> f64 {
    match index % 16 {
        0 => 0.0,
        1 => -0.0,
        2 => 1.0,
        3 => -1.5,
        4 => f64::INFINITY,
        5 => f64::NEG_INFINITY,
        6 => f64::NAN,
        7 => 0.5,
        8 => 2.5,
        9 => -2.5,
        10 => 1e300,
        11 => 4.9e-324,
        12 => 255.9,
        13 => -129.0,
        14 => 9.3e18,
        _ => f64::from_bits(random),
    }
}

fn main() {
    let mut source = Mix { state: 0x9e37_79b9_7f4a_7c15 };
    let mut mix = Mix { state: 1 };
    let mut round = 0;
    while round < 4000 {
        let a = edge(round, source.next());
        let small = (source.next() % 2_000_001) as f64 / 1000.0 - 1000.0;
        let b = if round % 5 == 0 { small } else { edge(round / 16, source.next()) };
        doubles(a, b, &mut mix);
        doubles(small, b, &mut mix);
        singles(a as f32, b as f32, &mut mix);
        singles(f32::from_bits(source.next() as u32), small as f32, &mut mix);
        mix.double(source.next() as f64);
        mix.double(source.next() as i64 as f64);
        mix.single(source.next() as f32);
        mix.single(source.next() as i32 as f32);
        round += 1;
    }
    println!("floats {:016x}", mix.state);
    println!("{} {} {} {}", 1.5f64, -0.25f32, 1e21f64, 1.0e-7f64);
    println!("{:.3} {:8.2}| {:e}", 3.14159265f64, 2.0f32 / 3.0, 1234.5f64);
    println!("{} {} {}", f64::NAN, f64::INFINITY, -f64::INFINITY);
    println!("{} {}", 0.1f64 + 0.2, 100.0f32 / 3.0);
    println!("{:?} {:?}", "2.75".parse::<f64>(), "1e3".parse::<f32>());
    println!("{} {} {}", f64::MAX, f64::MIN_POSITIVE, f32::EPSILON);
    println!("{}", (2.0f64).powi(10) + 7.0f64.sqrt().floor());
    println!(
        "{:e} {:e} {:e} {}",
        0.1f64.mul_add(10.0, -1.0),
        0.1f32.mul_add(10.0, -1.0),
        f64::MAX.mul_add(2.0, -f64::MAX),
        f64::MAX.mul_add(2.0, f64::NEG_INFINITY)
    );
    println!(
        "{:016x} {:08x} {:016x}",
        (1.0f64 + f64::EPSILON).mul_add(1.0 - f64::EPSILON, -1.0).to_bits(),
        (1.0f32 + f32::EPSILON).mul_add(1.0 + f32::EPSILON, -1.0).to_bits(),
        f64::MIN_POSITIVE.mul_add(0.5, f64::MIN_POSITIVE * f64::EPSILON).to_bits()
    );
}
