mod support;

use mir::{
    BinaryOp, Intrinsic, List, Mode, Operand, Place, Rvalue, Statement, Term, Ty, UnaryOp, WideOp,
};
use support::*;

fn wide(bits: u128) -> Operand {
    Operand::constant(U128, bits)
}

fn overflowing(name: &str, ty: Ty, operation: WideOp, a: u64, b: u64) -> (i32, i32) {
    let mut results = Vec::new();
    for field in 0..2u32 {
        let mut case = Case::new(&format!("{}_{}", name, field));
        let pair = case.structure("Pair", &[ty, Ty::Bool]);
        let mut main = Fun::new(&[], U8, &[]);
        let pair_ty = Ty::Term(main.terms.push(&Term::Named(pair, List::empty())));
        main.vars = vec![pair_ty, ty, Ty::Bool, U8];
        main.body.push(&Statement::Assign(
            0,
            Rvalue::Intrinsic(Intrinsic::Wide(operation, pair_ty), List::new(&[c(ty, a), c(ty, b)])),
        ));
        main.body.push(&Statement::Assign(1, Rvalue::Extract(l(0), 0, 0)));
        main.body.push(&Statement::Assign(2, Rvalue::Extract(l(0), 0, 1)));
        if field == 0 {
            main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(ty, U8, l(1))));
        } else {
            main.body.push(&Statement::Assign(3, Rvalue::Cast(Ty::Bool, U8, l(2))));
        }
        main.body.push(&Statement::Return(l(3)));
        case.add("main", main);
        results.push(case.status());
    }
    (results[0], results[1])
}

#[test]
fn reports_overflow() {
    assert_eq!(overflowing("add_u8_fits", U8, WideOp::OverflowingAdd, 100, 100), (200, 0));
    assert_eq!(overflowing("add_u8_wraps", U8, WideOp::OverflowingAdd, 200, 100), (44, 1));
    assert_eq!(overflowing("add_i8_wraps", I8, WideOp::OverflowingAdd, 100, 100), (200, 1));
    assert_eq!(overflowing("sub_u32_wraps", U32, WideOp::OverflowingSub, 3, 5), (254, 1));
    assert_eq!(overflowing("sub_i32_fits", I32, WideOp::OverflowingSub, 3, 5), (254, 0));
    assert_eq!(overflowing("mul_u32_wraps", U32, WideOp::OverflowingMul, 1 << 20, 1 << 12), (0, 1));
    assert_eq!(overflowing("mul_u32_fits", U32, WideOp::OverflowingMul, 1 << 20, 1 << 11), (0, 0));
    assert_eq!(overflowing("add_u64_wraps", U64, WideOp::OverflowingAdd, u64::MAX, 2), (1, 1));
    assert_eq!(overflowing("add_u64_fits", U64, WideOp::OverflowingAdd, u64::MAX - 2, 2), (255, 0));
    assert_eq!(
        overflowing("add_i64_wraps", I64, WideOp::OverflowingAdd, i64::MAX as u64, 1),
        (0, 1)
    );
    assert_eq!(
        overflowing("sub_i64_wraps", I64, WideOp::OverflowingSub, i64::MIN as u64, 1),
        (255, 1)
    );
    assert_eq!(overflowing("sub_u64_wraps", U64, WideOp::OverflowingSub, 0, 1), (255, 1));
    assert_eq!(overflowing("mul_u64_wraps", U64, WideOp::OverflowingMul, 1 << 40, 1 << 24), (0, 1));
    assert_eq!(overflowing("mul_u64_fits", U64, WideOp::OverflowingMul, 1 << 40, 1 << 23), (0, 0));
    assert_eq!(
        overflowing("mul_i64_fits", I64, WideOp::OverflowingMul, (-3i64) as u64, 5),
        (241, 0)
    );
    assert_eq!(
        overflowing("mul_i64_wraps", I64, WideOp::OverflowingMul, i64::MIN as u64, (-1i64) as u64),
        (0, 1)
    );
}

#[test]
fn widens_a_product() {
    let mut case = Case::new("widens_a_product");
    let pair = case.structure("Halves", &[U64, U64]);
    let mut main = Fun::new(&[], U8, &[]);
    let pair_ty = Ty::Term(main.terms.push(&Term::Named(pair, List::empty())));
    main.vars = vec![pair_ty, U64, U64, U8];
    let a = 0xdead_beef_1234_5678u64;
    let b = 0xfeed_face_8765_4321u64;
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Intrinsic(
            Intrinsic::Wide(WideOp::WideningMul, pair_ty),
            List::new(&[c(U64, a), c(U64, b)]),
        ),
    ));
    main.body.push(&Statement::Assign(1, Rvalue::Extract(l(0), 0, 0)));
    main.body.push(&Statement::Assign(2, Rvalue::Extract(l(0), 0, 1)));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::BitXor, U64, l(1), l(2)),
    ));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Shr(Mode::Strict), U64, l(1), c(U32, 29)),
    ));
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U64, U8, l(1))));
    main.body.push(&Statement::Return(l(3)));
    case.add("main", main);
    let product = (a as u128) * (b as u128);
    let expected = (((product as u64) ^ ((product >> 64) as u64)) >> 29) as u8;
    assert_eq!(case.status(), expected as i32);
}

