// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::composite::{array_layout, lay_out_variants, simd_layout, Field};
use crate::concrete::Concrete;
use crate::environment::Environment;
use crate::error::Error;
use crate::interner::{Interner, Node};
use crate::item::ItemMap;
use crate::layout::{Layout, NO_NICHE};
use crate::shape::Shape;
use crate::unused::unused_terms;
use base::ItemId;
use mir::{Declaration, Element, Generics, List, Term, TermIndex, Ty};
use std::collections::{HashMap, HashSet};

pub struct Types<'a> {
    items: &'a ItemMap,
    nodes: Interner,
    memo: HashMap<Concrete, Entry>,
    started: HashSet<Concrete>,
}

struct Entry {
    layout: Layout,
    height: u64,
    shape: Option<Shape>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View {
    Scalar(Ty),
    Array(Concrete, u64),
    Simd(Concrete, u64),
    MaybeUninit(Concrete),
    Instance(ItemId),
    Const(u64),
    Witness(ItemId),
}

impl<'a> Types<'a> {
    pub fn new(items: &'a ItemMap) -> Self {
        Types {
            items,
            nodes: Interner::new(),
            memo: HashMap::new(),
            started: HashSet::new(),
        }
    }

    pub fn declaration(&self, id: ItemId) -> Option<Declaration<'a>> {
        Some(self.items.find(id)?.declaration())
    }

    pub fn owns(&self, handle: Concrete) -> bool {
        self.nodes.knows(handle)
    }

    pub fn owns_all(&self, handles: &[Concrete]) -> bool {
        for handle in handles {
            if !self.owns(*handle) {
                return false;
            }
        }
        true
    }

    pub fn view(&self, handle: Concrete) -> View {
        match self.try_view(handle) {
            Some(view) => view,
            None => unreachable!(),
        }
    }

    pub fn try_view(&self, handle: Concrete) -> Option<View> {
        if let Some(scalar) = handle.as_scalar() {
            return Some(View::Scalar(scalar));
        }
        match self.nodes.get(handle)? {
            Node::Array(element, length) => Some(View::Array(*element, *length)),
            Node::Simd(lane, count) => Some(View::Simd(*lane, *count)),
            Node::MaybeUninit(inner) => Some(View::MaybeUninit(*inner)),
            Node::Instance(id, _) => Some(View::Instance(*id)),
            Node::Const(number) => Some(View::Const(*number)),
            Node::Witness(id, _) => Some(View::Witness(*id)),
        }
    }

    pub fn argument_count(&self, witness: Concrete) -> Result<usize, Error> {
        match self.nodes.as_witness(witness) {
            Ok(found) => Ok(found.1.len()),
            Err(error) => Err(error),
        }
    }

    pub fn argument(&self, witness: Concrete, index: u32) -> Result<Concrete, Error> {
        match self.nodes.as_witness(witness) {
            Ok(found) => match found.1.get(index as usize) {
                Some(argument) => Ok(*argument),
                None => Err(Error::Malformed),
            },
            Err(error) => Err(error),
        }
    }

    pub fn arguments_of(&self, handle: Concrete) -> Vec<Concrete> {
        self.nodes.arguments_of(handle)
    }

    pub fn array(&mut self, element: Concrete, length: u64) -> Concrete {
        self.nodes.handle(Node::Array(element, length))
    }

    pub fn simd(&mut self, lane: Concrete, count: u64) -> Concrete {
        self.nodes.handle(Node::Simd(lane, count))
    }

    pub fn instantiate(
        &mut self,
        generics: &Generics<'_>,
        arguments: &[Concrete],
    ) -> Result<Environment, Error> {
        let depth = self.max_type_depth();
        self.instantiate_within(generics, arguments, depth, &[])
    }

    pub fn part(&mut self, witness: Concrete, index: u32) -> Result<Concrete, Error> {
        let depth = self.max_type_depth();
        self.part_within(witness, index, depth)
    }

