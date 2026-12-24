// Modified by ever-guild/rattle to preserve exact MIR casts
use crate::classes::{Scalar, is_wide, scalar_class};
use crate::compiler::{ABORT_LOSSY_CAST, Compiler, Lower, no};
use crate::numbers::int_bounds;
use crate::wasm::code::{ValType, op};
use mir::{Format, IntTy, Operand};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CastKind {
    Exact,
    Truncating,
    Saturating,
    Rounding,
    Bits,
}

impl<'p> Compiler<'p> {
    pub fn cast(
        &mut self,
        kind: CastKind,
        from: Scalar,
        to: Scalar,
        source: Operand,
    ) -> Lower<()> {
        if is_wide(from) || is_wide(to) {
            return no("a 128-bit cast is read as a scalar");
        }
        let class = self.push(source)?;
        if class != scalar_class(from) {
            return no("a cast's operand has another class than its type");
        }
        if kind == CastKind::Bits {
            return self.reinterpret(from, to);
        }
        match (from, to) {
            (Scalar::Bool, Scalar::Int(target)) => {
                if target.width() == 64 {
                    self.f.code.op(op::I64_EXTEND_I32_U);
                }
                Ok(())
            }
            (Scalar::Int(origin), Scalar::Int(target)) => {
                if kind == CastKind::Saturating {
                    self.clamp_cast(origin, target);
                } else {
                    if kind == CastKind::Exact {
                        self.check_range(origin, int_bounds(target));
                    }
                    self.int_cast(origin, target);
                }
                Ok(())
            }
            (Scalar::Int(origin), Scalar::Float(format)) => {
                if kind == CastKind::Exact {
                    self.check_precision(origin, format);
                }
                self.int_to_float(origin, format);
                Ok(())
            }
            (Scalar::Float(format), Scalar::Int(target)) => {
                if kind == CastKind::Exact {
                    self.whole_float(format, target);
                } else {
                    self.float_to_int(format, target);
                }
                Ok(())
            }
            (Scalar::Float(origin), Scalar::Float(target)) => {
                if kind == CastKind::Exact {
                    self.exact_float(origin, target);
                } else {
                    self.resize_float(origin, target);
                }
                Ok(())
            }
            (Scalar::Pointer, Scalar::Pointer) => Ok(()),
            _ => no("a cast between these types"),
        }
    }

    pub fn reject_loss(&mut self) {
        self.f.code.if_();
        self.abort(ABORT_LOSSY_CAST);
        self.f.code.end();
    }

    // Keep the operand on the stack. Omit bounds already guaranteed by its type.
    // int_bounds represents u64::MAX as -1, so compare upper bounds as u64.
    pub fn check_range(&mut self, origin: IntTy, bounds: (i64, i64)) {
        let (least, most) = bounds;
        let (low, high) = int_bounds(origin);
        let lower = low < least;
        let upper = (high as u64) > (most as u64);
        if !lower && !upper {
            return;
        }
        let long = origin.width() == 64;
        let value = self.temp(if long { ValType::I64 } else { ValType::I32 });
        self.f.code.local_tee(value);
        if lower {
            self.f.code.local_get(value);
            if long {
                self.f.code.i64_const(least);
                self.f.code.op(op::I64_LT_S);
            } else {
                self.f.code.i32_const(least as i32);
                self.f.code.op(op::I32_LT_S);
            }
        }
        if upper {
            self.f.code.local_get(value);
            if long {
                self.f.code.i64_const(most);
                self.f.code.op(if origin.is_signed() { op::I64_GT_S } else { op::I64_GT_U });
            } else {
                self.f.code.i32_const(most as i32);
                self.f.code.op(if origin.is_signed() { op::I32_GT_S } else { op::I32_GT_U });
            }
        }
        if lower && upper {
            self.f.code.op(op::I32_OR);
        }
        self.reject_loss();
    }

    // Rattle requires all integers up to the operand's magnitude to fit exactly.
    pub fn check_precision(&mut self, origin: IntTy, format: Format) {
        let limit = match format {
            Format::Binary32 => 1i64 << 24,
            Format::Binary64 => 1i64 << 53,
        };
        self.check_range(origin, (-limit, limit));
    }

