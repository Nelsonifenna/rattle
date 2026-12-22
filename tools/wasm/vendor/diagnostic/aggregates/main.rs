#[derive(Clone, Copy, Debug, PartialEq)]
struct Point {
    x: i32,
    y: i32,
}

#[derive(Clone, Debug, PartialEq)]
enum Shape {
    Dot,
    Circle { centre: Point, radius: u16 },
    Line(Point, Point),
    Label(String),
    Group(Vec<Shape>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Level {
    Low = 1,
    Mid = 5,
    High = 200,
}

struct Wide {
    tag: u8,
    big: u64,
    small: u16,
    flag: bool,
    pair: (u8, u32),
    grid: [[u8; 3]; 2],
}

fn weight(shape: &Shape) -> i64 {
    match shape {
        Shape::Dot => 1,
        Shape::Circle { centre, radius } => (centre.x + centre.y) as i64 * *radius as i64,
        Shape::Line(from, to) => ((to.x - from.x).abs() + (to.y - from.y).abs()) as i64,
        Shape::Label(text) => text.len() as i64,
        Shape::Group(inner) => inner.iter().map(weight).sum::<i64>() * 2,
    }
}

fn first_even(values: &[u32]) -> Option<&u32> {
    values.iter().find(|value| **value % 2 == 0)
}

fn split(values: &mut [i32]) -> (i32, i32) {
    let (left, right) = values.split_at_mut(values.len() / 2);
    left[0] += right[0];
    right[right.len() - 1] -= 1;
    (left.iter().sum(), right.iter().sum())
}

fn main() {
    let origin = Point { x: 0, y: 0 };
    let mut corner = Point { x: 3, y: -4 };
    corner.y *= 2;
    let moved = Point { x: 9, ..corner };
    println!("{:?} {:?} {}", corner, moved, origin == Point { x: 0, y: 0 });

    let shapes = vec![
        Shape::Dot,
        Shape::Circle { centre: moved, radius: 7 },
        Shape::Line(origin, corner),
        Shape::Label(String::from("a label")),
        Shape::Group(vec![Shape::Dot, Shape::Line(corner, moved), Shape::Group(Vec::new())]),
    ];
    for shape in &shapes {
        println!("{:?} weighs {}", shape, weight(shape));
    }
    let copy = shapes.clone();
    println!("{} {}", copy == shapes, copy[1] == copy[2]);

    let levels = [Level::High, Level::Low, Level::Mid];
    let mut sorted = levels;
    sorted.sort();
    println!("{:?} {:?} {}", sorted, levels.iter().max(), Level::High as u8 as u32 + Level::Mid as u32);

    let wide = Wide { tag: 7, big: u64::MAX - 1, small: 513, flag: true, pair: (9, 70000), grid: [[1, 2, 3], [4, 5, 6]] };
    let total: u32 = wide.grid.iter().flatten().map(|cell| *cell as u32).sum();
    println!("{} {} {} {} {} {} {}", wide.tag, wide.big, wide.small, wide.flag, wide.pair.0, wide.pair.1, total);
    println!(
        "{} {} {} {}",
        std::mem::size_of::<Wide>(),
        std::mem::size_of::<Option<&u32>>(),
        std::mem::size_of::<Option<u32>>(),
        std::mem::size_of::<Shape>() >= std::mem::size_of::<String>()
    );

    let numbers = [7u32, 9, 12, 5];
    println!("{:?} {:?}", first_even(&numbers), first_even(&numbers[..2]));
    let boxed: Option<Box<Point>> = Some(Box::new(corner));
    let none: Option<Box<Point>> = None;
    println!("{:?} {}", boxed.as_ref().map(|point| point.x), none.is_none());

    let mut values = [5, -2, 8, 1, 0, 3];
    let sums = split(&mut values);
    println!("{:?} {:?}", values, sums);
    values.sort_by(|a, b| b.cmp(a));
    values.swap(0, 5);
    values[1..5].reverse();
    println!("{:?} {:?}", values, values.binary_search(&100).is_err());

    let mut a = String::from("left");
    let mut b = String::from("right");
    std::mem::swap(&mut a, &mut b);
    let old = std::mem::replace(&mut a, String::from("new"));
    println!("{a} {b} {old}");

    let nested: Result<Option<(u8, &str)>, String> = Ok(Some((3, "three")));
    match nested {
        Ok(Some((count, name))) if count > 2 => println!("{name} {count}"),
        Ok(_) => println!("other"),
        Err(why) => println!("{why}"),
    }
    let text: Result<u8, String> = Err(String::from("no number"));
    println!("{:?} {:?}", text, text.clone().unwrap_or(0));

    let mut table = [[0u16; 4]; 4];
    for row in 0..4 {
        for column in 0..4 {
            table[row][column] = (row * 4 + column) as u16 * 3;
        }
    }
    let diagonal: Vec<u16> = (0..4).map(|at| table[at][3 - at]).collect();
    println!("{:?} {:?}", diagonal, table[2]);
    let chars: Vec<char> = "héllo wörld".chars().rev().collect();
    println!("{:?} {}", &chars[..4], chars.len());
}