    pub fn method(
        &mut self,
        witness: Concrete,
        trait_id: ItemId,
        index: u32,
    ) -> Result<(ItemId, Vec<Concrete>), Error> {
        let (id, arguments) = self.nodes.as_witness(witness)?;
        let arguments = arguments.to_vec();
        let items = self.items;
        let Some(found) = items.find(id) else {
            return Err(Error::Missing(id));
        };
        let declaration = found.as_impl()?;
        let Some(method) = nth(&declaration.methods, index) else {
            return Err(Error::Malformed);
        };
        if declaration.trait_id != trait_id {
            return Err(Error::Malformed);
        }

        let environment = self.instantiate(&declaration.generics, &arguments)?;
        let mut values = Vec::with_capacity(method.arguments.len());
        for index in method.arguments.copy() {
            values.push(environment.lookup(index)?);
        }
        Ok((method.function, values))
    }

    pub fn layout(&mut self, ty: Concrete) -> Result<Layout, Error> {
        let depth = self.max_type_depth() as u64 + 1;
        match self.measure(ty, depth) {
            Ok(measured) => Ok(measured.0),
            Err(error) => Err(error),
        }
    }

    #[inline]
    pub fn try_shape(&self, ty: Concrete) -> Option<&Shape> {
        self.memo.get(&ty)?.shape.as_ref()
    }

    #[inline]
    pub fn kept_shape(&self, ty: Concrete) -> &Shape {
        self.try_shape(ty).unwrap()
    }

    #[inline]
    pub fn show(&self) {
        let _ = &self.nodes;
    }

    fn max_type_depth(&self) -> u32 {
        self.items.limits().max_type_depth()
    }

    fn instantiate_within(
        &mut self,
        generics: &Generics<'_>,
        arguments: &[Concrete],
        depth: u32,
        skipped: &[bool],
    ) -> Result<Environment, Error> {
        if arguments.len() != generics.parameter_count as usize {
            return Err(Error::Malformed);
        }
        let capacity = arguments.len().saturating_add(generics.terms.len());
        let mut environment = Environment::with_capacity(capacity);
        for argument in arguments {
            environment.push(Ok(*argument));
        }

        for term in generics.terms.copy() {
            if is_marked(skipped, environment.len()) {
                environment.push(Err(Error::Open));
                continue;
            }
            let value = match term {
                Term::Part(witness, index) => match environment.lookup(witness) {
                    Ok(found) => self.part_within(found, index, depth),
                    Err(error) => Err(error),
                },
                _ => self.build(&environment, &term),
            };
            environment.push(value);
        }
        Ok(environment)
    }

    fn part_within(&mut self, witness: Concrete, index: u32, depth: u32) -> Result<Concrete, Error> {
        if depth == 0 {
            return Err(Error::TooDeep);
        }
        let (id, arguments) = self.nodes.as_witness(witness)?;
        let arguments = arguments.to_vec();
        let items = self.items;
        let Some(found) = items.find(id) else {
            return Err(Error::Missing(id));
        };
        let declaration = found.as_impl()?;
        let Some(term) = nth(&declaration.parts, index) else {
            return Err(Error::Malformed);
        };

        let skipped = unused_terms(&declaration.generics, term);
        let environment =
            self.instantiate_within(&declaration.generics, &arguments, depth - 1, &skipped)?;
        environment.lookup(term)
    }

    fn build(&mut self, earlier: &Environment, term: &Term<'_>) -> Result<Concrete, Error> {
        let node = match term {
            Term::Type(ty) => return earlier.resolve(*ty),
            Term::FixedArray(element, length) => Node::Array(earlier.resolve(*element)?, *length),
            Term::FixedSimd(lane, count) => Node::Simd(earlier.resolve(*lane)?, *count as u64),
            Term::MaybeUninit(inner) => Node::MaybeUninit(earlier.resolve(*inner)?),
            Term::Const(number) => Node::Const(*number),
            Term::Array(element, length) => Node::Array(
                earlier.lookup(*element)?,
                self.nodes.as_const(earlier.lookup(*length)?)?,
            ),
            Term::Simd(lane, count) => Node::Simd(
                earlier.lookup(*lane)?,
                self.nodes.as_const(earlier.lookup(*count)?)?,
            ),
            Term::Named(id, indices) => Node::Instance(*id, lookup_all(earlier, indices)?),
            Term::Impl(id, indices) => Node::Witness(*id, lookup_all(earlier, indices)?),
            Term::Apply(witness, indices) => {
                let (id, first) = self.nodes.as_witness(earlier.lookup(*witness)?)?;
                let mut arguments = first.to_vec();
                arguments.extend(lookup_all(earlier, indices)?);
                Node::Witness(id, arguments)
            }
            Term::Part(..) => return Err(Error::Open),
        };
        Ok(self.nodes.handle(node))
    }

