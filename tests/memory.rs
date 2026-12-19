mod support;

use mir::{
    BinaryOp, BodyBuf, BulkOp, ConstantBuf, Constant, Declaration, FunctionRef, Intrinsic, List,
    Mode, Operand, Place, Projection, Rvalue, Statement, Static, Term, TermBuf, Ty,
};
use support::*;

fn add(target: u32, ty: Ty, a: Operand, b: Operand) -> Statement<'static> {
    Statement::Assign(target, Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), ty, a, b))
}

#[test]
fn builds_and_reads_a_struct() {
    let mut case = Case::new("builds_and_reads_a_struct");
    let pair = case.structure("Pair", &[U8, U64, U16]);
    let mut main = Fun::new(&[], U8, &[]);
    let pair_ty = Ty::Term(main.terms.push(&Term::Named(pair, List::empty())));
    main.vars = vec![pair_ty, U8, U64, U16, pair_ty, U8];
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Construct(pair_ty, 0, List::new(&[c(U8, 7), c(U64, 1000), c(U16, 30)])),
    ));
    main.body.push(&Statement::Assign(4, Rvalue::Operand(l(0))));
    main.body.push(&Statement::Assign(1, Rvalue::Extract(l(4), 0, 0)));
    main.body.push(&Statement::Assign(2, Rvalue::Extract(l(4), 0, 1)));
    main.body.push(&Statement::Assign(3, Rvalue::Extract(l(4), 0, 2)));
    main.body.push(&Statement::Assign(5, Rvalue::TruncatingCast(U64, U8, l(2))));
    main.body.push(&add(1, U8, l(1), l(5)));
    main.body.push(&Statement::Assign(5, Rvalue::TruncatingCast(U16, U8, l(3))));
    main.body.push(&add(1, U8, l(1), l(5)));
    main.body.push(&Statement::Return(l(1)));
    case.add("main", main);
    assert_eq!(case.status(), (7 + (1000 & 0xff) + 30) & 0xff);
}

#[test]
fn copies_structs_of_every_small_size() {
    for count in [9usize, 11, 15, 23, 31, 32, 33, 40] {
        let name = format!("copies_structs_of_every_small_size_{count}");
        let mut case = Case::new(&name);
        let fields = vec![U8; count];
        let wide = case.structure("Wide", &fields);
        let mut main = Fun::new(&[], U8, &[]);
        let wide_ty = Ty::Term(main.terms.push(&Term::Named(wide, List::empty())));
        main.vars = vec![wide_ty, wide_ty, U8, U8];
        let mut first = Vec::new();
        let mut second = Vec::new();
        let mut expected = 0u64;
        for index in 0..count {
            let value = (index as u64 * 7 + 3) % 5;
            let weight = index as u64 % 3 + 1;
            first.push(c(U8, value));
            second.push(c(U8, 4));
            expected += value * weight;
        }
        main.body.push(&Statement::Assign(0, Rvalue::Construct(wide_ty, 0, List::new(&first))));
        main.body.push(&Statement::Assign(1, Rvalue::Operand(l(0))));
        main.body.push(&Statement::Assign(0, Rvalue::Construct(wide_ty, 0, List::new(&second))));
        main.body.push(&Statement::Assign(2, Rvalue::Operand(c(U8, 0))));
        for index in 0..count {
            main.body.push(&Statement::Assign(3, Rvalue::Extract(l(1), 0, index as u32)));
            for _ in 0..index % 3 + 1 {
                main.body.push(&add(2, U8, l(2), l(3)));
            }
        }
        main.body.push(&Statement::Return(l(2)));
        case.add("main", main);
        assert!(expected < 256);
        assert_eq!(case.status() as u64, expected, "{count} bytes");
    }
}

