use crate::compiler::{Compiler, GLOBAL_HEAP};
use crate::wasm::code::{Code, ValType, op};
use crate::wasm::module::FuncType;

const BLOCK_MASK: i32 = 0x1f_ffff;
const MOST_BYTES: i64 = 0x4000_0000;
const LAST_ADDRESS: i64 = 0xffff_0000;

fn wide(count: usize) -> Vec<ValType> {
    let mut types: Vec<ValType> = Vec::new();
    let mut index = 0;
    while index < count {
        types.push(ValType::I64);
        index += 1;
    }
    types
}

impl<'p> Compiler<'p> {
    fn helper(&mut self, name: &str, params: Vec<ValType>, results: Vec<ValType>) -> u32 {
        self.module
            .declare_function(name, &FuncType::new(params, results))
    }

    pub fn declare_runtime(&mut self) {
        self.runtime.map_pages = self.helper("rt.map_pages", wide(1), wide(1));
        self.runtime.unmap_pages = self.helper("rt.unmap_pages", wide(2), Vec::new());
        self.runtime.remap_pages = self.helper("rt.remap_pages", wide(3), wide(1));
        let mut three: Vec<ValType> = Vec::new();
        three.push(ValType::I32);
        three.push(ValType::I32);
        three.push(ValType::I32);
        let mut one: Vec<ValType> = Vec::new();
        one.push(ValType::I32);
        self.runtime.compare_bytes = self.helper("rt.compare_bytes", three, one);
        self.runtime.mul_high = self.helper("rt.mul_high", wide(2), wide(1));
        self.runtime.mul_wide = self.helper("rt.mul_wide", wide(4), wide(2));
        self.runtime.shl_wide = self.helper("rt.shl_wide", wide(3), wide(2));
        self.runtime.shr_wide = self.helper("rt.shr_wide", wide(3), wide(2));
        self.runtime.sar_wide = self.helper("rt.sar_wide", wide(3), wide(2));
        self.runtime.divide_wide = self.helper("rt.divide_wide", wide(4), wide(4));
        let mut status: Vec<ValType> = Vec::new();
        status.push(ValType::I32);
        self.runtime.start = self.helper("_start", Vec::new(), status);
    }

    pub fn define_runtime(&mut self, main: u32) {
        self.define_map_pages();
        self.define_unmap_pages();
        self.define_remap_pages();
        self.define_compare_bytes();
        self.define_mul_high();
        self.define_mul_wide();
        self.define_shifts();
        self.define_divide_wide();
        let mut code = Code::new();
        code.call(main + self.import_count);
        self.module.define_function(self.runtime.start, Vec::new(), code);
    }

    fn define_map_pages(&mut self) {
        let mut c = Code::new();
        let start = 1;
        let end = 2;
        let mut locals: Vec<ValType> = Vec::new();
        locals.push(ValType::I32);
        locals.push(ValType::I32);
        locals.push(ValType::I64);
        let last = 3;
        c.local_get(0);
        c.op(op::I64_EQZ);
        c.local_get(0);
        c.i64_const(MOST_BYTES);
        c.op(op::I64_GT_U);
        c.op(op::I32_OR);
        c.if_();
        c.i64_const(0);
        c.return_();
        c.end();
        c.global_get(GLOBAL_HEAP);
        c.i32_const(BLOCK_MASK);
        c.op(op::I32_ADD);
        c.i32_const(!BLOCK_MASK);
        c.op(op::I32_AND);
        c.local_set(start);
        c.local_get(start);
        c.op(op::I64_EXTEND_I32_U);
        c.local_get(0);
        c.op(op::I64_ADD);
        c.i64_const(0xffff);
        c.op(op::I64_ADD);
        c.i64_const(!0xffff);
        c.op(op::I64_AND);
        c.local_tee(last);
        c.i64_const(LAST_ADDRESS);
        c.op(op::I64_GT_U);
        c.local_get(start);
        c.global_get(GLOBAL_HEAP);
        c.op(op::I32_LT_U);
        c.op(op::I32_OR);
        c.if_();
        c.i64_const(0);
        c.return_();
        c.end();
        c.local_get(last);
        c.op(op::I32_WRAP_I64);
        c.local_set(end);
        c.local_get(end);
        c.i32_const(16);
        c.op(op::I32_SHR_U);
        c.memory_size();
        c.op(op::I32_GT_U);
        c.if_();
        c.local_get(end);
        c.i32_const(16);
        c.op(op::I32_SHR_U);
        c.memory_size();
        c.op(op::I32_SUB);
        c.memory_grow();
        c.i32_const(-1);
        c.op(op::I32_EQ);
        c.if_();
        c.i64_const(0);
        c.return_();
        c.end();
        c.end();
        c.local_get(end);
        c.global_set(GLOBAL_HEAP);
        c.local_get(start);
        c.op(op::I64_EXTEND_I32_U);
        self.module.define_function(self.runtime.map_pages, locals, c);
    }