fn long(name: &str, steps: &[Statement<'_>], shift: u32, expected: u128) {
    let mut case = Case::new(name);
    let mut main = Fun::new(&[], U8, &[U128, U128, U128, U8, Ty::Bool, I128]);
    for step in steps {
        main.body.push(step);
    }
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Shr(Mode::Strict), U128, l(0), c(U32, shift as u64)),
    ));
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U128, U8, l(1))));
    main.body.push(&Statement::Return(l(3)));
    case.add("main", main);
    assert_eq!(case.status(), ((expected >> shift) as u8) as i32, "{}", name);
}

#[test]
fn computes_with_128_bits() {
    let a: u128 = 0x0123_4567_89ab_cdef_fedc_ba98_7654_3210;
    let b: u128 = 0x0000_0000_ffff_ffff_ffff_ffff_0000_0001;
    for shift in [0u32, 60, 64, 100, 120] {
        long(
            &format!("long_add_{}", shift),
            &[Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U128, wide(a), wide(b)),
            )],
            shift,
            a.wrapping_add(b),
        );
        long(
            &format!("long_sub_{}", shift),
            &[Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), U128, wide(b), wide(a)),
            )],
            shift,
            b.wrapping_sub(a),
        );
        long(
            &format!("long_mul_{}", shift),
            &[Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), U128, wide(a), wide(b)),
            )],
            shift,
            a.wrapping_mul(b),
        );
        long(
            &format!("long_div_{}", shift),
            &[Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Div(Mode::Strict), U128, wide(a), wide(0x1_0000_0000_0000_0007)),
            )],
            shift,
            a / 0x1_0000_0000_0000_0007,
        );
        long(
            &format!("long_rem_{}", shift),
            &[Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Rem(Mode::Strict), U128, wide(a), wide(0x1_0000_0000_0000_0007)),
            )],
            shift,
            a % 0x1_0000_0000_0000_0007,
        );
        long(
            &format!("long_shl_{}", shift),
            &[Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Shl(Mode::Strict), U128, wide(a), c(U32, 70)),
            )],
            shift,
            a << 70,
        );
        long(
            &format!("long_not_{}", shift),
            &[Statement::Assign(0, Rvalue::Unary(UnaryOp::Not, U128, wide(a)))],
            shift,
            !a,
        );
        long(
            &format!("long_from_u64_{}", shift),
            &[Statement::Assign(0, Rvalue::Cast(U64, U128, c(U64, u64::MAX)))],
            shift,
            u64::MAX as u128,
        );
        long(
            &format!("long_from_i32_{}", shift),
            &[
                Statement::Assign(5, Rvalue::Cast(I32, I128, c(I32, (-2i32) as u32 as u64))),
                Statement::Assign(0, Rvalue::TruncatingCast(I128, U128, l(5))),
            ],
            shift,
            (-2i128) as u128,
        );
    }
}

fn signed(bits: i128) -> Operand {
    Operand::constant(I128, bits as u128)
}

#[test]
fn divides_signed_128_bits() {
    let large: i128 = 0x0123_4567_89ab_cdef_fedc_ba98_7654_3210;
    let pairs: [(i128, i128); 8] = [
        (-large, 0x1_0000_0000_0000_0007),
        (large, -0x1_0000_0000_0000_0007),
        (-large, -3),
        (large, 3),
        (i128::MIN, 1),
        (i128::MIN, -1),
        (i128::MAX, -1),
        (-7, i128::MAX),
    ];
    for (index, (a, b)) in pairs.iter().enumerate() {
        let (a, b) = (*a, *b);
        for shift in [0u32, 64, 120] {
            let run = |name: &str, operator: BinaryOp, expected: i128| {
                long(
                    &format!("signed_{}_{}_{}", name, index, shift),
                    &[
                        Statement::Assign(5, Rvalue::Binary(operator, I128, signed(a), signed(b))),
                        Statement::Assign(0, Rvalue::TruncatingCast(I128, U128, l(5))),
                    ],
                    shift,
                    expected as u128,
                );
            };
            run("div", BinaryOp::Div(Mode::Wrapping), a.wrapping_div(b));
            run("rem", BinaryOp::Rem(Mode::Wrapping), a.wrapping_rem(b));
            run("div_saturating", BinaryOp::Div(Mode::Saturating), a.saturating_div(b));
        }
    }
}