#[test]
fn passes_structs_by_value() {
    let mut case = Case::new("passes_structs_by_value");
    let pair = case.structure("Pair", &[U32, U32]);
    let swap = case.id("swap");

    let mut inner = Fun::new(&[], Ty::Unit, &[]);
    let pair_ty = Ty::Term(inner.terms.push(&Term::Named(pair, List::empty())));
    inner.params = vec![pair_ty, U32];
    inner.result = pair_ty;
    inner.vars = vec![U32, U32];
    inner.body.push(&Statement::Assign(2, Rvalue::Extract(l(0), 0, 0)));
    inner.body.push(&Statement::Assign(3, Rvalue::Extract(l(0), 0, 1)));
    inner.body.push(&add(2, U32, l(2), l(1)));
    inner.body.push(&Statement::Assign(
        0,
        Rvalue::Construct(pair_ty, 0, List::new(&[l(3), l(2)])),
    ));
    inner.body.push(&Statement::Return(l(0)));
    case.add("swap", inner);

    let mut main = Fun::new(&[], U8, &[]);
    let pair_ty = Ty::Term(main.terms.push(&Term::Named(pair, List::empty())));
    main.vars = vec![pair_ty, pair_ty, U32, U32, U8];
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Construct(pair_ty, 0, List::new(&[c(U32, 3), c(U32, 40)])),
    ));
    main.body.push(&Statement::Call(
        1,
        FunctionRef::Function(swap, List::empty()),
        List::new(&[l(0), c(U32, 100)]),
    ));
    main.body.push(&Statement::Assign(2, Rvalue::Extract(l(1), 0, 0)));
    main.body.push(&Statement::Assign(3, Rvalue::Extract(l(0), 0, 0)));
    main.body.push(&add(2, U32, l(2), l(3)));
    main.body.push(&Statement::Assign(3, Rvalue::Extract(l(1), 0, 1)));
    main.body.push(&add(2, U32, l(2), l(3)));
    main.body.push(&Statement::Assign(4, Rvalue::TruncatingCast(U32, U8, l(2))));
    main.body.push(&Statement::Return(l(4)));
    case.add("main", main);
    assert_eq!(case.status(), 40 + 3 + 103);
}

#[test]
fn tells_variants_apart() {
    let mut case = Case::new("tells_variants_apart");
    let shape = case.enumeration("Shape", &[&[], &[U32], &[U8, U8]]);
    let mut main = Fun::new(&[], U8, &[]);
    let shape_ty = Ty::Term(main.terms.push(&Term::Named(shape, List::empty())));
    main.vars = vec![shape_ty, U32, U8, U8, U32];
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Construct(shape_ty, 2, List::new(&[c(U8, 20), c(U8, 9)])),
    ));
    main.body.push(&Statement::Assign(1, Rvalue::VariantOf(l(0))));
    main.body.push(&Statement::Assign(2, Rvalue::Extract(l(0), 2, 1)));
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&add(2, U8, l(2), l(3)));
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Construct(shape_ty, 1, List::new(&[c(U32, 100)])),
    ));
    main.body.push(&Statement::Assign(1, Rvalue::VariantOf(l(0))));
    main.body.push(&Statement::Assign(4, Rvalue::Extract(l(0), 1, 0)));
    main.body.push(&add(1, U32, l(1), l(4)));
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&add(2, U8, l(2), l(3)));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    assert_eq!(case.status(), 9 + 2 + 1 + 100);
}

