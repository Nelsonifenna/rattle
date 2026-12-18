// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use base::ItemId;
use layout::{Concrete, Error, ItemMap, Types, View};
use limits::CompilationConfig;
use mir::{
    BinaryOp, BodyBuf, Constant, ConstantBuf, Constants, Declaration, Generics, Impl, IntTy, List,
    Method, Mode, Operand, Repr, Rvalue, Statement, Term, Ty, TypeDefinition,
};

const U8: Ty = Ty::Int(IntTy::U8);
const U16: Ty = Ty::Int(IntTy::U16);
const U32: Ty = Ty::Int(IntTy::U32);

fn id(name: &str) -> ItemId {
    ItemId::root("fixture").child(name)
}

fn plain<'a>(parameter_count: u32, variants: &'a [List<'a, Ty>]) -> Declaration<'a> {
    Declaration::Type(TypeDefinition {
        generics: Generics {
            parameter_count,
            terms: List::empty(),
        },
        variants: List::new(variants),
        repr: Repr::default(),
        hides_niche: false,
    })
}

fn named(types: &mut Types<'_>, name: &str, arguments: &[Concrete]) -> Concrete {
    let indices: Vec<u32> = (0..arguments.len() as u32).collect();
    let terms = [Term::Named(id(name), List::new(&indices))];
    let generics = Generics {
        parameter_count: arguments.len() as u32,
        terms: List::new(&terms),
    };
    let environment = types.instantiate(&generics, arguments).unwrap();
    environment.lookup(arguments.len() as u32).unwrap()
}

#[test]
fn scalar_sizes() {
    let items = ItemMap::new(CompilationConfig::default());
    let mut types = Types::new(&items);
    let expected = [
        (Ty::Unit, 0, 1),
        (Ty::Bool, 1, 1),
        (U8, 1, 1),
        (Ty::Int(IntTy::I16), 2, 2),
        (U32, 4, 4),
        (Ty::Int(IntTy::I64), 8, 8),
        (Ty::Usize, 8, 8),
        (Ty::Isize, 8, 8),
        (Ty::Int(IntTy::U128), 16, 16),
        (Ty::Float(mir::Format::Binary32), 4, 4),
        (Ty::MaybeNan(mir::Format::Binary64), 8, 8),
        (Ty::RawPointer, 8, 8),
        (Ty::NonNull, 8, 8),
    ];
    for (ty, size, align) in expected {
        let layout = types.layout(Concrete::scalar(ty)).unwrap();
        assert_eq!((layout.size(), layout.align()), (size, align), "{ty:?}");
        assert!(layout.is_inhabited());
    }

    let bool_layout = types.layout(Concrete::scalar(Ty::Bool)).unwrap();
    assert_eq!(bool_layout.niche_start(), 2);
    assert_eq!(bool_layout.niche_count(), 254);
    let non_null = types.layout(Concrete::scalar(Ty::NonNull)).unwrap();
    assert_eq!((non_null.niche_start(), non_null.niche_count()), (0, 1));
    assert_eq!(non_null.niche_size(), 8);

    assert_eq!(Concrete::scalar(Ty::Usize), Concrete::scalar(Ty::Int(IntTy::U64)));
    assert_eq!(
        types.view(Concrete::scalar(Ty::Isize)),
        View::Scalar(Ty::Int(IntTy::I64))
    );
    assert!(types.try_shape(Concrete::scalar(U8)).is_none());
}

#[test]
fn struct_of_three_fields() {
    let variants = [List::new(&[U8, U32, U16])];
    let mut items = ItemMap::new(CompilationConfig::default());
    items.insert(id("Triple"), &plain(0, &variants));
    let mut types = Types::new(&items);

    let ty = named(&mut types, "Triple", &[]);
    assert_eq!(types.view(ty), View::Instance(id("Triple")));
    let layout = types.layout(ty).unwrap();
    assert_eq!((layout.size(), layout.align()), (12, 4));
    assert_eq!(layout.niche_count(), 0);

    let shape = types.kept_shape(ty);
    assert_eq!(shape.variant_count(), 1);
    assert_eq!(shape.field_count(0), Some(3));
    assert_eq!(shape.field(0, 0), Some((0, Concrete::scalar(U8))));
    assert_eq!(shape.field(0, 1), Some((4, Concrete::scalar(U32))));
    assert_eq!(shape.offset(0, 2), Some(8));
    assert_eq!(shape.field(0, 3), None);
    assert_eq!(shape.field(1, 0), None);
    assert_eq!(shape.tag().size(), 0);
    assert_eq!(shape.untagged(), Some(0));
    assert_eq!(shape.tag_of_variant(0), None);
}

#[test]
fn option_of_non_null_uses_the_niche() {
    let variants = [List::new(&[]), List::new(&[Ty::Term(0)])];
    let mut items = ItemMap::new(CompilationConfig::default());
    items.insert(id("Option"), &plain(1, &variants));
    let mut types = Types::new(&items);

    let ty = named(&mut types, "Option", &[Concrete::scalar(Ty::NonNull)]);
    let layout = types.layout(ty).unwrap();
    assert_eq!((layout.size(), layout.align()), (8, 8));
    assert_eq!(layout.niche_count(), 0);

    let shape = types.kept_shape(ty);
    assert_eq!(shape.variant_count(), 2);
    assert_eq!((shape.tag().offset(), shape.tag().size()), (0, 8));
    assert_eq!(shape.tag_of_variant(0), Some(0));
    assert_eq!(shape.tag_of_variant(1), None);
    assert_eq!(shape.untagged(), Some(1));
    assert_eq!(shape.variant_of_tag(0), Some(0));
    assert_eq!(shape.variant_of_tag(0x1000), Some(1));
    assert_eq!(shape.field(1, 0), Some((0, Concrete::scalar(Ty::NonNull))));
    assert_eq!(shape.field_count(0), Some(0));

    let of_bool = named(&mut types, "Option", &[Concrete::scalar(Ty::Bool)]);
    let layout = types.layout(of_bool).unwrap();
    assert_eq!(layout.size(), 1);
    assert_eq!((layout.niche_start(), layout.niche_count()), (3, 253));
    assert_eq!(types.kept_shape(of_bool).tag_of_variant(0), Some(2));

    let of_u32 = named(&mut types, "Option", &[Concrete::scalar(U32)]);
    let layout = types.layout(of_u32).unwrap();
    assert_eq!((layout.size(), layout.align()), (8, 4));
    let shape = types.kept_shape(of_u32);
    assert_eq!(shape.untagged(), None);
    assert_eq!(shape.tag_of_variant(1), Some(1));
    assert_eq!(shape.offset(1, 0), Some(4));
}

#[test]
fn enum_of_three_variants_has_a_tag() {
    let variants = [List::new(&[]), List::new(&[U32]), List::new(&[U8, U8])];
    let mut items = ItemMap::new(CompilationConfig::default());
    items.insert(id("Three"), &plain(0, &variants));

    let discriminants = [10, -1, 12];
    let mut repr = Repr::default();
    repr.discriminants = List::new(&discriminants);
    repr.tag = Some(IntTy::I16);
    items.insert(
        id("Numbered"),
        &Declaration::Type(TypeDefinition {
            generics: Generics {
                parameter_count: 0,
                terms: List::empty(),
            },
            variants: List::new(&variants),
            repr,
            hides_niche: false,
        }),
    );
    items.insert(id("Never"), &plain(0, &[]));
    let mut types = Types::new(&items);

    let ty = named(&mut types, "Three", &[]);
    let layout = types.layout(ty).unwrap();
    assert_eq!((layout.size(), layout.align()), (8, 4));
    assert_eq!((layout.niche_start(), layout.niche_count()), (3, 253));
    let shape = types.kept_shape(ty);
    assert_eq!((shape.tag().offset(), shape.tag().size()), (0, 1));
    assert_eq!(shape.untagged(), None);
    assert_eq!(shape.tag_of_variant(0), Some(0));
    assert_eq!(shape.tag_of_variant(2), Some(2));
    assert_eq!(shape.variant_of_tag(1), Some(1));
    assert_eq!(shape.variant_of_tag(3), None);
    assert_eq!(shape.field(1, 0), Some((4, Concrete::scalar(U32))));
    assert_eq!(shape.offset(2, 0), Some(1));
    assert_eq!(shape.offset(2, 1), Some(2));

    let numbered = named(&mut types, "Numbered", &[]);
    let layout = types.layout(numbered).unwrap();
    assert_eq!((layout.size(), layout.align()), (8, 4));
    let shape = types.kept_shape(numbered);
    assert_eq!(shape.tag().size(), 2);
    assert_eq!(shape.tag_of_variant(0), Some(10));
    assert_eq!(shape.tag_of_variant(1), Some(0xffff));
    assert_eq!(shape.variant_of_tag(12), Some(2));
    assert_eq!(shape.offset(2, 0), Some(2));

    let never = named(&mut types, "Never", &[]);
    let layout = types.layout(never).unwrap();
    assert_eq!(layout.size(), 0);
    assert!(!layout.is_inhabited());
    assert_eq!(types.kept_shape(never).variant_count(), 0);
}

#[test]
fn array_of_scalars() {
    let items = ItemMap::new(CompilationConfig::default());
    let mut types = Types::new(&items);
    let element = Concrete::scalar(U16);
    let ty = types.array(element, 5);
    assert_eq!(types.array(element, 5), ty);
    assert_ne!(types.array(element, 6), ty);
    assert!(types.owns(ty));
    assert_eq!(types.view(ty), View::Array(element, 5));
    assert_eq!(types.arguments_of(ty), vec![element]);
    assert!(types.try_shape(ty).is_none());

    let layout = types.layout(ty).unwrap();
    assert_eq!((layout.size(), layout.align()), (10, 2));
    let shape = types.kept_shape(ty);
    assert!(shape.has_elements(2, 5));
    assert_eq!(shape.variant_count(), 1);
    assert_eq!(shape.field_count(0), Some(5));
    assert_eq!(shape.field(0, 3), Some((6, element)));
    assert_eq!(shape.field(0, 5), None);

    let lanes = types.simd(Concrete::scalar(U32), 4);
    let layout = types.layout(lanes).unwrap();
    assert_eq!((layout.size(), layout.align()), (16, 16));
    assert!(types.kept_shape(lanes).has_elements(4, 4));

    let terms = [
        Term::Const(3),
        Term::Array(0, 1),
        Term::MaybeUninit(Ty::Term(2)),
        Term::FixedArray(Ty::Bool, 2),
    ];
    let generics = Generics {
        parameter_count: 1,
        terms: List::new(&terms),
    };
    let environment = types
        .instantiate(&generics, &[Concrete::scalar(Ty::NonNull)])
        .unwrap();
    assert!(environment.all_have_values());
    assert_eq!(environment.len(), 5);
    assert_eq!(types.view(environment.lookup(1).unwrap()), View::Const(3));
    let array = environment.lookup(2).unwrap();
    assert_eq!(types.view(array), View::Array(Concrete::scalar(Ty::NonNull), 3));
    let uninit = environment.resolve(Ty::Term(3)).unwrap();
    assert_eq!(types.view(uninit), View::MaybeUninit(array));
    let layout = types.layout(uninit).unwrap();
    assert_eq!((layout.size(), layout.niche_count()), (24, 0));
    assert!(types.try_shape(uninit).is_none());
    assert!(types.try_shape(array).is_some());
}

#[test]
fn generic_struct_through_a_named_term() {
    let variants = [List::new(&[Ty::Term(0), U8])];
    let mut items = ItemMap::new(CompilationConfig::default());
    items.insert(id("Pair"), &plain(1, &variants));
    let mut types = Types::new(&items);

    let of_u32 = named(&mut types, "Pair", &[Concrete::scalar(U32)]);
    let of_u8 = named(&mut types, "Pair", &[Concrete::scalar(U8)]);
    assert_ne!(of_u32, of_u8);
    assert_eq!(named(&mut types, "Pair", &[Concrete::scalar(U32)]), of_u32);
    assert_eq!(types.arguments_of(of_u32), vec![Concrete::scalar(U32)]);

    let layout = types.layout(of_u32).unwrap();
    assert_eq!((layout.size(), layout.align()), (8, 4));
    assert_eq!(types.kept_shape(of_u32).field(0, 1), Some((4, Concrete::scalar(U8))));
    let layout = types.layout(of_u8).unwrap();
    assert_eq!((layout.size(), layout.align()), (2, 1));

    let nested = named(&mut types, "Pair", &[of_u32]);
    let layout = types.layout(nested).unwrap();
    assert_eq!((layout.size(), layout.align()), (12, 4));
    assert_eq!(types.kept_shape(nested).field(0, 0), Some((0, of_u32)));
}

#[test]
fn impl_part_and_method() {
    let trait_id = id("Trait");
    let function = id("function");
    let terms = [Term::FixedArray(Ty::Term(0), 4)];
    let method_arguments = [0, 1];
    let methods = [Method {
        function,
        arguments: List::new(&method_arguments),
    }];
    let declaration = Declaration::Impl(Impl {
        trait_id,
        generics: Generics {
            parameter_count: 1,
            terms: List::new(&terms),
        },
        parts: List::new(&[1]),
        constants: List::empty(),
        methods: List::new(&methods),
    });
    let mut items = ItemMap::new(CompilationConfig::default());
    items.insert(id("impl"), &declaration);
    let mut types = Types::new(&items);

    let user_terms = [
        Term::Type(U8),
        Term::Impl(id("impl"), List::new(&[0])),
        Term::Part(1, 0),
        Term::Impl(id("impl"), List::empty()),
        Term::Apply(3, List::new(&[0])),
        Term::Part(1, 7),
        Term::Impl(id("absent"), List::empty()),
        Term::Part(6, 0),
    ];
    let generics = Generics {
        parameter_count: 0,
        terms: List::new(&user_terms),
    };
    let environment = types.instantiate(&generics, &[]).unwrap();
    let byte = Concrete::scalar(U8);
    let witness = environment.lookup(1).unwrap();
    assert_eq!(types.view(witness), View::Witness(id("impl")));
    assert_eq!(types.argument_count(witness), Ok(1));
    assert_eq!(types.argument(witness, 0), Ok(byte));
    assert_eq!(types.argument(witness, 1), Err(Error::Malformed));
    assert_eq!(environment.lookup(4), Ok(witness));

    let part = types.part(witness, 0).unwrap();
    assert_eq!(types.view(part), View::Array(byte, 4));
    assert_eq!(environment.lookup(2), Ok(part));
    assert_eq!(types.part(witness, 1), Err(Error::Malformed));
    assert_eq!(types.method(witness, trait_id, 0), Ok((function, vec![byte, part])));
    assert_eq!(types.method(witness, trait_id, 1), Err(Error::Malformed));
    assert_eq!(types.method(witness, function, 0), Err(Error::Malformed));
    assert_eq!(types.part(byte, 0), Err(Error::Malformed));

    assert!(!environment.all_have_values());
    assert_eq!(environment.lookup(5), Err(Error::Malformed));
    assert_eq!(environment.lookup(7), Err(Error::Missing(id("absent"))));
    assert_eq!(environment.lookup(8), Err(Error::Malformed));
    assert_eq!(
        types.instantiate(&generics, &[byte]).err(),
        Some(Error::Malformed)
    );
}

#[test]
fn errors() {
    let variants = [List::new(&[Ty::Term(0)])];
    let terms = [Term::Named(id("Endless"), List::empty())];
    let endless = Declaration::Type(TypeDefinition {
        generics: Generics {
            parameter_count: 0,
            terms: List::new(&terms),
        },
        variants: List::new(&variants),
        repr: Repr::default(),
        hides_niche: false,
    });
    let mut items = ItemMap::new(CompilationConfig::new(2));
    items.insert(id("Endless"), &endless);
    items.insert(id("Wrap"), &plain(1, &variants));
    let mut types = Types::new(&items);

    let absent = named(&mut types, "Absent", &[]);
    assert_eq!(types.layout(absent), Err(Error::Missing(id("Absent"))));
    assert!(types.try_shape(absent).is_none());
    let endless = named(&mut types, "Endless", &[]);
    assert_eq!(types.layout(endless), Err(Error::TooDeep));
    let wrong = named(&mut types, "Wrap", &[]);
    assert_eq!(types.layout(wrong), Err(Error::Malformed));

    let byte = Concrete::scalar(U8);
    let once = named(&mut types, "Wrap", &[byte]);
    let twice = named(&mut types, "Wrap", &[once]);
    let thrice = named(&mut types, "Wrap", &[twice]);
    assert_eq!(types.layout(thrice), Err(Error::TooDeep));
    assert_eq!(types.layout(twice).map(|layout| layout.size()), Ok(1));
    assert_eq!(types.layout(thrice), Err(Error::TooDeep));
}

#[test]
fn body_buf_round_trip() {
    let mut inner = BodyBuf::new();
    let sum = Rvalue::Binary(
        BinaryOp::Add(Mode::Wrapping),
        U32,
        Operand::Copy(0),
        Operand::constant(U32, 1),
    );
    inner.push(&Statement::Assign(1, sum));
    inner.push(&Statement::Exit(0));

    let mut outer = BodyBuf::new();
    outer.push_block(&mut inner);
    assert!(inner.as_body().is_empty());
    outer.push(&Statement::Return(Operand::Copy(1)));

    let body = outer.as_body();
    assert!(!body.is_empty());
    assert!(body.is_same(&outer.as_body()));
    assert!(!body.is_same(&inner.as_body()));
    let statements: Vec<Statement<'_>> = body.clone().collect();
    assert_eq!(statements.len(), 2);
    let Statement::Block(block) = &statements[0] else {
        panic!("{:?}", statements[0]);
    };
    let nested: Vec<Statement<'_>> = block.clone().collect();
    assert!(matches!(
        nested[0],
        Statement::Assign(
            1,
            Rvalue::Binary(
                BinaryOp::Add(Mode::Wrapping),
                U32,
                Operand::Copy(0),
                Operand::Constant(U32, 1)
            )
        )
    ));
    assert!(matches!(nested[1], Statement::Exit(0)));
    assert!(matches!(statements[1], Statement::Return(Operand::Copy(1))));

    let mut tail = BodyBuf::new();
    tail.push(&Statement::Unreachable);
    outer.append(&mut tail);
    assert!(tail.as_body().is_empty());
    assert_eq!(outer.as_body().count(), 3);
    outer.clear();
    assert!(outer.as_body().is_empty());
}

#[test]
fn constants_in_both_forms() {
    let text = Constants::from_bytes(b"aaa");
    assert_eq!(text.as_bytes(), Some(&b"aaa"[..]));
    assert_eq!(text.len(), 3);
    assert!(text.are_copies());
    let first = text.clone().next().unwrap();
    assert!(matches!(first, Constant::Scalar(U8, 0x61)));

    let mut element = ConstantBuf::new();
    element.push(&Constant::Scalar(U16, 7));
    assert!(element.is_single());
    let mut fields = ConstantBuf::new();
    fields.push(&Constant::Scalar(U32, 1));
    fields.push_repeat(Ty::Term(0), 4, &mut element);
    let mut whole = ConstantBuf::new();
    whole.push_aggregate(Ty::Term(1), 0, &mut fields);

    let constants = whole.as_constants();
    assert_eq!(constants.as_bytes(), None);
    assert_eq!(constants.len(), 1);
    assert!(!constants.are_copies());
    let aggregate = constants.clone().next().unwrap();
    let parts: Vec<Constant<'_>> = aggregate.parts().collect();
    assert_eq!(parts.len(), 4);
    assert!(matches!(parts[0], Constant::Aggregate(Ty::Term(1), 0, _)));
    assert!(matches!(parts[1], Constant::Scalar(U32, 1)));
    assert!(matches!(parts[2], Constant::Repeat(Ty::Term(0), 4, _)));
    assert!(matches!(parts[3], Constant::Scalar(U16, 7)));
}
