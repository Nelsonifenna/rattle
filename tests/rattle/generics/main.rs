use core::mem::size_of;

struct Left<T>(u8, T);

trait Named {
    fn name(&self) -> String;
}

impl Named for u8 {
    fn name(&self) -> String {
        format!("u8 {}", self)
    }
}

impl<T: Named> Named for Left<T> {
    fn name(&self) -> String {
        format!("left {} ({})", self.0, self.1.name())
    }
}

fn wrap<T: Named>(value: T, levels: u8) -> String {
    if levels == 0 {
        return format!("{} bytes: {}", size_of::<T>(), value.name());
    }
    wrap(Left(levels, value), levels - 1)
}

fn sizes<T>(levels: u8) -> usize {
    if levels == 0 {
        return size_of::<T>();
    }
    size_of::<T>() + sizes::<Left<(T, u32)>>(levels - 1)
}

struct Right<T>(u16, T);

fn build<T>(levels: u8) -> usize {
    if levels == 0 {
        return size_of::<T>();
    }
    build::<Left<T>>(levels - 1) + build::<Right<T>>(levels - 1)
}

fn main() -> u8 {
    println!("{}", build::<u8>(6));
    println!("{}", wrap(7u8, 5));
    println!("{}", wrap(9u8, 40).len());
    println!("{} {}", sizes::<u8>(9), sizes::<u64>(30));
    0
}
