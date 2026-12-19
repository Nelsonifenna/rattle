mod support;

use mir::{BinaryOp, Mode, Rvalue, Statement, Ty, UnaryOp};
use support::*;

fn check(name: &str, vars: &[Ty], steps: &[Statement<'_>], result: u32, expected: i32) {
    let mut case = Case::new(name);
    let mut main = Fun::new(&[], U8, vars);
    for step in steps {
        main.body.push(step);
    }
    main.body.push(&Statement::Return(l(result)));
    case.add("main", main);
    assert_eq!(case.status(), expected, "{}", name);
}

#[test]
fn returns_a_constant() {
    let mut case = Case::new("returns_a_constant");
    let mut main = Fun::new(&[], U8, &[]);
    main.body.push(&Statement::Return(c(U8, 42)));
    case.add("main", main);
    assert_eq!(case.status(), 42);
}

#[test]
fn wraps_small_integers() {
    check(
        "wraps_u8",
        &[U8],
        &[Statement::Assign(
            0,
            Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U8, c(U8, 250), c(U8, 10)),
        )],
        0,
        4,
    );
    check(
        "wraps_i8",
        &[I8, Ty::Bool, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), I8, c(I8, 127), c(I8, 1)),
            ),
            Statement::Assign(1, Rvalue::Binary(BinaryOp::Lt, I8, l(0), c(I8, 0))),
            Statement::Assign(2, Rvalue::Cast(Ty::Bool, U8, l(1))),
        ],
        2,
        1,
    );
    check(
        "wraps_u16",
        &[U16, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), U16, c(U16, 300), c(U16, 300)),
            ),
            Statement::Assign(1, Rvalue::TruncatingCast(U16, U8, l(0))),
        ],
        1,
        ((300u32 * 300) & 0xff) as i32,
    );
}

#[test]
fn divides_and_shifts() {
    check(
        "divides_signed",
        &[I32, I32, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Div(Mode::Strict), I32, c(I32, (-7i32) as u32 as u64), c(I32, 2)),
            ),
            Statement::Assign(
                1,
                Rvalue::Binary(BinaryOp::Rem(Mode::Strict), I32, c(I32, (-7i32) as u32 as u64), c(I32, 2)),
            ),
            Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), I32, l(1), l(0)),
            ),
            Statement::Assign(2, Rvalue::TruncatingCast(I32, U8, l(0))),
        ],
        2,
        2,
    );
    check(
        "shifts_arithmetic",
        &[I16, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(
                    BinaryOp::Shr(Mode::Strict),
                    I16,
                    c(I16, (-256i16) as u16 as u64),
                    c(U32, 4),
                ),
            ),
            Statement::Assign(1, Rvalue::TruncatingCast(I16, U8, l(0))),
        ],
        1,
        0xf0,
    );
    check(
        "rotates_u8",
        &[U8],
        &[Statement::Assign(
            0,
            Rvalue::Binary(BinaryOp::RotateLeft, U8, c(U8, 0b1000_0001), c(U32, 1)),
        )],
        0,
        0b0000_0011,
    );
}

#[test]
fn counts_bits() {
    check(
        "leading_zeros_u64",
        &[U32, U8],
        &[
            Statement::Assign(0, Rvalue::Unary(UnaryOp::LeadingZeros, U64, c(U64, 1 << 40))),
            Statement::Assign(1, Rvalue::TruncatingCast(U32, U8, l(0))),
        ],
        1,
        23,
    );
    check(
        "leading_zeros_u8",
        &[U32, U8],
        &[
            Statement::Assign(0, Rvalue::Unary(UnaryOp::LeadingZeros, U8, c(U8, 1))),
            Statement::Assign(1, Rvalue::TruncatingCast(U32, U8, l(0))),
        ],
        1,
        7,
    );
    check(
        "trailing_zeros_i16_zero",
        &[U32, U8],
        &[
            Statement::Assign(0, Rvalue::Unary(UnaryOp::TrailingZeros, I16, c(I16, 0))),
            Statement::Assign(1, Rvalue::TruncatingCast(U32, U8, l(0))),
        ],
        1,
        16,
    );
    check(
        "count_ones_i8",
        &[U32, U8],
        &[
            Statement::Assign(0, Rvalue::Unary(UnaryOp::CountOnes, I8, c(I8, 0xff))),
            Statement::Assign(1, Rvalue::TruncatingCast(U32, U8, l(0))),
        ],
        1,
        8,
    );
}

fn reverses(name: &str, ty: Ty, value: u64, shift: u64, expected: u64) {
    check(
        name,
        &[ty, U64, U8],
        &[
            Statement::Assign(0, Rvalue::Unary(UnaryOp::ReverseBits, ty, c(ty, value))),
            Statement::Assign(1, Rvalue::Cast(ty, U64, l(0))),
            Statement::Assign(1, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U64, l(1), c(U64, shift))),
            Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(1))),
        ],
        2,
        ((expected >> shift) as u8) as i32,
    );
}