#[test]
fn stores_and_loads_through_places() {
    let mut case = Case::new("stores_and_loads_through_places");
    let pair = case.structure("Pair", &[U8, U32]);
    let mut main = Fun::new(&[], U8, &[]);
    let pair_ty = Ty::Term(main.terms.push(&Term::Named(pair, List::empty())));
    let row = Ty::Term(main.terms.push(&Term::FixedArray(pair_ty, 4)));
    main.vars = vec![Ty::RawPointer, U32, U8, Ty::RawPointer, U64, U32];
    let mut inner = BodyBuf::new();
    inner.push(&Statement::Assign(4, Rvalue::Operand(c(U64, 0))));
    let mut filling = BodyBuf::new();
    filling.push(&Statement::Assign(5, Rvalue::TruncatingCast(U64, U32, l(4))));
    filling.push(&Statement::Store(
        Place {
            pointer: l(0),
            ty: row,
            projections: List::new(&[Projection::Element(l(4)), Projection::Field(0, 1)]),
        },
        l(5),
    ));
    filling.push(&add(4, U64, l(4), c(U64, 1)));
    filling.push(&Statement::Assign(
        2,
        Rvalue::Binary(BinaryOp::Ge, U64, l(4), c(U64, 4)),
    ));
    let mut leave = BodyBuf::new();
    leave.push(&Statement::Exit(1));
    let mut stay = BodyBuf::new();
    filling.push_cond(l(2), &mut leave, &mut stay);
    let mut looped = BodyBuf::new();
    looped.push_loop(&mut filling);
    inner.push_block(&mut looped);
    inner.push(&Statement::Assign(
        3,
        Rvalue::AddressOf(Place {
            pointer: l(0),
            ty: row,
            projections: List::new(&[Projection::Element(c(U64, 1))]),
        }),
    ));
    inner.push(&Statement::Assign(
        1,
        Rvalue::Load(Place {
            pointer: l(3),
            ty: pair_ty,
            projections: List::new(&[
                Projection::Further(c(I64, 2)),
                Projection::Field(0, 1),
            ]),
        }),
    ));
    inner.push(&Statement::Store(
        Place {
            pointer: l(3),
            ty: pair_ty,
            projections: List::new(&[Projection::Field(0, 0)]),
        },
        c(U8, 40),
    ));
    inner.push(&Statement::Assign(
        2,
        Rvalue::Load(Place {
            pointer: l(0),
            ty: row,
            projections: List::new(&[Projection::Element(c(U64, 1)), Projection::Field(0, 0)]),
        }),
    ));
    main.body.push_storage(0, row, &mut inner);
    main.body.push(&Statement::Assign(5, Rvalue::Cast(U8, U32, l(2))));
    main.body.push(&add(1, U32, l(1), l(5)));
    main.body.push(&Statement::Assign(2, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    assert_eq!(case.status(), 43);
}

#[test]
fn writes_a_static_to_standard_output() {
    let mut case = Case::new("writes_a_static");
    let text = b"hello from a static\n";
    let mut terms = TermBuf::new();
    let bytes_ty = Ty::Term(terms.push(&Term::FixedArray(U8, text.len() as u64)));
    let mut fields = ConstantBuf::new();
    for byte in text {
        fields.push(&Constant::Scalar(U8, *byte as u128));
    }
    let mut whole = ConstantBuf::new();
    whole.push_aggregate(bytes_ty, 0, &mut fields);
    let greeting = case.id("GREETING");
    let initial = whole.as_constants().next().unwrap();
    case.declare(
        "GREETING",
        &Declaration::Static(Static {
            id: greeting,
            terms: terms.as_list(),
            ty: bytes_ty,
            initial,
            writable: false,
        }),
    );
    let counter = case.id("COUNTER");
    case.declare(
        "COUNTER",
        &Declaration::Static(Static {
            id: counter,
            terms: List::empty(),
            ty: U32,
            initial: Constant::Scalar(U32, 5),
            writable: true,
        }),
    );

    let mut main = Fun::new(&[], U8, &[Ty::RawPointer, I64, Ty::RawPointer, U32, U8]);
    main.body.push(&Statement::Assign(0, Rvalue::StaticPointer(greeting)));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Intrinsic(
            Intrinsic::SystemCall(mir::SystemCall::new(b"write")),
            List::new(&[c(U32, 1), l(0), c(U64, text.len() as u64)]),
        ),
    ));
    main.body.push(&Statement::Assign(2, Rvalue::StaticPointer(counter)));
    main.body.push(&Statement::Assign(
        3,
        Rvalue::Load(Place {
            pointer: l(2),
            ty: U32,
            projections: List::empty(),
        }),
    ));
    main.body.push(&add(3, U32, l(3), c(U32, 1)));
    main.body.push(&Statement::Store(
        Place {
            pointer: l(2),
            ty: U32,
            projections: List::empty(),
        },
        l(3),
    ));
    main.body.push(&Statement::Assign(
        3,
        Rvalue::Load(Place {
            pointer: l(2),
            ty: U32,
            projections: List::empty(),
        }),
    ));
    main.body.push(&Statement::Assign(4, Rvalue::TruncatingCast(I64, U8, l(1))));
    main.body.push(&Statement::Assign(
        4,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U8, l(4), c(U8, 0)),
    ));
    main.body.push(&Statement::Assign(4, Rvalue::TruncatingCast(U32, U8, l(3))));
    main.body.push(&Statement::Return(l(4)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.stdout, "hello from a static\n", "{}", outcome.stderr);
    assert_eq!(outcome.status, 6);
    assert!(outcome.report.contains("sys.write (3 arguments)"));
}

