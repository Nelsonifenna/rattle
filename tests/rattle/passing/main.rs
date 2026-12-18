#[derive(Clone, Copy, Debug, PartialEq)]
struct V3 {
    x: f32,
    y: f32,
    z: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Padded {
    small: u8,
    wide: u64,
    half: u16,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Ray {
    from: V3,
    along: V3,
}

#[derive(Clone, Copy, Debug)]
struct Big {
    cells: [u32; 12],
    count: usize,
    scale: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Spot {
    Nowhere,
    At(u64, u32),
}

fn v3(x: f32, y: f32, z: f32) -> V3 {
    V3 { x, y, z }
}

fn add(a: V3, b: V3) -> V3 {
    v3(a.x + b.x, a.y + b.y, a.z + b.z)
}

fn scale(a: V3, by: f32) -> V3 {
    v3(a.x * by, a.y * by, a.z * by)
}

fn swap_axes(a: V3) -> V3 {
    V3 { x: a.z, y: a.x, z: a.y }
}

fn at(ray: Ray, far: f32) -> V3 {
    add(ray.from, scale(ray.along, far))
}

fn turned(mut ray: Ray) -> Ray {
    ray.along = swap_axes(ray.along);
    ray.from.y += 1.5;
    ray
}

fn bump(mut value: Padded) -> Padded {
    value.small = value.small.wrapping_add(250);
    value.wide = value.wide.rotate_left(9) ^ value.half as u64;
    value.half = value.half.wrapping_mul(257);
    value
}

fn total(big: Big) -> u64 {
    let mut sum = 0u64;
    for cell in big.cells.iter() {
        sum += *cell as u64;
    }
    sum * big.count as u64
}

fn grown(big: Big) -> Big {
    let mut next = big;
    for (index, cell) in next.cells.iter_mut().enumerate() {
        *cell = cell.wrapping_mul(3).wrapping_add(big.cells[11 - index]);
    }
    next.count = big.count + 1;
    next.scale = big.scale * 0.5;
    next
}

fn changed(mut big: Big) -> Big {
    big.cells[0] = 77;
    big
}

fn move_spot(spot: Spot, by: u32) -> Spot {
    match spot {
        Spot::Nowhere => Spot::At(by as u64, 1),
        Spot::At(place, times) => {
            if times > 2 {
                Spot::Nowhere
            } else {
                Spot::At(place * 3 + by as u64, times + 1)
            }
        }
    }
}

fn pick(which: bool, a: V3, b: V3) -> V3 {
    if which { a } else { b }
}

fn apply(with: fn(V3, f32) -> V3, value: V3, times: u32) -> V3 {
    let mut value = value;
    for step in 0..times {
        value = with(value, 1.0 + step as f32 * 0.25);
    }
    value
}

fn halves(values: &[u32]) -> (&[u32], &[u32]) {
    values.split_at(values.len() / 2)
}

fn checked(a: i32, b: i32) -> (Option<i32>, Option<i32>, (i32, bool), (u8, bool)) {
    (a.checked_add(b), a.checked_mul(b), a.overflowing_sub(b), (a as u8).overflowing_add(b as u8))
}

fn main() {
    let ray = Ray { from: v3(1.0, 2.0, 3.0), along: v3(0.5, -0.25, 2.0) };
    println!("{:?}", at(ray, 4.0));
    println!("{:?}", turned(turned(ray)));
    println!("{:?} {:?}", ray, pick(ray.from.x > 0.5, ray.from, ray.along));
    println!("{:?}", apply(scale, ray.along, 5));
    let boxed: Box<dyn Fn(V3) -> V3> = Box::new(move |value| add(value, ray.from));
    println!("{:?}", boxed(boxed(ray.along)));

    let mut padded = Padded { small: 9, wide: 0x0123_4567_89ab_cdef, half: 513 };
    for _ in 0..5 {
        padded = bump(padded);
    }
    println!("{:?}", padded);
    let kept = [padded, bump(padded), Padded { small: 1, wide: 2, half: 3 }];
    println!("{:?} {}", kept[1], kept.iter().map(|one| one.small as u32).sum::<u32>());

    let mut big = Big { cells: [0; 12], count: 2, scale: 8.0 };
    for index in 0..12 {
        big.cells[index] = (index as u32 + 1) * 1000;
    }
    println!("{}", total(big));
    big = grown(big);
    big = grown(big);
    println!("{:?} {}", big, total(big));
    let other = changed(big);
    println!("{} {} {}", big.cells[0], other.cells[0], total(big) - total(other));

    let mut spot = Spot::Nowhere;
    for step in 0..7 {
        spot = move_spot(spot, step);
        print!("{:?} ", spot);
    }
    println!();

    let numbers: Vec<u32> = (1..=9).collect();
    let (left, right) = halves(&numbers);
    println!("{:?} {:?} {}", left, right, left.len() + right.len());
    println!("{:?}", checked(2_000_000_000, 2));
    println!("{:?}", checked(-7, 300));
    println!("{:?}", checked(i32::MIN, 1));
}