    fn measure(&mut self, ty: Concrete, depth: u64) -> Result<(Layout, u64), Error> {
        if depth == 0 {
            return Err(Error::TooDeep);
        }
        if let Some(scalar) = ty.as_scalar() {
            return Ok((Layout::scalar(scalar), 1));
        }
        if let Some(entry) = self.memo.get(&ty) {
            if entry.height > depth {
                return Err(Error::TooDeep);
            }
            return Ok((entry.layout, entry.height));
        }

        if !self.started.insert(ty) {
            return Err(Error::TooDeep);
        }
        let outcome = self.work_out(ty, depth);
        self.started.remove(&ty);

        let entry = outcome?;
        let measured = (entry.layout, entry.height);
        self.memo.insert(ty, entry);
        Ok(measured)
    }

    fn work_out(&mut self, ty: Concrete, depth: u64) -> Result<Entry, Error> {
        let Some(node) = self.nodes.get(ty) else {
            return Err(Error::Malformed);
        };
        match node.clone() {
            Node::Array(element, count) => {
                let (each, height) = self.measure(element, depth - 1)?;
                Ok(Entry {
                    layout: array_layout(each, count)?,
                    height: height + 1,
                    shape: Some(Shape::of_elements(element, each.size, count)),
                })
            }
            Node::Simd(lane, count) => {
                if !makes_vector(lane, count) {
                    return Err(Error::Malformed);
                }
                let (each, height) = self.measure(lane, depth - 1)?;
                Ok(Entry {
                    layout: simd_layout(each, count)?,
                    height: height + 1,
                    shape: Some(Shape::of_elements(lane, each.size, count)),
                })
            }
            Node::MaybeUninit(inner) => {
                let (held, height) = self.measure(inner, depth - 1)?;
                Ok(Entry {
                    layout: Layout {
                        niche: NO_NICHE,
                        inhabited: true,
                        ..held
                    },
                    height: height + 1,
                    shape: None,
                })
            }
            Node::Instance(id, arguments) => self.instance(id, &arguments, depth),
            Node::Const(_) | Node::Witness(..) => Err(Error::Malformed),
        }
    }

    fn instance(&mut self, id: ItemId, arguments: &[Concrete], depth: u64) -> Result<Entry, Error> {
        let items = self.items;
        let Some(found) = items.find(id) else {
            return Err(Error::Missing(id));
        };
        let definition = found.as_type()?;
        let environment = self.instantiate(&definition.generics, arguments)?;

        let mut height = 0;
        let mut variants = Vec::with_capacity(definition.variants.len());
        for types in definition.variants.copy() {
            let mut fields = Vec::with_capacity(types.len());
            for ty in types {
                let ty = environment.resolve(ty)?;
                let (layout, inner) = self.measure(ty, depth - 1)?;
                height = height.max(inner);
                fields.push(Field {
                    ty,
                    layout,
                    offset: 0,
                });
            }
            variants.push(fields);
        }

        let (layout, shape) = lay_out_variants(&definition, variants)?;
        Ok(Entry {
            layout,
            height: height + 1,
            shape: Some(shape),
        })
    }
}

fn makes_vector(lane: Concrete, count: u64) -> bool {
    match lane.as_scalar() {
        Some(Ty::Unit) | None => false,
        Some(_) => count.is_power_of_two(),
    }
}

fn is_marked(marks: &[bool], index: TermIndex) -> bool {
    (index as usize) < marks.len() && marks[index as usize]
}

fn lookup_all(
    environment: &Environment,
    indices: &List<'_, TermIndex>,
) -> Result<Vec<Concrete>, Error> {
    let mut values = Vec::with_capacity(indices.len());
    for index in indices.copy() {
        values.push(environment.lookup(index)?);
    }
    Ok(values)
}

fn nth<'a, T: Element<'a>>(list: &List<'a, T>, index: u32) -> Option<T> {
    let mut rest = list.copy();
    for _skipped in 0..index {
        rest.next();
    }
    rest.next()
}