    fn define_unmap_pages(&mut self) {
        let mut c = Code::new();
        let mut locals: Vec<ValType> = Vec::new();
        locals.push(ValType::I32);
        locals.push(ValType::I32);
        let start = 2;
        let end = 3;
        c.local_get(1);
        c.op(op::I64_EQZ);
        c.if_();
        c.return_();
        c.end();
        c.local_get(0);
        c.op(op::I32_WRAP_I64);
        c.local_set(start);
        c.local_get(0);
        c.local_get(1);
        c.op(op::I64_ADD);
        c.i64_const(0xffff);
        c.op(op::I64_ADD);
        c.i64_const(!0xffff);
        c.op(op::I64_AND);
        c.op(op::I32_WRAP_I64);
        c.local_set(end);
        c.local_get(end);
        c.global_get(GLOBAL_HEAP);
        c.op(op::I32_EQ);
        c.if_();
        c.local_get(start);
        c.i32_const(0);
        c.local_get(end);
        c.local_get(start);
        c.op(op::I32_SUB);
        c.memory_fill();
        c.local_get(start);
        c.global_set(GLOBAL_HEAP);
        c.end();
        self.module.define_function(self.runtime.unmap_pages, locals, c);
    }

    fn define_remap_pages(&mut self) {
        let mut c = Code::new();
        let mut locals: Vec<ValType> = Vec::new();
        locals.push(ValType::I64);
        let moved = 3;
        c.local_get(2);
        self.call_helper(&mut c, self.runtime.map_pages);
        c.local_tee(moved);
        c.op(op::I64_EQZ);
        c.if_();
        c.i64_const(0);
        c.return_();
        c.end();
        c.local_get(moved);
        c.op(op::I32_WRAP_I64);
        c.local_get(0);
        c.op(op::I32_WRAP_I64);
        c.local_get(1);
        c.local_get(2);
        c.local_get(1);
        c.local_get(2);
        c.op(op::I64_LT_U);
        c.select();
        c.op(op::I32_WRAP_I64);
        c.memory_copy();
        c.local_get(0);
        c.local_get(1);
        self.call_helper(&mut c, self.runtime.unmap_pages);
        c.local_get(moved);
        self.module.define_function(self.runtime.remap_pages, locals, c);
    }

    fn call_helper(&self, code: &mut Code, slot: u32) {
        code.call(slot + self.import_count);
    }

    fn define_compare_bytes(&mut self) {
        let mut c = Code::new();
        let mut locals: Vec<ValType> = Vec::new();
        locals.push(ValType::I32);
        locals.push(ValType::I32);
        let x = 3;
        let y = 4;
        c.block();
        c.loop_();
        c.local_get(2);
        c.op(op::I32_EQZ);
        c.br_if(1);
        c.local_get(0);
        c.memory(op::I32_LOAD8_U, 0);
        c.local_tee(x);
        c.local_get(1);
        c.memory(op::I32_LOAD8_U, 0);
        c.local_tee(y);
        c.op(op::I32_NE);
        c.if_();
        c.local_get(x);
        c.local_get(y);
        c.op(op::I32_GT_U);
        c.local_get(x);
        c.local_get(y);
        c.op(op::I32_LT_U);
        c.op(op::I32_SUB);
        c.return_();
        c.end();
        c.local_get(0);
        c.i32_const(1);
        c.op(op::I32_ADD);
        c.local_set(0);
        c.local_get(1);
        c.i32_const(1);
        c.op(op::I32_ADD);
        c.local_set(1);
        c.local_get(2);
        c.i32_const(1);
        c.op(op::I32_SUB);
        c.local_set(2);
        c.br(0);
        c.end();
        c.end();
        c.i32_const(0);
        self.module.define_function(self.runtime.compare_bytes, locals, c);
    }