    fn whole_float(&mut self, format: Format, target: IntTy) {
        let single = matches!(format, Format::Binary32);
        let input = self.temp(if single { ValType::F32 } else { ValType::F64 });
        let result = self.temp(if target.width() == 64 { ValType::I64 } else { ValType::I32 });
        self.f.code.local_tee(input);
        self.float_to_int(format, target);
        self.f.code.local_tee(result);
        // A bitwise round trip also rejects negative zero and NaN.
        self.f.code.local_get(result);
        self.int_to_float(target, format);
        let bits = if single { op::I32_REINTERPRET_F32 } else { op::I64_REINTERPRET_F64 };
        self.f.code.op(bits);
        self.f.code.local_get(input);
        self.f.code.op(bits);
        self.f.code.op(if single { op::I32_NE } else { op::I64_NE });
        self.f.code.local_get(input);
        if single {
            self.f.code.op(op::F32_ABS);
            self.f.code.f32_const_bits(0x4b80_0000); // 2^24
            self.f.code.op(op::F32_GT);
        } else {
            self.f.code.op(op::F64_ABS);
            self.f.code.f64_const_bits(0x4340_0000_0000_0000); // 2^53
            self.f.code.op(op::F64_GT);
        }
        self.f.code.op(op::I32_OR);
        self.reject_loss();
    }

    fn resize_float(&mut self, from: Format, to: Format) {
        match (from, to) {
            (Format::Binary32, Format::Binary64) => self.f.code.op(op::F64_PROMOTE_F32),
            (Format::Binary64, Format::Binary32) => self.f.code.op(op::F32_DEMOTE_F64),
            _ => {}
        }
    }

    fn exact_float(&mut self, from: Format, to: Format) {
        let single = matches!(from, Format::Binary32);
        let input = self.temp(if single { ValType::F32 } else { ValType::F64 });
        let result = self.temp(match to {
            Format::Binary32 => ValType::F32,
            Format::Binary64 => ValType::F64,
        });
        self.f.code.local_tee(input);
        self.resize_float(from, to);
        self.f.code.local_tee(result);
        self.f.code.local_get(result);
        self.resize_float(to, from);
        self.f.code.local_get(input);
        self.f.code.op(if single { op::F32_NE } else { op::F64_NE });
        self.reject_loss();
    }

    fn reinterpret(&mut self, from: Scalar, to: Scalar) -> Lower<()> {
        match (from, to) {
            (Scalar::Float(Format::Binary32), Scalar::Int(IntTy::U32)) => {
                self.f.code.op(op::I32_REINTERPRET_F32);
            }
            (Scalar::Float(Format::Binary64), Scalar::Int(IntTy::U64)) => {
                self.f.code.op(op::I64_REINTERPRET_F64);
            }
            (Scalar::Int(IntTy::U32), Scalar::Float(Format::Binary32)) => {
                self.f.code.op(op::F32_REINTERPRET_I32);
            }
            (Scalar::Int(IntTy::U64), Scalar::Float(Format::Binary64)) => {
                self.f.code.op(op::F64_REINTERPRET_I64);
            }
            _ => return no("a bit cast between these types"),
        }
        Ok(())
    }

    pub fn int_cast(&mut self, origin: IntTy, target: IntTy) {
        let from_long = origin.width() == 64;
        let to_long = target.width() == 64;
        if from_long && !to_long {
            self.f.code.op(op::I32_WRAP_I64);
            self.canonical(Scalar::Int(target));
        } else if !from_long && to_long {
            if origin.is_signed() {
                self.f.code.op(op::I64_EXTEND_I32_S);
            } else {
                self.f.code.op(op::I64_EXTEND_I32_U);
            }
        } else if !from_long {
            self.canonical(Scalar::Int(target));
        }
    }

