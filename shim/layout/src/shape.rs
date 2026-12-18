// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::concrete::Concrete;

#[derive(Debug, PartialEq, Eq)]
pub struct Shape {
    pub(crate) tag: Tag,
    pub(crate) untagged: Option<u32>,
    pub(crate) parts: Parts,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Parts {
    Elements(Elements),
    Variants(Vec<Variant>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Elements {
    pub(crate) ty: Concrete,
    pub(crate) size: u64,
    pub(crate) count: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Variant {
    pub(crate) fields: Vec<(u64, Concrete)>,
    pub(crate) tag: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tag {
    offset: u64,
    size: u64,
}

impl Tag {
    #[inline]
    pub(crate) fn new(offset: u64, size: u64) -> Self {
        Tag { offset, size }
    }

    #[inline]
    pub fn offset(self) -> u64 {
        self.offset
    }

    #[inline]
    pub fn size(self) -> u64 {
        self.size
    }
}

impl Elements {
    #[inline]
    fn field(self, variant: u32, index: u64) -> Option<(u64, Concrete)> {
        if variant != 0 {
            return None;
        }
        if index >= self.count {
            return None;
        }
        let offset = index * self.size;
        Some((offset, self.ty))
    }
}

impl Shape {
    pub(crate) fn of_elements(ty: Concrete, size: u64, count: u64) -> Self {
        Shape {
            tag: Tag::new(0, 0),
            untagged: Some(0),
            parts: Parts::Elements(Elements { ty, size, count }),
        }
    }

    #[inline]
    pub fn variant_count(&self) -> u32 {
        match &self.parts {
            Parts::Elements(_) => 1,
            Parts::Variants(variants) => variants.len() as u32,
        }
    }

    pub fn has_elements(&self, size: u64, count: u64) -> bool {
        match &self.parts {
            Parts::Elements(elements) => elements.size == size && elements.count == count,
            Parts::Variants(_) => false,
        }
    }

    #[inline]
    pub fn field_count(&self, variant: u32) -> Option<u64> {
        match &self.parts {
            Parts::Elements(elements) => {
                if variant == 0 {
                    Some(elements.count)
                } else {
                    None
                }
            }
            Parts::Variants(variants) => Some(variants.get(variant as usize)?.fields.len() as u64),
        }
    }

    #[inline]
    pub fn offset(&self, variant: u32, index: u64) -> Option<u64> {
        Some(self.field(variant, index)?.0)
    }

    #[inline]
    pub fn field(&self, variant: u32, index: u64) -> Option<(u64, Concrete)> {
        match &self.parts {
            Parts::Elements(elements) => elements.field(variant, index),
            Parts::Variants(variants) => {
                let fields = &variants.get(variant as usize)?.fields;
                if index >= fields.len() as u64 {
                    return None;
                }
                Some(fields[index as usize])
            }
        }
    }

    #[inline]
    pub fn tag(&self) -> Tag {
        self.tag
    }

    #[inline]
    pub fn tag_of_variant(&self, variant: u32) -> Option<u64> {
        match &self.parts {
            Parts::Elements(_) => None,
            Parts::Variants(variants) => variants.get(variant as usize)?.tag,
        }
    }

    #[inline]
    pub fn untagged(&self) -> Option<u32> {
        self.untagged
    }

    pub fn variant_of_tag(&self, number: u64) -> Option<u32> {
        match &self.parts {
            Parts::Elements(_) => self.untagged,
            Parts::Variants(variants) => {
                for (index, variant) in variants.iter().enumerate() {
                    if variant.tag == Some(number) {
                        return Some(index as u32);
                    }
                }
                self.untagged
            }
        }
    }
}
