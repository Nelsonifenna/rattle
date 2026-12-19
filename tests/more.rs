mod support;

use mir::{
    BinaryOp, BodyBuf, Declaration, Format, GenericArg, Generics, Impl, ImplConstant, Intrinsic, List, Mode,
    Operand, Place, Rounding, Rvalue, Statement, Static, Constant, Term, TermBuf, ThreadLocal, Ty,
    UnaryOp,
};
use support::*;

const F64: Ty = Ty::Float(Format::Binary64);
const F32: Ty = Ty::Float(Format::Binary32);

fn add(target: u32, ty: Ty, a: Operand, b: Operand) -> Statement<'static> {
    Statement::Assign(target, Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), ty, a, b))
}

fn f(value: f64) -> Operand {
    c(F64, value.to_bits())
}

fn load(target: u32, pointer: Operand, ty: Ty) -> Statement<'static> {
    Statement::Assign(
        target,
        Rvalue::Load(Place {
            pointer,
            ty,
            projections: List::empty(),
        }),
    )
}

fn store(pointer: Operand, ty: Ty, value: Operand) -> Statement<'static> {
    Statement::Store(
        Place {
            pointer,
            ty,
            projections: List::empty(),
        },
        value,
    )
}

fn system(body: &mut BodyBuf, target: u32, name: &'static [u8], operands: &[Operand]) {
    body.push(&Statement::Assign(
        target,
        Rvalue::Intrinsic(Intrinsic::SystemCall(mir::SystemCall::new(name)), List::new(operands)),
    ));
}

macro_rules! push {
    ($body:expr; $($statement:expr),* $(,)?) => {
        { $( $body.push(&$statement); )* }
    };
}

fn check(name: &str, vars: &[Ty], build: impl FnOnce(&mut BodyBuf), wanted: i32) {
    let mut case = Case::new(name);
    let mut main = Fun::new(&[], U8, vars);
    build(&mut main.body);
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, wanted, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn shifts_through_a_funnel() {
    let funnel = |left: bool, ty: Ty, high: u64, low: u64, amount: u64, shift: u64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(
                0,
                Rvalue::Intrinsic(
                    if left { Intrinsic::FunnelShl } else { Intrinsic::FunnelShr },
                    List::new(&[c(ty, high), c(ty, low), c(ty, amount)]),
                ),
            ),
            Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), ty, l(0), c(ty, shift))),
            Statement::Assign(1, Rvalue::TruncatingCast(ty, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    let high = 0x0123_4567_89ab_cdefu64;
    let low = 0xfedc_ba98_7654_3210u64;
    let left = (high << 12) | (low >> 52);
    let right = (low >> 12) | (high << 52);
    check("funnel_left_low", &[U64, U8], funnel(true, U64, high, low, 12, 0), (left & 255) as i32);
    check("funnel_left_high", &[U64, U8], funnel(true, U64, high, low, 12, 56), (left >> 56) as i32);
    check("funnel_right_low", &[U64, U8], funnel(false, U64, high, low, 12, 0), (right & 255) as i32);
    check("funnel_right_high", &[U64, U8], funnel(false, U64, high, low, 12, 56), (right >> 56) as i32);
    check("funnel_zero", &[U64, U8], funnel(true, U64, high, low, 0, 0), (high & 255) as i32);
    let narrow = (0x1234_5678u32 << 8) | (0x9abc_def0u32 >> 24);
    check(
        "funnel_narrow",
        &[U32, U8],
        funnel(true, U32, 0x1234_5678, 0x9abc_def0, 8, 0),
        (narrow & 255) as i32,
    );
    check(
        "funnel_narrow_high",
        &[U32, U8],
        funnel(true, U32, 0x1234_5678, 0x9abc_def0, 8, 24),
        (narrow >> 24) as i32,
    );
}

#[test]
fn float_operators() {
    let unary = |operator: UnaryOp, value: f64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::Unary(operator, F64, f(value))),
            Statement::Assign(1, Rvalue::SaturatingCast(F64, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    let binary = |operator: BinaryOp, a: f64, b: f64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::Binary(operator, F64, f(a), f(b))),
            Statement::Assign(1, Rvalue::SaturatingCast(F64, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    let is_nan = |value: f64| {
        move |body: &mut BodyBuf| {
            body.push(&Statement::Assign(0, Rvalue::Unary(UnaryOp::IsNan, F64, f(value))));
            let mut yes = BodyBuf::new();
            let mut no = BodyBuf::new();
            yes.push(&Statement::Return(c(U8, 1)));
            no.push(&Statement::Return(c(U8, 2)));
            body.push_cond(l(0), &mut yes, &mut no);
            body.push(&Statement::Return(c(U8, 9)));
        }
    };
    let canonical = |bits: u64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::Unary(UnaryOp::Canonical, F64, c(F64, bits))),
            Statement::Assign(1, Rvalue::BitCast(F64, U64, l(0))),
            Statement::Assign(1, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U64, l(1), c(U64, 48))),
            Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(1))),
            Statement::Return(l(2)),
        ]
    };
    let vars = [F64, U8];
    check("float_sqrt", &vars, unary(UnaryOp::Sqrt(Mode::Wrapping), 49.0), 7);
    check("float_abs", &vars, unary(UnaryOp::Abs(Mode::Wrapping), -12.5), 12);
    check("float_min", &vars, binary(BinaryOp::Min(Mode::Wrapping), 3.0, 8.0), 3);
    check("float_min_nan", &vars, binary(BinaryOp::Min(Mode::Wrapping), f64::NAN, 5.0), 5);
    check("float_min_other_nan", &vars, binary(BinaryOp::Min(Mode::Wrapping), 5.0, f64::NAN), 5);
    check("float_max", &vars, binary(BinaryOp::Max(Mode::Wrapping), 3.0, 8.0), 8);
    check("float_max_nan", &vars, binary(BinaryOp::Max(Mode::Wrapping), 5.0, f64::NAN), 5);
    check("float_minimum", &vars, binary(BinaryOp::Minimum(Mode::Wrapping), 9.0, 2.0), 2);
    check("float_minimum_nan", &vars, binary(BinaryOp::Minimum(Mode::Wrapping), f64::NAN, 5.0), 0);
    check("float_maximum", &vars, binary(BinaryOp::Maximum(Mode::Wrapping), 2.0, 9.0), 9);
    check("float_maximum_nan", &vars, binary(BinaryOp::Maximum(Mode::Wrapping), 5.0, f64::NAN), 0);
    check("float_is_nan", &[Ty::Bool], is_nan(f64::NAN), 1);
    check("float_is_not_nan", &[Ty::Bool], is_nan(1.5), 2);
    check("float_canonical", &[F64, U64, U8], canonical(0xfff0_0000_0000_0123), 0xf8);
    check("float_canonical_number", &[F64, U64, U8], canonical(6.0f64.to_bits()), 0x18);
}

