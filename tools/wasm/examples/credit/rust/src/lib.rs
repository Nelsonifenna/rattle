use std::{
    ffi::{CStr, c_char},
    panic::{AssertUnwindSafe, catch_unwind},
    path::Path,
    ptr,
};
use wasmtime::{Config, Engine, Error, Linker, Module, Store, TypedFunc};

pub type Limit = extern "C" fn(u64) -> u64;

pub struct Credit {
    store: Store<()>,
    apply: TypedFunc<(u64, u64, u64), u64>,
}

impl Credit {
    pub fn open(path: impl AsRef<Path>, limit: Limit) -> Result<Self, Error> {
        let mut config = Config::new();
        config.consume_fuel(true);
        let engine = Engine::new(&config)?;
        let module = Module::from_file(&engine, path)?;
        let mut linker = Linker::new(&engine);
        linker.func_wrap("rattle", "abort", |kind: i32| {
            Err::<(), _>(Error::msg(format!("abort {kind}")))
        })?;
        linker.func_wrap("rattle", "trap", |_: i32, _: i32| {
            Err::<(), _>(Error::msg("trap"))
        })?;
        linker.func_wrap("rattle", "remainder", |a: f64, b: f64| a % b)?;
        linker.func_wrap("ffi", "app::limit", move |account: u64| limit(account))?;
        let mut store = Store::new(&engine, ());
        store.set_fuel(1_000_000)?;
        let instance = linker.instantiate(&mut store, &module)?;
        let apply = instance.get_typed_func::<(u64, u64, u64), u64>(&mut store, "credit")?;
        Ok(Self { store, apply })
    }

    pub fn apply(&mut self, account: u64, balance: u64, amount: u64) -> Result<u64, Error> {
        self.store.set_fuel(1_000_000)?;
        self.apply.call(&mut self.store, (account, balance, amount))
    }
}

/// # Safety
/// The path must be a C string and the callback must remain valid until close.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn credit_open(path: *const c_char, limit: Option<Limit>) -> *mut Credit {
    catch_unwind(|| {
        if path.is_null() {
            return ptr::null_mut();
        }
        let Some(limit) = limit else {
            return ptr::null_mut();
        };
        let Ok(path) = unsafe { CStr::from_ptr(path) }.to_str() else {
            return ptr::null_mut();
        };
        Credit::open(path, limit).map_or(ptr::null_mut(), |x| Box::into_raw(Box::new(x)))
    })
    .unwrap_or(ptr::null_mut())
}

/// # Safety
/// Pass an exclusive live handle and a separate writable result pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn credit_apply(
    g: *mut Credit,
    a: u64,
    b: u64,
    n: u64,
    out: *mut u64,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        if g.is_null() || out.is_null() {
            return 1;
        }
        match unsafe { &mut *g }.apply(a, b, n) {
            Ok(v) => {
                unsafe { *out = v };
                0
            }
            Err(_) => 1,
        }
    }))
    .unwrap_or(1)
}

/// # Safety
/// Close each handle once after its last call returns.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn credit_close(g: *mut Credit) {
    if !g.is_null() {
        let _ = catch_unwind(AssertUnwindSafe(|| unsafe { drop(Box::from_raw(g)) }));
    }
}
