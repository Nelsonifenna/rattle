// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::concrete::Concrete;
use crate::error::Error;
use crate::layout::{int_size, Layout, Niche, NO_NICHE};
use crate::shape::{Parts, Shape, Tag, Variant};
use limits::MAX_TYPE_BYTES;
use mir::{Element, IntTy, Repr, Ty, TypeDefinition};

#[derive(Clone, Copy, Debug)]
pub(crate) struct Field {
    pub(crate) ty: Concrete,
    pub(crate) layout: Layout,
    pub(crate) offset: u64,
}

struct Case {
    fields: Vec<Field>,
    order: Vec<u32>,
    discriminant: i64,
    inhabited: bool,
}

pub(crate) fn array_layout(element: Layout, count: u64) -> Result<Layout, Error> {
    if count == 0 {
        return Ok(Layout {
            size: 0,
            align: element.align,
            niche: NO_NICHE,
            inhabited: true,
        });
    }
    let Some(size) = count.checked_mul(element.size) else {
        return Err(Error::TooLarge);
    };
    if size > MAX_TYPE_BYTES {
        return Err(Error::TooLarge);
    }
    Ok(Layout { size, ..element })
}

pub(crate) fn simd_layout(lane: Layout, count: u64) -> Result<Layout, Error> {
    let array = array_layout(lane, count)?;
    Ok(Layout {
        align: array.size.next_power_of_two().min(64),
        ..array
    })
}

pub(crate) fn lay_out_variants(
    definition: &TypeDefinition<'_>,
    unplaced: Vec<Vec<Field>>,
) -> Result<(Layout, Shape), Error> {
    let repr = &definition.repr;
    if !repr.align.is_power_of_two() {
        return Err(Error::BadRepr);
    }
    let mut cases = prepare(repr, unplaced)?;

    let (plain, shape) = match (repr.tag, cases.len()) {
        (_, 0) => absent(repr),
        (None, 1) => sole(repr, &mut cases)?,
        (None, 2) => match in_niche(repr, &mut cases)? {
            Some(found) => found,
            None => in_front(repr, &mut cases)?,
        },
        _ => in_front(repr, &mut cases)?,
    };

    let Some(gap) = restrict(&cases, plain, repr.valid) else {
        return Err(Error::BadRepr);
    };
    let niche = if definition.hides_niche { NO_NICHE } else { gap };
    Ok((Layout { niche, ..plain }, shape))
}

fn prepare(repr: &Repr<'_>, unplaced: Vec<Vec<Field>>) -> Result<Vec<Case>, Error> {
    let mut orders = repr.orders.copy();
    let mut given = repr.discriminants.copy();
    let mut cases = Vec::with_capacity(unplaced.len());
    for (index, fields) in unplaced.into_iter().enumerate() {
        let order: Vec<u32> = match orders.next() {
            Some(numbers) => numbers.collect(),
            None => Vec::new(),
        };
        if !is_order(fields.len(), &order) {
            return Err(Error::BadRepr);
        }
        let discriminant = match given.next() {
            Some(discriminant) => discriminant,
            None => index as i64,
        };
        let inhabited = fields.iter().all(|field| field.layout.inhabited);
        cases.push(Case {
            fields,
            order,
            discriminant,
            inhabited,
        });
    }
    Ok(cases)
}

fn is_order(count: usize, order: &[u32]) -> bool {
    if order.is_empty() {
        return true;
    }
    if order.len() != count {
        return false;
    }
    let mut seen = vec![false; count];
    for number in order {
        let number = *number as usize;
        if number >= count || seen[number] {
            return false;
        }
        seen[number] = true;
    }
    true
}

fn round_up(number: u64, align: u64) -> Option<u64> {
    let excess = number % align;
    if excess == 0 {
        return Some(number);
    }
    number.checked_add(align - excess)
}