#[test]
fn copies_fills_and_compares_bytes() {
    let mut case = Case::new("copies_fills_and_compares");
    let mut main = Fun::new(&[], U8, &[]);
    let block = Ty::Term(main.terms.push(&Term::FixedArray(U8, 16)));
    main.vars = vec![Ty::RawPointer, Ty::RawPointer, Ty::Unit, I8, U8, I8];
    let mut inner = BodyBuf::new();
    let mut innermost = BodyBuf::new();
    innermost.push(&Statement::Bulk(
        2,
        BulkOp::FillBytes,
        List::new(&[l(0), c(U8, 0x41), c(U64, 16)]),
    ));
    innermost.push(&Statement::Bulk(
        2,
        BulkOp::FillBytes,
        List::new(&[l(1), c(U8, 0x42), c(U64, 16)]),
    ));
    innermost.push(&Statement::Bulk(
        3,
        BulkOp::CompareBytes,
        List::new(&[l(0), l(1), c(U64, 16)]),
    ));
    innermost.push(&Statement::Bulk(
        2,
        BulkOp::CopyNonoverlapping,
        List::new(&[l(0), l(1), c(U64, 8)]),
    ));
    innermost.push(&Statement::Bulk(
        5,
        BulkOp::CompareBytes,
        List::new(&[l(1), l(0), c(U64, 16)]),
    ));
    innermost.push(&Statement::Assign(
        3,
        Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), I8, l(5), l(3)),
    ));
    innermost.push(&Statement::Assign(
        4,
        Rvalue::Load(Place {
            pointer: l(0),
            ty: block,
            projections: List::new(&[Projection::Element(c(U64, 7))]),
        }),
    ));
    inner.push_storage(1, block, &mut innermost);
    main.body.push_storage(0, block, &mut inner);
    main.body.push(&Statement::Assign(5, Rvalue::TruncatingCast(U8, I8, l(4))));
    main.body.push(&Statement::Assign(
        3,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), I8, l(5), l(3)),
    ));
    main.body.push(&Statement::Assign(4, Rvalue::TruncatingCast(I8, U8, l(3))));
    main.body.push(&Statement::Return(l(4)));
    case.add("main", main);
    assert_eq!(case.status(), 0x42 + 2);
}

#[test]
fn maps_pages_and_keeps_what_is_stored() {
    let mut case = Case::new("maps_pages");
    let mut main = Fun::new(
        &[],
        U8,
        &[Ty::RawPointer, Ty::RawPointer, U64, U64, Ty::Unit, Ty::RawPointer, U8, U64],
    );
    let size = 3 * 1024 * 1024;
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Intrinsic(Intrinsic::MapPages, List::new(&[c(U64, size)])),
    ));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Intrinsic(Intrinsic::Offset, List::new(&[l(0), c(I64, size - 8)])),
    ));
    main.body.push(&Statement::Assign(
        2,
        Rvalue::Load(Place {
            pointer: l(1),
            ty: U64,
            projections: List::empty(),
        }),
    ));
    main.body.push(&Statement::Store(
        Place {
            pointer: l(1),
            ty: U64,
            projections: List::empty(),
        },
        c(U64, 77),
    ));
    main.body.push(&Statement::Assign(
        5,
        Rvalue::Intrinsic(
            Intrinsic::RemapPages,
            List::new(&[l(0), c(U64, size), c(U64, 2 * size)]),
        ),
    ));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Intrinsic(Intrinsic::Offset, List::new(&[l(5), c(I64, size - 8)])),
    ));
    main.body.push(&Statement::Assign(
        3,
        Rvalue::Load(Place {
            pointer: l(1),
            ty: U64,
            projections: List::empty(),
        }),
    ));
    main.body.push(&Statement::Assign(
        7,
        Rvalue::Intrinsic(Intrinsic::Addr, List::new(&[l(5)])),
    ));
    main.body.push(&Statement::Assign(
        7,
        Rvalue::Binary(BinaryOp::BitAnd, U64, l(7), c(U64, 0x1f_ffff)),
    ));
    main.body.push(&add(3, U64, l(3), l(2)));
    main.body.push(&add(3, U64, l(3), l(7)));
    main.body.push(&Statement::Assign(
        4,
        Rvalue::Intrinsic(Intrinsic::UnmapPages, List::new(&[l(5), c(U64, 2 * size)])),
    ));
    main.body.push(&Statement::Assign(6, Rvalue::TruncatingCast(U64, U8, l(3))));
    main.body.push(&Statement::Return(l(6)));
    case.add("main", main);
    assert_eq!(case.status(), 77);
}
