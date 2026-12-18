// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::body::Body;
use crate::item::{Declaration, Entry, Function};
use crate::leak;

#[derive(Clone, Debug)]
pub struct PackedFunction {
    function: Function<'static>,
}

impl PackedFunction {
    pub fn new(function: &Function<'_>) -> Self {
        PackedFunction {
            function: leak::function(function),
        }
    }

    pub fn restarted(function: &Function<'_>, body: &Body<'_>) -> Self {
        PackedFunction {
            function: Function {
                generics: leak::generics(&function.generics),
                parameters: leak::copies(&function.parameters),
                result: function.result,
                variables: leak::copies(&function.variables),
                entry: Entry::Start,
                body: leak::body(body),
            },
        }
    }

    pub fn get(&self) -> Function<'_> {
        self.function.clone()
    }

    pub fn is_same(&self, other: &Self) -> bool {
        crate::same(&self.function, &other.function)
    }
}

#[derive(Clone, Debug)]
pub struct PackedDeclaration {
    declaration: Declaration<'static>,
}

impl PackedDeclaration {
    pub fn new(declaration: &Declaration<'_>) -> Self {
        PackedDeclaration {
            declaration: leak::declaration(declaration),
        }
    }

    pub fn get(&self) -> Declaration<'_> {
        self.declaration.clone()
    }

    pub fn is_same(&self, other: &Self) -> bool {
        crate::same(&self.declaration, &other.declaration)
    }
}