fn place(case: &mut Case, start: u64) -> Result<u64, Error> {
    let mut end = start;
    for position in 0..case.fields.len() {
        let number = if position < case.order.len() {
            case.order[position] as usize
        } else {
            position
        };
        let layout = case.fields[number].layout;
        let Some(offset) = round_up(end, layout.align) else {
            return Err(Error::TooLarge);
        };
        let Some(next) = offset.checked_add(layout.size) else {
            return Err(Error::TooLarge);
        };
        case.fields[number].offset = offset;
        end = next;
    }
    Ok(end)
}

fn largest_align(cases: &[Case], least: u64) -> u64 {
    let mut align = least.max(1);
    for case in cases {
        for field in &case.fields {
            align = align.max(field.layout.align);
        }
    }
    align
}

fn padded(end: u64, align: u64) -> Result<u64, Error> {
    match round_up(end, align) {
        Some(size) if size <= MAX_TYPE_BYTES => Ok(size),
        _ => Err(Error::TooLarge),
    }
}

fn first_niche(fields: &[Field]) -> Niche {
    for field in fields {
        let inner = field.layout.niche;
        if inner.count > 0 {
            return Niche {
                offset: field.offset + inner.offset,
                ..inner
            };
        }
    }
    NO_NICHE
}

fn variant_of(case: &Case, tag: Option<u64>) -> Variant {
    Variant {
        fields: case
            .fields
            .iter()
            .map(|field| (field.offset, field.ty))
            .collect(),
        tag,
    }
}

fn absent(repr: &Repr<'_>) -> (Layout, Shape) {
    let layout = Layout {
        size: 0,
        align: repr.align,
        niche: NO_NICHE,
        inhabited: false,
    };
    let shape = Shape {
        tag: Tag::new(0, 0),
        untagged: None,
        parts: Parts::Variants(Vec::new()),
    };
    (layout, shape)
}

fn sole(repr: &Repr<'_>, cases: &mut [Case]) -> Result<(Layout, Shape), Error> {
    let end = place(&mut cases[0], 0)?;
    let align = largest_align(cases, repr.align);
    let size = padded(end, align)?;
    let case = &cases[0];

    let takes_no_room = case
        .fields
        .iter()
        .all(|field| field.layout.size == 0 && field.layout.align == 1);
    let is_absent = !case.inhabited && takes_no_room;
    let layout = Layout {
        size,
        align,
        niche: first_niche(&case.fields),
        inhabited: case.inhabited,
    };
    let shape = Shape {
        tag: Tag::new(0, 0),
        untagged: if is_absent { None } else { Some(0) },
        parts: Parts::Variants(vec![variant_of(case, None)]),
    };
    Ok((layout, shape))
}

fn in_niche(repr: &Repr<'_>, cases: &mut [Case]) -> Result<Option<(Layout, Shape)>, Error> {
    let host = if cases[0].fields.is_empty() && !cases[1].fields.is_empty() {
        1
    } else if cases[1].fields.is_empty() && !cases[0].fields.is_empty() {
        0
    } else {
        return Ok(None);
    };

    let end = place(&mut cases[host], 0)?;
    let gap = first_niche(&cases[host].fields);
    if !cases[host].inhabited || gap.count == 0 {
        return Ok(None);
    }
    let align = largest_align(cases, repr.align);
    let size = padded(end, align)?;

    let left = gap.count - 1;
    let niche = if left == 0 {
        NO_NICHE
    } else {
        Niche {
            first: gap.first.wrapping_add(1) & mask(gap.size),
            count: left,
            ..gap
        }
    };
    let layout = Layout {
        size,
        align,
        niche,
        inhabited: true,
    };

    let mut variants = Vec::with_capacity(2);
    for (index, case) in cases.iter().enumerate() {
        let tag = if index == host { None } else { Some(gap.first) };
        variants.push(variant_of(case, tag));
    }
    let shape = Shape {
        tag: Tag::new(gap.offset, gap.size),
        untagged: Some(host as u32),
        parts: Parts::Variants(variants),
    };
    Ok(Some((layout, shape)))
}

