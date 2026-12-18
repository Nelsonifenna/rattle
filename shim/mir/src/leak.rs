// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::body::{Arm, Body, Statement};
use crate::constant::{Constant, Constants, Repeated, Source};
use crate::item::{
    Declaration, Entry, Function, Generics, Impl, Method, Repr, Static, ThreadLocal,
    TypeDefinition,
};
use crate::list::List;
use crate::operator::{Intrinsic, SystemCall};
use crate::rvalue::{FunctionRef, Place, Rvalue, VectorOp};
use crate::ty::Term;

pub(crate) fn slice<T>(items: Vec<T>) -> &'static [T] {
    Vec::leak(items)
}

pub(crate) fn copies<T: Copy + 'static>(list: &List<'_, T>) -> List<'static, T> {
    List::new(slice(list.as_slice().to_vec()))
}

pub(crate) fn mapped<T, U: 'static>(
    list: &List<'_, T>,
    each: impl Fn(&T) -> U,
) -> List<'static, U> {
    List::new(slice(list.as_slice().iter().map(each).collect()))
}

pub(crate) fn term(term: &Term<'_>) -> Term<'static> {
    match term {
        Term::Type(ty) => Term::Type(*ty),
        Term::FixedArray(element, length) => Term::FixedArray(*element, *length),
        Term::FixedSimd(lane, count) => Term::FixedSimd(*lane, *count),
        Term::MaybeUninit(ty) => Term::MaybeUninit(*ty),
        Term::Named(id, arguments) => Term::Named(*id, copies(arguments)),
        Term::Const(number) => Term::Const(*number),
        Term::Array(element, length) => Term::Array(*element, *length),
        Term::Simd(lane, count) => Term::Simd(*lane, *count),
        Term::Impl(id, arguments) => Term::Impl(*id, copies(arguments)),
        Term::Part(witness, index) => Term::Part(*witness, *index),
        Term::Apply(witness, arguments) => Term::Apply(*witness, copies(arguments)),
    }
}

pub(crate) fn place(place: &Place<'_>) -> Place<'static> {
    Place {
        pointer: place.pointer,
        ty: place.ty,
        projections: copies(&place.projections),
    }
}

pub(crate) fn function_ref(function: &FunctionRef<'_>) -> FunctionRef<'static> {
    match function {
        FunctionRef::Function(id, arguments) => FunctionRef::Function(*id, copies(arguments)),
        FunctionRef::Method(witness, id, index, arguments) => {
            FunctionRef::Method(*witness, *id, *index, copies(arguments))
        }
        FunctionRef::Indirect(pointer) => FunctionRef::Indirect(*pointer),
        FunctionRef::IndirectC(pointer) => FunctionRef::IndirectC(*pointer),
    }
}

pub(crate) fn intrinsic(intrinsic: &Intrinsic<'_>) -> Intrinsic<'static> {
    match intrinsic {
        Intrinsic::Wide(op, ty) => Intrinsic::Wide(*op, *ty),
        Intrinsic::FunnelShl => Intrinsic::FunnelShl,
        Intrinsic::FunnelShr => Intrinsic::FunnelShr,
        Intrinsic::Select(ty) => Intrinsic::Select(*ty),
        Intrinsic::Repeat(ty) => Intrinsic::Repeat(*ty),
        Intrinsic::BlackBox(ty) => Intrinsic::BlackBox(*ty),
        Intrinsic::Transmute(from, to) => Intrinsic::Transmute(*from, *to),
        Intrinsic::Prefetch => Intrinsic::Prefetch,
        Intrinsic::SpinLoop => Intrinsic::SpinLoop,
        Intrinsic::Offset => Intrinsic::Offset,
        Intrinsic::Distance => Intrinsic::Distance,
        Intrinsic::Addr => Intrinsic::Addr,
        Intrinsic::WithAddr => Intrinsic::WithAddr,
        Intrinsic::ExposeProvenance => Intrinsic::ExposeProvenance,
        Intrinsic::WithExposedProvenance => Intrinsic::WithExposedProvenance,
        Intrinsic::MapPages => Intrinsic::MapPages,
        Intrinsic::UnmapPages => Intrinsic::UnmapPages,
        Intrinsic::AtomicLoad(ordering, ty) => Intrinsic::AtomicLoad(*ordering, *ty),
        Intrinsic::AtomicStore(ordering, ty) => Intrinsic::AtomicStore(*ordering, *ty),
        Intrinsic::Swap(ordering, ty) => Intrinsic::Swap(*ordering, *ty),
        Intrinsic::CompareExchange(ordering, ty) => Intrinsic::CompareExchange(*ordering, *ty),
        Intrinsic::Fetch(op, ordering, ty) => Intrinsic::Fetch(*op, *ordering, *ty),
        Intrinsic::Fence => Intrinsic::Fence,
        Intrinsic::Spawn => Intrinsic::Spawn,
        Intrinsic::Wait => Intrinsic::Wait,
        Intrinsic::Wake => Intrinsic::Wake,
        Intrinsic::SystemCall(call) => {
            Intrinsic::SystemCall(SystemCall::new(slice(call.name().to_vec())))
        }
        Intrinsic::RemapPages => Intrinsic::RemapPages,
    }
}

pub(crate) fn rvalue(rvalue: &Rvalue<'_>) -> Rvalue<'static> {
    match rvalue {
        Rvalue::Operand(operand) => Rvalue::Operand(*operand),
        Rvalue::Unary(op, ty, operand) => Rvalue::Unary(*op, *ty, *operand),
        Rvalue::Binary(op, ty, left, right) => Rvalue::Binary(*op, *ty, *left, *right),
        Rvalue::MulAdd(mode, ty, first, second, third) => {
            Rvalue::MulAdd(*mode, *ty, *first, *second, *third)
        }
        Rvalue::Cast(from, to, operand) => Rvalue::Cast(*from, *to, *operand),
        Rvalue::TruncatingCast(from, to, operand) => Rvalue::TruncatingCast(*from, *to, *operand),
        Rvalue::SaturatingCast(from, to, operand) => Rvalue::SaturatingCast(*from, *to, *operand),
        Rvalue::BitCast(from, to, operand) => Rvalue::BitCast(*from, *to, *operand),
        Rvalue::RoundingCast(mode, from, to, operand) => {
            Rvalue::RoundingCast(*mode, *from, *to, *operand)
        }
        Rvalue::ChooseBits(format, operand) => Rvalue::ChooseBits(*format, *operand),
        Rvalue::Construct(ty, variant, fields) => Rvalue::Construct(*ty, *variant, copies(fields)),
        Rvalue::Extract(operand, variant, field) => Rvalue::Extract(*operand, *variant, *field),
        Rvalue::VariantOf(operand) => Rvalue::VariantOf(*operand),
        Rvalue::Load(from) => Rvalue::Load(place(from)),
        Rvalue::AddressOf(of) => Rvalue::AddressOf(place(of)),
        Rvalue::VariantAt(at) => Rvalue::VariantAt(place(at)),
        Rvalue::SizeOf(ty) => Rvalue::SizeOf(*ty),
        Rvalue::AlignOf(ty) => Rvalue::AlignOf(*ty),
        Rvalue::SizeFrom(argument) => Rvalue::SizeFrom(*argument),
        Rvalue::AlignFrom(argument) => Rvalue::AlignFrom(*argument),
        Rvalue::ConstValue(index) => Rvalue::ConstValue(*index),
        Rvalue::IsSame(one, other) => Rvalue::IsSame(*one, *other),
        Rvalue::FunctionPointer(function) => Rvalue::FunctionPointer(function_ref(function)),
        Rvalue::CFunctionPointer(id) => Rvalue::CFunctionPointer(*id),
        Rvalue::TablePointer(index) => Rvalue::TablePointer(*index),
        Rvalue::StaticPointer(id) => Rvalue::StaticPointer(*id),
        Rvalue::ThreadLocalPointer(id) => Rvalue::ThreadLocalPointer(*id),
        Rvalue::Intrinsic(called, arguments) => {
            Rvalue::Intrinsic(intrinsic(called), copies(arguments))
        }
    }
}

pub(crate) fn vector_op(op: &VectorOp<'_>) -> VectorOp<'static> {
    match op {
        VectorOp::EachLane(value) => VectorOp::EachLane(rvalue(value)),
        VectorOp::AllOnesIf(value) => VectorOp::AllOnesIf(rvalue(value)),
        VectorOp::LaneIndices => VectorOp::LaneIndices,
        VectorOp::Select(mask, on_true, on_false) => VectorOp::Select(*mask, *on_true, *on_false),
        VectorOp::Fold(op, start, vector) => VectorOp::Fold(*op, *start, *vector),
        VectorOp::GetLane(vector, index) => VectorOp::GetLane(*vector, *index),
        VectorOp::SetLane(vector, index, value) => VectorOp::SetLane(*vector, *index, *value),
        VectorOp::Shuffle(first, second, indices) => {
            VectorOp::Shuffle(*first, *second, copies(indices))
        }
        VectorOp::ShuffleBy(first, second, indices) => {
            VectorOp::ShuffleBy(*first, *second, *indices)
        }
        VectorOp::Swizzle(block, table, indices) => VectorOp::Swizzle(*block, *table, *indices),
        VectorOp::ToBools(mask) => VectorOp::ToBools(*mask),
        VectorOp::ToBitmask(vector) => VectorOp::ToBitmask(*vector),
        VectorOp::FromArray(array) => VectorOp::FromArray(*array),
        VectorOp::ToArray(vector) => VectorOp::ToArray(*vector),
        VectorOp::Reinterpret(vector) => VectorOp::Reinterpret(*vector),
        VectorOp::MaskedLoad(mask, pointer, otherwise) => {
            VectorOp::MaskedLoad(*mask, *pointer, *otherwise)
        }
        VectorOp::Gather(mask, pointers, otherwise) => {
            VectorOp::Gather(*mask, *pointers, *otherwise)
        }
        VectorOp::MaskedStore(mask, pointer, vector) => {
            VectorOp::MaskedStore(*mask, *pointer, *vector)
        }
        VectorOp::Scatter(mask, pointers, vector) => VectorOp::Scatter(*mask, *pointers, *vector),
        VectorOp::Sha256Rounds(state, words) => VectorOp::Sha256Rounds(*state, *words),
        VectorOp::Sha256Schedule(words) => VectorOp::Sha256Schedule(*words),
    }
}

pub(crate) fn arm(arm: &Arm<'_>) -> Arm<'static> {
    Arm {
        keys: copies(&arm.keys),
        body: body(&arm.body),
    }
}

pub(crate) fn body(body: &Body<'_>) -> Body<'static> {
    Body::new(slice(body.as_slice().iter().map(statement).collect()))
}

pub(crate) fn statement(statement: &Statement<'_>) -> Statement<'static> {
    match statement {
        Statement::Assign(local, value) => Statement::Assign(*local, rvalue(value)),
        Statement::Store(to, value) => Statement::Store(place(to), *value),
        Statement::Vector(local, op) => Statement::Vector(*local, vector_op(op)),
        Statement::Bulk(local, op, arguments) => Statement::Bulk(*local, *op, copies(arguments)),
        Statement::Call(local, function, arguments) => {
            Statement::Call(*local, function_ref(function), copies(arguments))
        }
        Statement::ReadConstant(local, witness, id, index) => {
            Statement::ReadConstant(*local, *witness, *id, *index)
        }
        Statement::WithStorage(local, ty, inner) => Statement::WithStorage(*local, *ty, body(inner)),
        Statement::WithWitness(table, id, terms, variables, inner) => Statement::WithWitness(
            *table,
            *id,
            mapped(terms, term),
            copies(variables),
            body(inner),
        ),
        Statement::Cond(test, on_true, on_false) => {
            Statement::Cond(*test, body(on_true), body(on_false))
        }
        Statement::Switch(test, arms, otherwise) => {
            Statement::Switch(*test, mapped(arms, arm), body(otherwise))
        }
        Statement::Block(inner) => Statement::Block(body(inner)),
        Statement::Loop(inner) => Statement::Loop(body(inner)),
        Statement::Exit(depth) => Statement::Exit(*depth),
        Statement::Return(value) => Statement::Return(*value),
        Statement::Label(label) => Statement::Label(*label),
        Statement::Abort(kind) => Statement::Abort(*kind),
        Statement::Unreachable => Statement::Unreachable,
    }
}

pub(crate) fn constants(constants: &Constants<'_>) -> Constants<'static> {
    match constants.source() {
        Source::Bytes(bytes) => Constants::from_bytes(slice(bytes.to_vec())),
        Source::Counted(fields) => {
            Constants::counted(slice(fields.iter().map(constant).collect()))
        }
    }
}

pub(crate) fn constant(value: &Constant<'_>) -> Constant<'static> {
    match value {
        Constant::Scalar(ty, bits) => Constant::Scalar(*ty, *bits),
        Constant::Aggregate(ty, variant, fields) => {
            Constant::Aggregate(*ty, *variant, constants(fields))
        }
        Constant::Function(id, arguments) => Constant::Function(*id, copies(arguments)),
        Constant::Table(witness) => Constant::Table(*witness),
        Constant::Static(id, offset) => Constant::Static(*id, *offset),
        Constant::Repeat(ty, count, element) => {
            let element = Box::leak(Box::new(constant(&element.get())));
            Constant::Repeat(*ty, *count, Repeated::new(element))
        }
    }
}

pub(crate) fn generics(generics: &Generics<'_>) -> Generics<'static> {
    Generics {
        parameter_count: generics.parameter_count,
        terms: mapped(&generics.terms, term),
    }
}

pub(crate) fn entry(entry: &Entry<'_>) -> Entry<'static> {
    match entry {
        Entry::Start => Entry::Start,
        Entry::Resume(tag, local, labels) => Entry::Resume(place(tag), *local, *labels),
    }
}

pub(crate) fn function(function: &Function<'_>) -> Function<'static> {
    Function {
        generics: generics(&function.generics),
        parameters: copies(&function.parameters),
        result: function.result,
        variables: copies(&function.variables),
        entry: entry(&function.entry),
        body: body(&function.body),
    }
}

pub(crate) fn repr(repr: &Repr<'_>) -> Repr<'static> {
    Repr {
        orders: mapped(&repr.orders, copies),
        discriminants: copies(&repr.discriminants),
        tag: repr.tag,
        align: repr.align,
        valid: repr.valid,
    }
}

pub(crate) fn type_definition(definition: &TypeDefinition<'_>) -> TypeDefinition<'static> {
    TypeDefinition {
        generics: generics(&definition.generics),
        variants: mapped(&definition.variants, copies),
        repr: repr(&definition.repr),
        hides_niche: definition.hides_niche,
    }
}

pub(crate) fn method(method: &Method<'_>) -> Method<'static> {
    Method {
        function: method.function,
        arguments: copies(&method.arguments),
    }
}

pub(crate) fn implementation(declaration: &Impl<'_>) -> Impl<'static> {
    Impl {
        trait_id: declaration.trait_id,
        generics: generics(&declaration.generics),
        parts: copies(&declaration.parts),
        constants: copies(&declaration.constants),
        methods: mapped(&declaration.methods, method),
    }
}

pub(crate) fn thread_local(declaration: &ThreadLocal<'_>) -> ThreadLocal<'static> {
    ThreadLocal {
        terms: mapped(&declaration.terms, term),
        ty: declaration.ty,
    }
}

pub(crate) fn static_item(declaration: &Static<'_>) -> Static<'static> {
    Static {
        id: declaration.id,
        terms: mapped(&declaration.terms, term),
        ty: declaration.ty,
        initial: constant(&declaration.initial),
        writable: declaration.writable,
    }
}

pub(crate) fn declaration(declaration: &Declaration<'_>) -> Declaration<'static> {
    match declaration {
        Declaration::Type(definition) => Declaration::Type(type_definition(definition)),
        Declaration::Impl(inner) => Declaration::Impl(implementation(inner)),
        Declaration::ThreadLocal(inner) => Declaration::ThreadLocal(thread_local(inner)),
        Declaration::Static(inner) => Declaration::Static(static_item(inner)),
    }
}