#[test]
fn reverses_128_bits() {
    let a: u128 = 0x0123_4567_89ab_cdef_fedc_ba98_7654_3211;
    for shift in [0u32, 60, 64, 100, 120] {
        long(
            &format!("long_swap_{}", shift),
            &[Statement::Assign(0, Rvalue::Unary(UnaryOp::SwapBytes, U128, wide(a)))],
            shift,
            a.swap_bytes(),
        );
        long(
            &format!("long_reverse_{}", shift),
            &[Statement::Assign(0, Rvalue::Unary(UnaryOp::ReverseBits, U128, wide(a)))],
            shift,
            a.reverse_bits(),
        );
    }
}

#[test]
fn compares_128_bits() {
    let low: u128 = 5;
    let high: u128 = 1 << 100;
    let negative: u128 = (-1i128) as u128;
    let cases: &[(&str, BinaryOp, Ty, u128, u128, i32)] = &[
        ("lt_unsigned", BinaryOp::Lt, U128, low, high, 1),
        ("gt_unsigned", BinaryOp::Gt, U128, low, high, 0),
        ("lt_unsigned_big", BinaryOp::Lt, U128, high, negative, 1),
        ("lt_signed", BinaryOp::Lt, I128, high, negative, 0),
        ("le_same", BinaryOp::Le, U128, high, high, 1),
        ("ge_signed", BinaryOp::Ge, I128, negative, low, 0),
        ("eq_same", BinaryOp::Eq, U128, high, high, 1),
        ("ne_same", BinaryOp::Ne, U128, high, high, 0),
        ("eq_low_differs", BinaryOp::Eq, U128, high, high + 1, 0),
    ];
    for (name, operator, ty, a, b, expected) in cases {
        let mut case = Case::new(&format!("long_{}", name));
        let mut main = Fun::new(&[], U8, &[Ty::Bool, U8]);
        main.body.push(&Statement::Assign(
            0,
            Rvalue::Binary(*operator, *ty, Operand::constant(*ty, *a), Operand::constant(*ty, *b)),
        ));
        main.body.push(&Statement::Assign(1, Rvalue::Cast(Ty::Bool, U8, l(0))));
        main.body.push(&Statement::Return(l(1)));
        case.add("main", main);
        assert_eq!(case.status(), *expected, "{}", name);
    }
}

#[test]
fn treats_atomics_as_plain_memory() {
    use mir::Ordering;
    let mut case = Case::new("atomics");
    let mut main = Fun::new(&[], U8, &[Ty::RawPointer, U32, U32, U32, U8, Ty::Unit]);
    let mut inner = mir::BodyBuf::new();
    inner.push(&Statement::Store(
        Place {
            pointer: l(0),
            ty: U32,
            projections: List::empty(),
        },
        c(U32, 5),
    ));
    inner.push(&Statement::Assign(
        1,
        Rvalue::Intrinsic(
            Intrinsic::Fetch(BinaryOp::Add(Mode::Wrapping), Ordering::SeqCst, U32),
            List::new(&[l(0), c(U32, 10)]),
        ),
    ));
    inner.push(&Statement::Assign(
        2,
        Rvalue::Intrinsic(
            Intrinsic::CompareExchange(Ordering::SeqCst, U32),
            List::new(&[l(0), c(U32, 15), c(U32, 40)]),
        ),
    ));
    inner.push(&Statement::Assign(
        3,
        Rvalue::Intrinsic(
            Intrinsic::CompareExchange(Ordering::SeqCst, U32),
            List::new(&[l(0), c(U32, 15), c(U32, 99)]),
        ),
    ));
    inner.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(1), l(2)),
    ));
    inner.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(1), l(3)),
    ));
    inner.push(&Statement::Assign(
        2,
        Rvalue::Intrinsic(Intrinsic::Swap(Ordering::SeqCst, U32), List::new(&[l(0), c(U32, 1)])),
    ));
    inner.push(&Statement::Assign(
        3,
        Rvalue::Intrinsic(Intrinsic::AtomicLoad(Ordering::SeqCst, U32), List::new(&[l(0)])),
    ));
    inner.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(1), l(2)),
    ));
    inner.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(1), l(3)),
    ));
    main.body.push_storage(0, U32, &mut inner);
    main.body.push(&Statement::Assign(4, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&Statement::Return(l(4)));
    case.add("main", main);
    assert_eq!(case.status(), 5 + 15 + 40 + 40 + 1);
}