fn in_front(repr: &Repr<'_>, cases: &mut [Case]) -> Result<(Layout, Shape), Error> {
    let size = tag_size(repr.tag, cases)?;
    let mut end = size;
    for case in cases.iter_mut() {
        end = end.max(place(case, size)?);
    }
    let align = largest_align(cases, repr.align.max(size));
    let total = padded(end, align)?;

    let mut used = Vec::with_capacity(cases.len());
    let mut variants = Vec::with_capacity(cases.len());
    let mut inhabited = false;
    for case in cases.iter() {
        let number = (case.discriminant as u64) & mask(size);
        if used.contains(&number) {
            return Err(Error::BadRepr);
        }
        used.push(number);
        inhabited |= case.inhabited;
        let tag = if case.inhabited { Some(number) } else { None };
        variants.push(variant_of(case, tag));
    }

    let layout = Layout {
        size: total,
        align,
        niche: spare_tags(repr, size, cases.len()),
        inhabited,
    };
    let shape = Shape {
        tag: Tag::new(0, size),
        untagged: None,
        parts: Parts::Variants(variants),
    };
    Ok((layout, shape))
}

fn tag_size(given: Option<IntTy>, cases: &[Case]) -> Result<u64, Error> {
    let mut below_zero: u64 = 0;
    let mut above_zero: u64 = 0;
    for case in cases {
        if case.discriminant < 0 {
            below_zero = below_zero.max(case.discriminant.unsigned_abs());
        } else {
            above_zero = above_zero.max(case.discriminant as u64);
        }
    }

    if let Some(int) = given {
        let size = int_size(int);
        if size > 8 || !fits_between(size, below_zero, above_zero) {
            return Err(Error::BadRepr);
        }
        return Ok(size);
    }

    let least = if cases.len() <= 0x100 {
        1
    } else if cases.len() <= 0x1_0000 {
        2
    } else {
        4
    };
    for size in [1, 2, 4, 8] {
        if size >= least && fits_between(size, below_zero, above_zero) {
            return Ok(size);
        }
    }
    Err(Error::BadRepr)
}

fn spare_tags(repr: &Repr<'_>, size: u64, used: usize) -> Niche {
    if repr.discriminants.len() > 0 {
        return NO_NICHE;
    }
    let left = modulus(size) - used as u128;
    if left == 0 {
        return NO_NICHE;
    }
    Niche {
        offset: 0,
        size,
        first: used as u64,
        count: left.min(u64::MAX as u128) as u64,
    }
}

fn modulus(size: u64) -> u128 {
    1u128 << (8 * size.min(8))
}

fn mask(size: u64) -> u64 {
    (modulus(size) - 1) as u64
}

fn fits_between(size: u64, below_zero: u64, above_zero: u64) -> bool {
    let count = modulus(size);
    if below_zero == 0 {
        return (above_zero as u128) < count;
    }
    below_zero as u128 <= count / 2 && (above_zero as u128) < count / 2
}

fn restrict(cases: &[Case], layout: Layout, valid: Option<(u64, u64)>) -> Option<Niche> {
    let Some((first, last)) = valid else {
        return Some(layout.niche);
    };
    if cases.len() != 1 || cases[0].fields.len() != 1 {
        return None;
    }
    let Some(Ty::Int(int)) = cases[0].fields[0].ty.as_scalar() else {
        return None;
    };
    let size = int_size(int);
    if size != layout.size || size > 8 || first > last {
        return None;
    }

    let count = modulus(size);
    if first as u128 >= count {
        return None;
    }
    let past = (last as u128 + 1).min(count);
    Some(Niche {
        offset: 0,
        size,
        first: (past % count) as u64,
        count: (count - (past - first as u128)) as u64,
    })
}