    fn clamp_cast(&mut self, origin: IntTy, target: IntTy) {
        let from_long = origin.width() == 64;
        if !from_long {
            if origin.is_signed() {
                self.f.code.op(op::I64_EXTEND_I32_S);
            } else {
                self.f.code.op(op::I64_EXTEND_I32_U);
            }
        }
        let (least, most) = int_bounds(target);
        let value = self.temp(ValType::I64);
        self.f.code.local_set(value);
        let target_long = target.width() == 64;
        if origin.is_signed() {
            if !target.is_signed() {
                self.f.code.i64_const(0);
                self.f.code.local_get(value);
                self.f.code.local_get(value);
                self.f.code.i64_const(0);
                self.f.code.op(op::I64_LT_S);
                self.f.code.select();
                self.f.code.local_set(value);
            } else if !target_long {
                self.f.code.i64_const(least);
                self.f.code.local_get(value);
                self.f.code.local_get(value);
                self.f.code.i64_const(least);
                self.f.code.op(op::I64_LT_S);
                self.f.code.select();
                self.f.code.local_set(value);
            }
            if !target_long {
                self.f.code.i64_const(most);
                self.f.code.local_get(value);
                self.f.code.local_get(value);
                self.f.code.i64_const(most);
                self.f.code.op(op::I64_GT_S);
                self.f.code.select();
                self.f.code.local_set(value);
            }
        } else {
            let is_full = target_long && !target.is_signed();
            if !is_full {
                self.f.code.i64_const(most);
                self.f.code.local_get(value);
                self.f.code.local_get(value);
                self.f.code.i64_const(most);
                self.f.code.op(op::I64_GT_U);
                self.f.code.select();
                self.f.code.local_set(value);
            }
        }
        self.f.code.local_get(value);
        if !target_long {
            self.f.code.op(op::I32_WRAP_I64);
        }
    }

    pub fn int_to_float(&mut self, origin: IntTy, format: Format) {
        let from_long = origin.width() == 64;
        let signed = origin.is_signed();
        let code = match (format, from_long, signed) {
            (Format::Binary32, false, true) => op::F32_CONVERT_I32_S,
            (Format::Binary32, false, false) => op::F32_CONVERT_I32_U,
            (Format::Binary32, true, true) => op::F32_CONVERT_I64_S,
            (Format::Binary32, true, false) => op::F32_CONVERT_I64_U,
            (Format::Binary64, false, true) => op::F64_CONVERT_I32_S,
            (Format::Binary64, false, false) => op::F64_CONVERT_I32_U,
            (Format::Binary64, true, true) => op::F64_CONVERT_I64_S,
            (Format::Binary64, true, false) => op::F64_CONVERT_I64_U,
        };
        self.f.code.op(code);
    }

    fn float_to_int(&mut self, format: Format, target: IntTy) {
        let is_double = matches!(format, Format::Binary64);
        let to_long = target.width() == 64;
        let signed = target.is_signed();
        let sub = match (to_long, is_double, signed) {
            (false, false, true) => op::FC_I32_TRUNC_SAT_F32_S,
            (false, false, false) => op::FC_I32_TRUNC_SAT_F32_U,
            (false, true, true) => op::FC_I32_TRUNC_SAT_F64_S,
            (false, true, false) => op::FC_I32_TRUNC_SAT_F64_U,
            (true, false, true) => op::FC_I64_TRUNC_SAT_F32_S,
            (true, false, false) => op::FC_I64_TRUNC_SAT_F32_U,
            (true, true, true) => op::FC_I64_TRUNC_SAT_F64_S,
            (true, true, false) => op::FC_I64_TRUNC_SAT_F64_U,
        };
        self.f.code.fc(sub);
        if target.width() < 32 {
            let (least, most) = int_bounds(target);
            let value = self.temp(ValType::I32);
            self.f.code.local_set(value);
            self.f.code.i32_const(most as i32);
            self.f.code.local_get(value);
            self.f.code.local_get(value);
            self.f.code.i32_const(most as i32);
            self.f.code.op(if signed { op::I32_GT_S } else { op::I32_GT_U });
            self.f.code.select();
            if signed {
                self.f.code.local_set(value);
                self.f.code.i32_const(least as i32);
                self.f.code.local_get(value);
                self.f.code.local_get(value);
                self.f.code.i32_const(least as i32);
                self.f.code.op(op::I32_LT_S);
                self.f.code.select();
            }
        }
    }
}
