// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::error::Error;
use base::ItemId;
use limits::CompilationConfig;
use mir::{Declaration, Impl, PackedDeclaration, TypeDefinition};
use std::collections::HashMap;

#[derive(Debug)]
pub struct Item {
    pub(crate) id: ItemId,
    pub(crate) declaration: PackedDeclaration,
}

impl Item {
    pub fn new(id: ItemId, declaration: &Declaration<'_>) -> Self {
        Item::from_packed(id, PackedDeclaration::new(declaration))
    }

    pub fn from_packed(id: ItemId, declaration: PackedDeclaration) -> Self {
        Item { id, declaration }
    }

    pub fn declaration(&self) -> Declaration<'_> {
        self.declaration.get()
    }

    #[inline]
    pub(crate) fn as_type(&self) -> Result<TypeDefinition<'_>, Error> {
        match self.declaration() {
            Declaration::Type(definition) => Ok(definition),
            _ => Err(Error::Missing(self.id)),
        }
    }

    pub(crate) fn as_impl(&self) -> Result<Impl<'_>, Error> {
        match self.declaration() {
            Declaration::Impl(declaration) => Ok(declaration),
            _ => Err(Error::Missing(self.id)),
        }
    }

    pub fn is_same(&self, other: &Self) -> bool {
        self.id == other.id && self.declaration.is_same(&other.declaration)
    }
}

pub struct ItemMap {
    limits: CompilationConfig,
    items: Vec<Item>,
    positions: HashMap<ItemId, usize>,
}

impl ItemMap {
    pub fn new(limits: CompilationConfig) -> Self {
        ItemMap {
            limits,
            items: Vec::new(),
            positions: HashMap::new(),
        }
    }

    pub fn insert(&mut self, id: ItemId, declaration: &Declaration<'_>) {
        let item = Item::new(id, declaration);
        if let Some(position) = self.positions.get(&id) {
            self.items[*position] = item;
            return;
        }
        self.positions.insert(id, self.items.len());
        self.items.push(item);
    }

    pub fn limits(&self) -> CompilationConfig {
        self.limits
    }

    pub fn find(&self, id: ItemId) -> Option<&Item> {
        let position = *self.positions.get(&id)?;
        Some(&self.items[position])
    }
}