#[test]
fn reverses_bits() {
    reverses("reverse_u8", U8, 0x1d, 0, 0x1du8.reverse_bits() as u64);
    reverses("reverse_i8", I8, 0x1d, 0, 0x1di8.reverse_bits() as u64);
    reverses("reverse_i8_extended", I8, 0x1d, 40, 0x1di8.reverse_bits() as u64);
    reverses("reverse_u16", U16, 0x1234, 0, 0x1234u16.reverse_bits() as u64);
    reverses("reverse_u16_high", U16, 0x1234, 8, 0x1234u16.reverse_bits() as u64);
    reverses("reverse_i16_extended", I16, 0x1235, 50, 0x1235i16.reverse_bits() as u64);
    reverses("reverse_u32", U32, 0x1234_5678, 0, 0x1234_5678u32.reverse_bits() as u64);
    reverses("reverse_u32_high", U32, 0x1234_5678, 22, 0x1234_5678u32.reverse_bits() as u64);
    reverses("reverse_i32_extended", I32, 0x1234_5679, 40, 0x1234_5679i32.reverse_bits() as u64);
    let long = 0x0123_4567_89ab_cdefu64;
    reverses("reverse_u64", U64, long, 0, long.reverse_bits());
    reverses("reverse_u64_middle", U64, long, 27, long.reverse_bits());
    reverses("reverse_u64_high", U64, long, 56, long.reverse_bits());
}

#[test]
fn saturates() {
    check(
        "saturates_u8",
        &[U8],
        &[Statement::Assign(
            0,
            Rvalue::Binary(BinaryOp::Add(Mode::Saturating), U8, c(U8, 250), c(U8, 10)),
        )],
        0,
        255,
    );
    check(
        "saturates_i64",
        &[I64, Ty::Bool, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(
                    BinaryOp::Add(Mode::Saturating),
                    I64,
                    c(I64, i64::MAX as u64),
                    c(I64, 5),
                ),
            ),
            Statement::Assign(1, Rvalue::Binary(BinaryOp::Eq, I64, l(0), c(I64, i64::MAX as u64))),
            Statement::Assign(2, Rvalue::Cast(Ty::Bool, U8, l(1))),
        ],
        2,
        1,
    );
    check(
        "saturating_cast",
        &[U8],
        &[Statement::Assign(
            0,
            Rvalue::SaturatingCast(I32, U8, c(I32, (-5i32) as u32 as u64)),
        )],
        0,
        0,
    );
}

#[test]
fn compares_three_ways() {
    check(
        "three_way",
        &[I8, I8, U8],
        &[
            Statement::Assign(0, Rvalue::Binary(BinaryOp::ThreeWay, U64, c(U64, 3), c(U64, 9))),
            Statement::Assign(
                1,
                Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), I8, l(0), c(I8, 10)),
            ),
            Statement::Assign(2, Rvalue::TruncatingCast(I8, U8, l(1))),
        ],
        2,
        9,
    );
}

#[test]
fn floats() {
    use mir::Format;
    let f64_ty = Ty::Float(Format::Binary64);
    let f32_ty = Ty::Float(Format::Binary32);
    check(
        "float_sum",
        &[f64_ty, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(
                    BinaryOp::Mul(Mode::Strict),
                    f64_ty,
                    c(f64_ty, 2.5f64.to_bits()),
                    c(f64_ty, 4.0f64.to_bits()),
                ),
            ),
            Statement::Assign(1, Rvalue::TruncatingCast(f64_ty, U8, l(0))),
        ],
        1,
        10,
    );
    check(
        "float_remainder",
        &[f32_ty, U8],
        &[
            Statement::Assign(
                0,
                Rvalue::Binary(
                    BinaryOp::Rem(Mode::Strict),
                    f32_ty,
                    c(f32_ty, 7.5f32.to_bits() as u64),
                    c(f32_ty, 2.0f32.to_bits() as u64),
                ),
            ),
            Statement::Assign(
                0,
                Rvalue::Binary(
                    BinaryOp::Mul(Mode::Strict),
                    f32_ty,
                    l(0),
                    c(f32_ty, 10.0f32.to_bits() as u64),
                ),
            ),
            Statement::Assign(1, Rvalue::TruncatingCast(f32_ty, U8, l(0))),
        ],
        1,
        15,
    );
    check(
        "float_from_int",
        &[f64_ty, Ty::Bool, U8],
        &[
            Statement::Assign(0, Rvalue::Cast(I32, f64_ty, c(I32, (-3i32) as u32 as u64))),
            Statement::Assign(
                1,
                Rvalue::Binary(BinaryOp::Lt, f64_ty, l(0), c(f64_ty, (-2.5f64).to_bits())),
            ),
            Statement::Assign(2, Rvalue::Cast(Ty::Bool, U8, l(1))),
        ],
        2,
        1,
    );
}