    fn define_mul_high(&mut self) {
        let mut c = Code::new();
        let locals = wide(6);
        let a0 = 2;
        let a1 = 3;
        let b0 = 4;
        let b1 = 5;
        let t = 6;
        let w1 = 7;
        let mask: i64 = 0xffff_ffff;
        c.local_get(0);
        c.i64_const(mask);
        c.op(op::I64_AND);
        c.local_set(a0);
        c.local_get(0);
        c.i64_const(32);
        c.op(op::I64_SHR_U);
        c.local_set(a1);
        c.local_get(1);
        c.i64_const(mask);
        c.op(op::I64_AND);
        c.local_set(b0);
        c.local_get(1);
        c.i64_const(32);
        c.op(op::I64_SHR_U);
        c.local_set(b1);
        c.local_get(a1);
        c.local_get(b0);
        c.op(op::I64_MUL);
        c.local_get(a0);
        c.local_get(b0);
        c.op(op::I64_MUL);
        c.i64_const(32);
        c.op(op::I64_SHR_U);
        c.op(op::I64_ADD);
        c.local_set(t);
        c.local_get(a0);
        c.local_get(b1);
        c.op(op::I64_MUL);
        c.local_get(t);
        c.i64_const(mask);
        c.op(op::I64_AND);
        c.op(op::I64_ADD);
        c.local_set(w1);
        c.local_get(a1);
        c.local_get(b1);
        c.op(op::I64_MUL);
        c.local_get(t);
        c.i64_const(32);
        c.op(op::I64_SHR_U);
        c.op(op::I64_ADD);
        c.local_get(w1);
        c.i64_const(32);
        c.op(op::I64_SHR_U);
        c.op(op::I64_ADD);
        self.module.define_function(self.runtime.mul_high, locals, c);
    }

    fn define_mul_wide(&mut self) {
        let mut c = Code::new();
        c.local_get(0);
        c.local_get(2);
        c.op(op::I64_MUL);
        c.local_get(0);
        c.local_get(2);
        self.call_helper(&mut c, self.runtime.mul_high);
        c.local_get(0);
        c.local_get(3);
        c.op(op::I64_MUL);
        c.op(op::I64_ADD);
        c.local_get(1);
        c.local_get(2);
        c.op(op::I64_MUL);
        c.op(op::I64_ADD);
        self.module.define_function(self.runtime.mul_wide, Vec::new(), c);
    }

    fn define_shifts(&mut self) {
        let mut c = Code::new();
        c.local_get(2);
        c.i64_const(64);
        c.op(op::I64_GE_U);
        c.if_();
        c.i64_const(0);
        c.local_get(0);
        c.local_get(2);
        c.i64_const(64);
        c.op(op::I64_SUB);
        c.op(op::I64_SHL);
        c.return_();
        c.end();
        c.local_get(0);
        c.local_get(2);
        c.op(op::I64_SHL);
        c.local_get(1);
        c.local_get(2);
        c.op(op::I64_SHL);
        c.local_get(0);
        c.i64_const(1);
        c.op(op::I64_SHR_U);
        c.i64_const(63);
        c.local_get(2);
        c.op(op::I64_SUB);
        c.op(op::I64_SHR_U);
        c.op(op::I64_OR);
        self.module.define_function(self.runtime.shl_wide, Vec::new(), c);

        let mut signed = 0;
        while signed < 2 {
            let is_signed = signed == 1;
            let shift = if is_signed { op::I64_SHR_S } else { op::I64_SHR_U };
            let mut c = Code::new();
            c.local_get(2);
            c.i64_const(64);
            c.op(op::I64_GE_U);
            c.if_();
            c.local_get(1);
            c.local_get(2);
            c.i64_const(64);
            c.op(op::I64_SUB);
            c.op(shift);
            if is_signed {
                c.local_get(1);
                c.i64_const(63);
                c.op(op::I64_SHR_S);
            } else {
                c.i64_const(0);
            }
            c.return_();
            c.end();
            c.local_get(0);
            c.local_get(2);
            c.op(op::I64_SHR_U);
            c.local_get(1);
            c.i64_const(1);
            c.op(op::I64_SHL);
            c.i64_const(63);
            c.local_get(2);
            c.op(op::I64_SUB);
            c.op(op::I64_SHL);
            c.op(op::I64_OR);
            c.local_get(1);
            c.local_get(2);
            c.op(shift);
            let slot = if is_signed { self.runtime.sar_wide } else { self.runtime.shr_wide };
            self.module.define_function(slot, Vec::new(), c);
            signed += 1;
        }
    }

