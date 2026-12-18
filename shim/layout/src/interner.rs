// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::concrete::{Concrete, FIRST_NODE};
use crate::error::Error;
use base::ItemId;
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Node {
    Array(Concrete, u64),
    Simd(Concrete, u64),
    MaybeUninit(Concrete),
    Instance(ItemId, Vec<Concrete>),
    Const(u64),
    Witness(ItemId, Vec<Concrete>),
}

#[derive(Debug)]
pub(crate) struct Interner {
    nodes: Vec<Node>,
    handles: HashMap<Node, Concrete>,
}

impl Interner {
    pub(crate) fn new() -> Self {
        Interner {
            nodes: Vec::new(),
            handles: HashMap::new(),
        }
    }

    pub(crate) fn handle(&mut self, node: Node) -> Concrete {
        if let Some(known) = self.handles.get(&node) {
            return *known;
        }
        let handle = Concrete {
            index: FIRST_NODE + self.nodes.len() as u32,
        };
        self.nodes.push(node.clone());
        self.handles.insert(node, handle);
        handle
    }

    pub(crate) fn knows(&self, handle: Concrete) -> bool {
        handle.is_scalar() || self.get(handle).is_some()
    }

    pub(crate) fn get(&self, handle: Concrete) -> Option<&Node> {
        if handle.is_scalar() {
            return None;
        }
        self.nodes.get((handle.index - FIRST_NODE) as usize)
    }

    pub(crate) fn as_const(&self, handle: Concrete) -> Result<u64, Error> {
        match self.get(handle) {
            Some(Node::Const(number)) => Ok(*number),
            _ => Err(Error::Malformed),
        }
    }

    pub(crate) fn as_witness(&self, handle: Concrete) -> Result<(ItemId, &[Concrete]), Error> {
        match self.get(handle) {
            Some(Node::Witness(id, arguments)) => Ok((*id, arguments)),
            _ => Err(Error::Malformed),
        }
    }

    pub(crate) fn arguments_of(&self, handle: Concrete) -> Vec<Concrete> {
        match self.get(handle) {
            Some(Node::Instance(_, arguments)) | Some(Node::Witness(_, arguments)) => {
                arguments.clone()
            }
            Some(Node::Array(inner, _))
            | Some(Node::Simd(inner, _))
            | Some(Node::MaybeUninit(inner)) => vec![*inner],
            Some(Node::Const(_)) | None => Vec::new(),
        }
    }
}