#[test]
fn rounds_floats() {
    let whole = |value: f64, rounding: Rounding| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(
                0,
                Rvalue::Unary(UnaryOp::ToWhole(Mode::Wrapping, rounding), F64, f(value)),
            ),
            Statement::Assign(1, Rvalue::SaturatingCast(F64, I8, l(0))),
            Statement::Assign(2, Rvalue::TruncatingCast(I8, U8, l(1))),
            Statement::Return(l(2)),
        ]
    };
    let vars = [F64, I8, U8];
    check("round_zero", &vars, whole(-2.5, Rounding::TowardZero), 254);
    check("round_down", &vars, whole(-2.5, Rounding::TowardNegative), 253);
    check("round_up", &vars, whole(2.5, Rounding::TowardPositive), 3);
    check("round_away", &vars, whole(2.5, Rounding::TiesAway), 3);
    check("round_away_negative", &vars, whole(-2.5, Rounding::TiesAway), 253);
    check("round_even", &vars, whole(2.5, Rounding::TiesEven), 2);
    check("round_even_odd", &vars, whole(3.5, Rounding::TiesEven), 4);
}

#[test]
fn casts_floats_to_integers() {
    let cast = |value: f64, to: Ty| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::SaturatingCast(F64, to, f(value))),
            Statement::Assign(1, Rvalue::TruncatingCast(to, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    check("cast_u8_large", &[U8, U8], cast(300.7, U8), 255);
    check("cast_u8_negative", &[U8, U8], cast(-3.0, U8), 0);
    check("cast_u8_nan", &[U8, U8], cast(f64::NAN, U8), 0);
    check("cast_i8_low", &[I8, U8], cast(-1000.0, I8), 128);
    check("cast_i16", &[I16, U8], cast(-2.9, I16), 254);
    check("cast_u32_large", &[U32, U8], cast(1e20, U32), 255);
    check("cast_i32_low", &[I32, U8], cast(-1e20, I32), 0);
    check("cast_i64_large", &[I64, U8], cast(1e30, I64), 255);
    check("cast_u64", &[U64, U8], cast(77.99, U64), 77);
    let back = |body: &mut BodyBuf| push![body;
        Statement::Assign(0, Rvalue::Cast(I32, F64, c(I32, (-7i32) as u32 as u64))),
        Statement::Assign(0, Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), F64, l(0), f(-3.0))),
        Statement::Assign(1, Rvalue::Cast(F64, F32, l(0))),
        Statement::Assign(2, Rvalue::SaturatingCast(F32, U8, l(1))),
        Statement::Return(l(2)),
    ];
    check("cast_back", &[F64, F32, U8], back, 21);
}