    fn define_divide_wide(&mut self) {
        let mut c = Code::new();
        let mut locals = wide(4);
        locals.push(ValType::I32);
        locals.push(ValType::I32);
        let q0 = 4;
        let q1 = 5;
        let r0 = 6;
        let r1 = 7;
        let left = 8;
        let top = 9;
        c.local_get(2);
        c.local_get(3);
        c.op(op::I64_OR);
        c.op(op::I64_EQZ);
        c.if_();
        c.unreachable();
        c.end();
        c.local_get(1);
        c.local_get(3);
        c.op(op::I64_OR);
        c.op(op::I64_EQZ);
        c.if_();
        c.local_get(0);
        c.local_get(2);
        c.op(op::I64_DIV_U);
        c.i64_const(0);
        c.local_get(0);
        c.local_get(2);
        c.op(op::I64_REM_U);
        c.i64_const(0);
        c.return_();
        c.end();
        c.i32_const(128);
        c.local_set(left);
        c.loop_();
        c.local_get(r1);
        c.i64_const(63);
        c.op(op::I64_SHR_U);
        c.op(op::I32_WRAP_I64);
        c.local_set(top);
        c.local_get(r1);
        c.i64_const(1);
        c.op(op::I64_SHL);
        c.local_get(r0);
        c.i64_const(63);
        c.op(op::I64_SHR_U);
        c.op(op::I64_OR);
        c.local_set(r1);
        c.local_get(r0);
        c.i64_const(1);
        c.op(op::I64_SHL);
        c.local_get(1);
        c.i64_const(63);
        c.op(op::I64_SHR_U);
        c.op(op::I64_OR);
        c.local_set(r0);
        c.local_get(1);
        c.i64_const(1);
        c.op(op::I64_SHL);
        c.local_get(0);
        c.i64_const(63);
        c.op(op::I64_SHR_U);
        c.op(op::I64_OR);
        c.local_set(1);
        c.local_get(0);
        c.i64_const(1);
        c.op(op::I64_SHL);
        c.local_set(0);
        c.local_get(q1);
        c.i64_const(1);
        c.op(op::I64_SHL);
        c.local_get(q0);
        c.i64_const(63);
        c.op(op::I64_SHR_U);
        c.op(op::I64_OR);
        c.local_set(q1);
        c.local_get(q0);
        c.i64_const(1);
        c.op(op::I64_SHL);
        c.local_set(q0);
        c.local_get(top);
        c.local_get(r1);
        c.local_get(3);
        c.op(op::I64_GT_U);
        c.op(op::I32_OR);
        c.local_get(r1);
        c.local_get(3);
        c.op(op::I64_EQ);
        c.local_get(r0);
        c.local_get(2);
        c.op(op::I64_GE_U);
        c.op(op::I32_AND);
        c.op(op::I32_OR);
        c.if_();
        c.local_get(r1);
        c.local_get(3);
        c.op(op::I64_SUB);
        c.local_get(r0);
        c.local_get(2);
        c.op(op::I64_LT_U);
        c.op(op::I64_EXTEND_I32_U);
        c.op(op::I64_SUB);
        c.local_set(r1);
        c.local_get(r0);
        c.local_get(2);
        c.op(op::I64_SUB);
        c.local_set(r0);
        c.local_get(q0);
        c.i64_const(1);
        c.op(op::I64_OR);
        c.local_set(q0);
        c.end();
        c.local_get(left);
        c.i32_const(1);
        c.op(op::I32_SUB);
        c.local_tee(left);
        c.br_if(0);
        c.end();
        c.local_get(q0);
        c.local_get(q1);
        c.local_get(r0);
        c.local_get(r1);
        self.module.define_function(self.runtime.divide_wide, locals, c);
    }
}
