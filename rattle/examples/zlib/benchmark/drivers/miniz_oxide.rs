// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

// The functions of codec.h, for a library that has no interface to C.
use miniz_oxide::deflate::core::{compress, CompressorOxide, TDEFLFlush, TDEFLStatus};
use miniz_oxide::inflate::core::inflate_flags::*;
use miniz_oxide::inflate::core::{decompress, DecompressorOxide};
use miniz_oxide::inflate::TINFLStatus;
use miniz_oxide::DataFormat;
use std::alloc::{GlobalAlloc, Layout};
use std::cell::RefCell;
use std::slice::{from_raw_parts, from_raw_parts_mut};

// main.c initializes and reuses the codec on the same thread
thread_local! {
    static COMPRESSOR: RefCell<Option<Box<CompressorOxide>>> = const { RefCell::new(None) };
    static DECOMPRESSOR: RefCell<Option<(Box<DecompressorOxide>, u32)>> = const { RefCell::new(None) };
}

extern "C" {
    fn allocate(size: usize) -> *mut u8;
}

struct Allocate;

unsafe impl GlobalAlloc for Allocate {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        allocate(layout.size())
    }

    unsafe fn dealloc(&self, _: *mut u8, _: Layout) {}
}

#[global_allocator]
static ALLOCATOR: Allocate = Allocate;

#[no_mangle]
extern "C" fn start_compressing(is_zlib: bool, level: i32) {
    let format = if is_zlib { DataFormat::Zlib } else { DataFormat::Raw };
    let mut compressor = Box::<CompressorOxide>::default();
    compressor.set_format_and_level(format, level as u8);
    COMPRESSOR.set(Some(compressor));
}

#[no_mangle]
extern "C" fn start_decompressing(is_zlib: bool) {
    let mut flags = TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
    if is_zlib {
        flags |= TINFL_FLAG_PARSE_ZLIB_HEADER;
    }
    DECOMPRESSOR.set(Some((Box::default(), flags)));
}

#[no_mangle]
unsafe extern "C" fn compress_buffer(input: *const u8, length: usize, output: *mut u8, room: usize) -> usize {
    let (input, output) = (from_raw_parts(input, length), from_raw_parts_mut(output, room));
    COMPRESSOR.with_borrow_mut(|state| {
        let compressor = state.as_mut().expect("call start_compressing first");
        compressor.reset();
        let (status, _, written) = compress(compressor, input, output, TDEFLFlush::Finish);
        assert!(status == TDEFLStatus::Done);
        written
    })
}

#[no_mangle]
unsafe extern "C" fn decompress_buffer(input: *const u8, length: usize, output: *mut u8, room: usize) -> usize {
    let (input, output) = (from_raw_parts(input, length), from_raw_parts_mut(output, room));
    DECOMPRESSOR.with_borrow_mut(|state| {
        let (decompressor, flags) = state.as_mut().expect("call start_decompressing first");
        decompressor.init();
        let (status, _, written) = decompress(decompressor, input, output, 0, *flags);
        assert!(status == TINFLStatus::Done);
        written
    })
}