#[test]
fn multiplies_and_adds() {
    let statements = |body: &mut BodyBuf| push![body;
        Statement::Assign(0, Rvalue::MulAdd(Mode::Wrapping, F64, f(2.5), f(4.0), f(1.0))),
        Statement::Assign(1, Rvalue::SaturatingCast(F64, U8, l(0))),
        Statement::Return(l(1)),
    ];
    check("mul_add", &[F64, U8], statements, 11);

    let fused = |body: &mut BodyBuf| push![body;
        Statement::Assign(0, Rvalue::MulAdd(Mode::Wrapping, F64, f(0.1), f(10.0), f(-1.0))),
        Statement::Assign(0, Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), F64, l(0), f(18014398509481984.0 * 200.0))),
        Statement::Assign(1, Rvalue::SaturatingCast(F64, U8, l(0))),
        Statement::Return(l(1)),
    ];
    check("mul_add_fused", &[F64, U8], fused, 200);

    let single = |value: f32| c(F32, value.to_bits() as u64);
    let narrow = |body: &mut BodyBuf| push![body;
        Statement::Assign(0, Rvalue::MulAdd(Mode::Wrapping, F32, single(1.0 + 1.0 / 4096.0), single(1.0 + 1.0 / 4096.0), single(-1.0))),
        Statement::Assign(0, Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), F32, l(0), single(1.0 / 2048.0))),
        Statement::Assign(0, Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), F32, l(0), single(16777216.0 * 100.0))),
        Statement::Assign(1, Rvalue::SaturatingCast(F32, U8, l(0))),
        Statement::Return(l(1)),
    ];
    check("mul_add_fused_single", &[F32, U8], narrow, 100);
}

#[test]
fn selects_and_transmutes() {
    let select = |condition: u64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(
                0,
                Rvalue::Intrinsic(
                    Intrinsic::Select(U8),
                    List::new(&[c(Ty::Bool, condition), c(U8, 10), c(U8, 20)]),
                ),
            ),
            Statement::Return(l(0)),
        ]
    };
    check("select_first", &[U8], select(1), 10);
    check("select_second", &[U8], select(0), 20);
    let wide = |condition: u64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(
                0,
                Rvalue::Intrinsic(
                    Intrinsic::Select(U128),
                    List::new(&[
                        c(Ty::Bool, condition),
                        Operand::WideConstant(U128, 5u128 << 64 | 6),
                        Operand::WideConstant(U128, 7u128 << 64 | 8),
                    ]),
                ),
            ),
            Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U128, l(0), c(U128, 64))),
            Statement::Assign(1, Rvalue::TruncatingCast(U128, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    check("select_wide_first", &[U128, U8], wide(1), 5);
    check("select_wide_second", &[U128, U8], wide(0), 7);
    let bits = |body: &mut BodyBuf| push![body;
        Statement::Assign(
            0,
            Rvalue::Intrinsic(
                Intrinsic::Transmute(F32, U32),
                List::new(&[c(F32, 1.5f32.to_bits() as u64)]),
            ),
        ),
        Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U32, l(0), c(U32, 24))),
        Statement::Assign(1, Rvalue::TruncatingCast(U32, U8, l(0))),
        Statement::Return(l(1)),
    ];
    check("transmute_bits", &[U32, U8], bits, (1.5f32.to_bits() >> 24) as i32);
    let signed = |body: &mut BodyBuf| push![body;
        Statement::Assign(0, Rvalue::Intrinsic(Intrinsic::Transmute(U8, I8), List::new(&[c(U8, 0x90)]))),
        Statement::Assign(1, Rvalue::Cast(I8, U64, l(0))),
        Statement::Assign(1, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U64, l(1), c(U64, 57))),
        Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(1))),
        Statement::Return(l(2)),
    ];
    check("transmute_signed", &[I8, U64, U8], signed, 127);
    let unsigned = |body: &mut BodyBuf| push![body;
        Statement::Assign(0, Rvalue::Intrinsic(Intrinsic::Transmute(I16, U16), List::new(&[c(I16, 0xff07)]))),
        Statement::Assign(1, Rvalue::Cast(U16, U64, l(0))),
        Statement::Assign(1, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U64, l(1), c(U64, 9))),
        Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(1))),
        Statement::Return(l(2)),
    ];
    check("transmute_unsigned", &[U16, U64, U8], unsigned, 127);
}

#[test]
fn transmutes_a_struct_and_repeats_one() {
    let mut case = Case::new("transmutes_a_struct");
    let pair = case.structure("Pair", &[U32, U32]);
    let mut main = Fun::new(&[], U8, &[]);
    let pair_ty = Ty::Term(main.terms.push(&Term::Named(pair, List::empty())));
    let row = Ty::Term(main.terms.push(&Term::FixedArray(pair_ty, 3)));
    main.vars = vec![pair_ty, U64, U8, row, pair_ty, U32];
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Construct(pair_ty, 0, List::new(&[c(U32, 3), c(U32, 9)])),
    ));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Intrinsic(Intrinsic::Transmute(pair_ty, U64), List::new(&[l(0)])),
    ));
    main.body.push(&Statement::Assign(
        3,
        Rvalue::Intrinsic(Intrinsic::Repeat(row), List::new(&[l(0)])),
    ));
    main.body.push(&Statement::Assign(4, Rvalue::Extract(l(3), 0, 2)));
    main.body.push(&Statement::Assign(5, Rvalue::Extract(l(4), 0, 1)));
    main.body.push(&Statement::Assign(1, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U64, l(1), c(U64, 32))));
    main.body.push(&Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(1))));
    main.body.push(&Statement::Assign(5, Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), U32, l(5), c(U32, 10))));
    main.body.push(&Statement::Assign(1, Rvalue::Cast(U32, U64, l(5))));
    main.body.push(&Statement::Assign(5, Rvalue::TruncatingCast(U64, U32, l(1))));
    main.body.push(&Statement::Assign(1, Rvalue::Cast(U8, U64, l(2))));
    main.body.push(&add(1, U64, l(1), c(U64, 90)));
    main.body.push(&Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(1))));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 99, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn asks_the_host_for_time_and_random_bytes() {
    let mut case = Case::new("asks_the_host");
    let mut main = Fun::new(&[], U8, &[]);
    let buffer = Ty::Term(main.terms.push(&Term::FixedArray(U64, 4)));
    main.vars = vec![
        Ty::RawPointer, I64, U64, U64, Ty::Bool, U8, U64, Ty::RawPointer, U64, U64, Ty::RawPointer, U8, U8,
    ];
    let indices = [
        [mir::Projection::Element(c(U64, 0))],
        [mir::Projection::Element(c(U64, 1))],
        [mir::Projection::Element(c(U64, 2))],
        [mir::Projection::Element(c(U64, 3))],
    ];
    let element = |index: usize| Place {
        pointer: l(0),
        ty: buffer,
        projections: List::new(&indices[index]),
    };
    let wrapping = |target: u32, op: BinaryOp, b: Operand| {
        Statement::Assign(target, Rvalue::Binary(op, U64, l(target), b))
    };
    let mut inner = BodyBuf::new();
    inner.push(&Statement::Assign(10, Rvalue::AddressOf(element(1))));
    inner.push(&Statement::Assign(7, Rvalue::AddressOf(element(2))));
    system(&mut inner, 1, b"clock_gettime", &[c(U32, 1), l(0)]);
    inner.push(&load(8, l(0), U64));
    inner.push(&load(9, l(10), U64));
    inner.push(&Statement::Store(element(2), c(U64, 0)));
    inner.push(&Statement::Store(element(3), c(U64, 20_000_000)));
    system(&mut inner, 1, b"nanosleep", &[l(7), c(U64, 0)]);
    system(&mut inner, 1, b"clock_gettime", &[c(U32, 1), l(0)]);
    inner.push(&load(2, l(0), U64));
    inner.push(&load(3, l(10), U64));
    inner.push(&wrapping(2, BinaryOp::Sub(Mode::Wrapping), l(8)));
    inner.push(&wrapping(2, BinaryOp::Mul(Mode::Wrapping), c(U64, 1_000_000_000)));
    inner.push(&wrapping(2, BinaryOp::Add(Mode::Wrapping), l(3)));
    inner.push(&wrapping(2, BinaryOp::Sub(Mode::Wrapping), l(9)));
    inner.push(&Statement::Assign(4, Rvalue::Binary(BinaryOp::Ge, U64, l(2), c(U64, 15_000_000))));
    inner.push(&Statement::Assign(11, Rvalue::Cast(Ty::Bool, U8, l(4))));
    inner.push(&Statement::Assign(4, Rvalue::Binary(BinaryOp::Lt, U64, l(2), c(U64, 5_000_000_000))));
    inner.push(&Statement::Assign(5, Rvalue::Cast(Ty::Bool, U8, l(4))));
    inner.push(&add(11, U8, l(11), l(5)));
    inner.push(&Statement::Assign(11, Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), U8, l(11), c(U8, 16))));
    inner.push(&store(l(0), U64, c(U64, 0)));
    system(&mut inner, 1, b"getrandom", &[l(0), c(U64, 8), c(U32, 0)]);
    inner.push(&load(2, l(0), U64));
    inner.push(&Statement::Assign(4, Rvalue::Binary(BinaryOp::Ne, U64, l(2), c(U64, 0))));
    inner.push(&Statement::Assign(5, Rvalue::Cast(Ty::Bool, U8, l(4))));
    inner.push(&Statement::Assign(2, Rvalue::TruncatingCast(I64, U64, l(1))));
    inner.push(&Statement::Assign(12, Rvalue::TruncatingCast(U64, U8, l(2))));
    inner.push(&add(5, U8, l(5), l(12)));
    inner.push(&add(5, U8, l(5), l(11)));
    main.body.push_storage(0, buffer, &mut inner);
    main.body.push(&Statement::Return(l(5)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 32 + 8 + 1, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn reads_standard_input() {
    let mut case = Case::new("reads_standard_input");
    let mut main = Fun::new(&[], U8, &[]);
    let buffer = Ty::Term(main.terms.push(&Term::FixedArray(U8, 16)));
    main.vars = vec![Ty::RawPointer, I64, U8, U8, Ty::RawPointer, U64];
    let mut inner = BodyBuf::new();
    system(&mut inner, 1, b"read", &[c(U32, 0), l(0), c(U64, 16)]);
    inner.push(&load(2, l(0), U8));
    inner.push(&Statement::Assign(5, Rvalue::TruncatingCast(I64, U64, l(1))));
    inner.push(&Statement::Assign(3, Rvalue::TruncatingCast(U64, U8, l(5))));
    inner.push(&add(2, U8, l(2), l(3)));
    system(&mut inner, 1, b"write", &[c(U32, 1), l(0), l(5)]);
    system(&mut inner, 1, b"read", &[c(U32, 0), l(0), c(U64, 16)]);
    inner.push(&Statement::Assign(5, Rvalue::TruncatingCast(I64, U64, l(1))));
    inner.push(&Statement::Assign(3, Rvalue::TruncatingCast(U64, U8, l(5))));
    inner.push(&add(2, U8, l(2), l(3)));
    main.body.push_storage(0, buffer, &mut inner);
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    let outcome = case.run_with("Ab\n");
    assert_eq!(outcome.stdout, "Ab\n");
    assert_eq!(outcome.status, 65 + 3, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn keeps_a_thread_local_and_reads_the_inputs() {
    let mut case = Case::new("keeps_a_thread_local");
    let slot = case.declare(
        "SLOT",
        &Declaration::ThreadLocal(ThreadLocal {
            terms: List::empty(),
            ty: U32,
        }),
    );
    let bump = case.id("bump");
    let mut inner = Fun::new(&[], U32, &[Ty::RawPointer, U32]);
    inner.body.push(&Statement::Assign(0, Rvalue::ThreadLocalPointer(slot)));
    inner.body.push(&load(1, l(0), U32));
    inner.body.push(&add(1, U32, l(1), c(U32, 7)));
    inner.body.push(&store(l(0), U32, l(1)));
    inner.body.push(&Statement::Return(l(1)));
    case.add("bump", inner);

    let mut main = Fun::new(&[], U8, &[U32, U8, Ty::RawPointer, Ty::RawPointer, Ty::RawPointer, Ty::Bool, U8]);
    let call = Statement::Call(0, mir::FunctionRef::Function(bump, List::empty()), List::empty());
    main.body.push(&call);
    main.body.push(&call);
    main.body.push(&call);
    main.body.push(&Statement::Assign(1, Rvalue::TruncatingCast(U32, U8, l(0))));
    main.body.push(&Statement::Assign(2, Rvalue::StaticPointer(base::ItemId::input_bounds())));
    main.body.push(&load(3, l(2), Ty::RawPointer));
    main.body.push(&Statement::Assign(
        2,
        Rvalue::Intrinsic(Intrinsic::Offset, List::new(&[l(2), c(I64, 8)])),
    ));
    main.body.push(&load(4, l(2), Ty::RawPointer));
    main.body.push(&Statement::Assign(5, Rvalue::Binary(BinaryOp::Ne, Ty::RawPointer, l(3), l(4))));
    main.body.push(&Statement::Assign(6, Rvalue::Cast(Ty::Bool, U8, l(5))));
    main.body.push(&add(1, U8, l(1), l(6)));
    main.body.push(&Statement::Return(l(1)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 22, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn measures_through_tables() {
    let mut case = Case::new("measures_through_tables");
    let holds = case.id("Holds");
    let limit = case.id("LIMIT");
    case.declare(
        "LIMIT",
        &Declaration::Static(Static {
            id: limit,
            terms: List::empty(),
            ty: U16,
            initial: Constant::Scalar(U16, 300),
            writable: false,
        }),
    );
    let mut terms = TermBuf::new();
    let part = terms.push(&Term::Type(U32));
    let holder = case.declare(
        "holder",
        &Declaration::Impl(Impl {
            trait_id: holds,
            generics: Generics {
                parameter_count: 0,
                terms: terms.as_list(),
            },
            parts: List::new(&[part]),
            constants: List::new(&[ImplConstant::InStatic(limit)]),
            methods: List::empty(),
        }),
    );

    let mut main = Fun::new(&[], U8, &[]);
    let wide = main.terms.push(&Term::Type(U64));
    let row = main.terms.push(&Term::FixedArray(U16, 5));
    let witness = main.terms.push(&Term::Impl(holder, List::empty()));
    main.vars = vec![Ty::RawPointer, Ty::RawPointer, Ty::RawPointer, U64, U64, U16, U8, Ty::Bool];
    main.body.push(&Statement::Assign(0, Rvalue::TablePointer(wide)));
    main.body.push(&Statement::Assign(1, Rvalue::TablePointer(row)));
    main.body.push(&Statement::Assign(2, Rvalue::TablePointer(witness)));
    main.body.push(&Statement::Assign(3, Rvalue::SizeFrom(GenericArg::FromTable(l(0)))));
    main.body.push(&Statement::Assign(4, Rvalue::SizeFrom(GenericArg::FromTable(l(1)))));
    main.body.push(&add(3, U64, l(3), l(4)));
    main.body.push(&Statement::Assign(4, Rvalue::AlignFrom(GenericArg::FromTable(l(1)))));
    main.body.push(&add(3, U64, l(3), l(4)));
    main.body.push(&Statement::Assign(4, Rvalue::SizeFrom(GenericArg::TablePart(l(2), 0))));
    main.body.push(&add(3, U64, l(3), l(4)));
    main.body.push(&Statement::Assign(4, Rvalue::AlignFrom(GenericArg::TablePart(l(2), 0))));
    main.body.push(&add(3, U64, l(3), l(4)));
    main.body.push(&Statement::ReadConstant(5, GenericArg::FromTable(l(2)), holds, 0));
    main.body.push(&Statement::Assign(4, Rvalue::Cast(U16, U64, l(5))));
    main.body.push(&add(3, U64, l(3), l(4)));
    main.body.push(&Statement::ReadConstant(5, GenericArg::Known(witness), holds, 0));
    main.body.push(&Statement::Assign(4, Rvalue::Cast(U16, U64, l(5))));
    main.body.push(&Statement::Assign(3, Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), U64, l(3), l(4))));
    main.body.push(&Statement::Assign(
        7,
        Rvalue::IsSame(GenericArg::TablePart(l(2), 0), GenericArg::FromTable(l(0))),
    ));
    main.body.push(&Statement::Assign(6, Rvalue::Cast(Ty::Bool, U8, l(7))));
    main.body.push(&Statement::Assign(4, Rvalue::Cast(U8, U64, l(6))));
    main.body.push(&add(3, U64, l(3), l(4)));
    main.body.push(&Statement::Assign(6, Rvalue::TruncatingCast(U64, U8, l(3))));
    main.body.push(&Statement::Return(l(6)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 8 + 10 + 2 + 4 + 4, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn receives_arguments_and_variables() {
    let mut case = Case::new("receives_arguments");
    let mut main = Fun::new(&[], U8, &[]);
    let bounds = Ty::Term(main.terms.push(&Term::FixedArray(Ty::RawPointer, 6)));
    let pointers = Ty::Term(main.terms.push(&Term::FixedArray(Ty::RawPointer, 8)));
    main.vars = vec![
        Ty::RawPointer, Ty::RawPointer, Ty::RawPointer, Ty::RawPointer, U64, U8, U8, Ty::RawPointer, U8, Ty::Bool,
    ];
    let indices = [
        [mir::Projection::Element(c(U64, 0))],
        [mir::Projection::Element(c(U64, 1))],
        [mir::Projection::Element(c(U64, 2))],
        [mir::Projection::Element(c(U64, 3))],
        [mir::Projection::Element(c(U64, 4))],
        [mir::Projection::Element(c(U64, 5))],
    ];
    let bound = |target: u32, index: usize| {
        Statement::Assign(
            target,
            Rvalue::Load(Place {
                pointer: l(0),
                ty: bounds,
                projections: List::new(&indices[index]),
            }),
        )
    };
    let entry = |target: u32, from: u32, index: usize| {
        Statement::Assign(
            target,
            Rvalue::Load(Place {
                pointer: l(from),
                ty: pointers,
                projections: List::new(&indices[index]),
            }),
        )
    };
    main.body.push(&Statement::Assign(0, Rvalue::StaticPointer(base::ItemId::input_bounds())));
    main.body.push(&bound(1, 3));
    main.body.push(&bound(2, 4));
    main.body.push(&entry(7, 1, 2));
    main.body.push(&load(5, l(7), U8));
    main.body.push(&entry(7, 1, 0));
    main.body.push(&load(6, l(7), U8));
    main.body.push(&add(5, U8, l(5), l(6)));
    main.body.push(&bound(3, 0));
    main.body.push(&load(6, l(3), U8));
    main.body.push(&add(5, U8, l(5), l(6)));
    main.body.push(&entry(7, 1, 3));
    main.body.push(&Statement::Assign(4, Rvalue::Intrinsic(Intrinsic::Addr, List::new(&[l(7)]))));
    main.body.push(&Statement::Assign(6, Rvalue::TruncatingCast(U64, U8, l(4))));
    main.body.push(&add(5, U8, l(5), l(6)));
    main.body.push(&Statement::Assign(4, Rvalue::Intrinsic(Intrinsic::Distance, List::new(&[l(2), l(1)]))));
    main.body.push(&Statement::Assign(6, Rvalue::TruncatingCast(U64, U8, l(4))));
    main.body.push(&add(5, U8, l(5), l(6)));
    main.body.push(&entry(7, 2, 0));
    main.body.push(&load(6, l(7), U8));
    main.body.push(&bound(3, 1));
    main.body.push(&load(8, l(3), U8));
    main.body.push(&Statement::Assign(9, Rvalue::Binary(BinaryOp::Eq, U8, l(6), l(8))));
    main.body.push(&Statement::Assign(6, Rvalue::Cast(Ty::Bool, U8, l(9))));
    main.body.push(&add(5, U8, l(5), l(6)));
    main.body.push(&Statement::Return(l(5)));
    case.add("main", main);
    let outcome = case.run_as("", &["2", "!"], &[("A", "1")]);
    assert_eq!(
        outcome.status,
        (b'!' as i32 + 2 * b'/' as i32 + 0 + 32 + 1) & 255,
        "{}\n{}",
        outcome.stderr,
        outcome.report
    );
}

#[test]
fn saturates_division_and_absolute_values() {
    let divide = |ty: Ty, least: u64, shift: u64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(
                0,
                Rvalue::Binary(BinaryOp::Div(Mode::Saturating), ty, c(ty, least), c(ty, u64::MAX)),
            ),
            Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), ty, l(0), c(ty, shift))),
            Statement::Assign(1, Rvalue::TruncatingCast(ty, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    check("saturating_div_i8", &[I8, U8], divide(I8, 0x80, 0), 127);
    check("saturating_div_i16", &[I16, U8], divide(I16, 0x8000, 8), 127);
    check("saturating_div_i32", &[I32, U8], divide(I32, 0x8000_0000, 24), 127);
    check("saturating_div_i64", &[I64, U8], divide(I64, 1 << 63, 56), 127);
    let wraps = |body: &mut BodyBuf| push![body;
        Statement::Assign(
            0,
            Rvalue::Binary(BinaryOp::Div(Mode::Wrapping), I32, c(I32, 0x8000_0000), c(I32, u64::MAX)),
        ),
        Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), I32, l(0), c(I32, 24))),
        Statement::Assign(1, Rvalue::TruncatingCast(I32, U8, l(0))),
        Statement::Return(l(1)),
    ];
    check("wrapping_div_i32", &[I32, U8], wraps, 128);
    let absolute = |ty: Ty, least: u64, shift: u64, mode: Mode| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::Unary(UnaryOp::Abs(mode), ty, c(ty, least))),
            Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), ty, l(0), c(ty, shift))),
            Statement::Assign(1, Rvalue::TruncatingCast(ty, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    check("saturating_abs_i8", &[I8, U8], absolute(I8, 0x80, 0, Mode::Saturating), 127);
    check("saturating_abs_i32", &[I32, U8], absolute(I32, 0x8000_0000, 24, Mode::Saturating), 127);
    check("saturating_abs_i64", &[I64, U8], absolute(I64, 1 << 63, 56, Mode::Saturating), 127);
    check("wrapping_abs_i8", &[I8, U8], absolute(I8, 0x80, 0, Mode::Wrapping), 128);
    check("abs_of_a_small_number", &[I16, U8], absolute(I16, 0xfff9, 0, Mode::Saturating), 7);
}

#[test]
fn counts_the_bits_of_128() {
    let count = |operator: UnaryOp, value: u128| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::Unary(operator, U128, Operand::WideConstant(U128, value))),
            Statement::Assign(1, Rvalue::TruncatingCast(U128, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    check("leading_zeros_128", &[U128, U8], count(UnaryOp::LeadingZeros, 1u128 << 70), 57);
    check("leading_zeros_128_low", &[U128, U8], count(UnaryOp::LeadingZeros, 1u128 << 3), 124);
    check("trailing_zeros_128", &[U128, U8], count(UnaryOp::TrailingZeros, 1u128 << 70), 70);
    check("trailing_zeros_128_none", &[U128, U8], count(UnaryOp::TrailingZeros, 0), 128);
    check("count_ones_128", &[U128, U8], count(UnaryOp::CountOnes, (0xffu128 << 64) | 0x0f), 12);
}

#[test]
fn saturates_a_signed_product_of_64_bits() {
    let product = |a: u64, b: u64, shift: u64| {
        move |body: &mut BodyBuf| push![body;
            Statement::Assign(0, Rvalue::Binary(BinaryOp::Mul(Mode::Saturating), I64, c(I64, a), c(I64, b))),
            Statement::Assign(0, Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), I64, l(0), c(I64, shift))),
            Statement::Assign(1, Rvalue::TruncatingCast(I64, U8, l(0))),
            Statement::Return(l(1)),
        ]
    };
    check("saturating_mul_i64_most", &[I64, U8], product(1 << 62, 4, 56), 127);
    check("saturating_mul_i64_least", &[I64, U8], product(1 << 62, (-4i64) as u64, 56), 128);
    check("saturating_mul_i64_both_negative", &[I64, U8], product((-(1i64 << 40)) as u64, (-(1i64 << 40)) as u64, 56), 127);
    check("saturating_mul_i64_fits", &[I64, U8], product((-7i64) as u64, 6, 0), 214);
    check("saturating_mul_i64_edge", &[I64, U8], product(1 << 63, 1, 56), 128);
    check("saturating_mul_i64_least_by_minus_one", &[I64, U8], product(1 << 63, u64::MAX, 56), 127);
}
