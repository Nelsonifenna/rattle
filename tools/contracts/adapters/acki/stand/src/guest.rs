use super::{Account, Coins};
use anyhow::{Result, ensure};
use avm_message_codec::MessageView;
use avm_types::AccountAddress;
use serde_json::{Value, json};
use wasmtime::{Config, Engine, Instance, Module, Store, StoreLimitsBuilder};

include!("prices.rs");

pub fn compile(bytes: &[u8]) -> Result<Module> {
    let mut config = Config::new();
    config
        .consume_fuel(true)
        .operator_cost(prices())
        .wasm_wide_arithmetic(true)
        .wasm_relaxed_simd(false)
        .wasm_simd(false)
        .wasm_tail_call(false)
        .wasm_multi_memory(false)
        .wasm_multi_value(false)
        .wasm_memory64(false)
        .wasm_extended_const(false)
        .wasm_bulk_memory(true)
        .cranelift_nan_canonicalization(true);
    let engine = Engine::new(&config)?;
    let module = Module::new(&engine, bytes)?;
    ensure!(module.imports().next().is_none(), "imports not supported");
    Ok(module)
}

fn execute(module: &Module, input: &[u8], budget: u64) -> Result<(Vec<u8>, u64, u64)> {
    let limits = StoreLimitsBuilder::new()
        .memory_size(524288)
        .memories(1)
        .tables(1)
        .table_elements(1024)
        .build();
    let mut store = Store::new(module.engine(), limits);
    store.limiter(|s| s);
    store.set_fuel(budget)?;
    let instance = Instance::new(&mut store, module, &[])?;
    let memory = instance
        .get_memory(&mut store, "memory")
        .ok_or_else(|| anyhow::anyhow!("missing memory"))?;
    let alloc = instance.get_typed_func::<u32, u32>(&mut store, "avm_guest_alloc")?;
    let process = instance.get_typed_func::<(u32, u32), u64>(&mut store, "process_message")?;
    let free = instance.get_typed_func::<(u32, u32), ()>(&mut store, "avm_guest_free")?;
    let len = u32::try_from(input.len())?;
    let ptr = alloc.call(&mut store, len)?;
    ensure!(ptr != 0, "guest allocation failed");
    memory.write(&mut store, ptr as usize, input)?;
    let result = process.call(&mut store, (ptr, len))?;
    let output_ptr = (result >> 32) as u32;
    let size = result as u32;
    ensure!(
        output_ptr != 0 && (25..=1048576).contains(&size),
        "invalid guest result"
    );
    let mut output = vec![0; size as usize];
    memory.read(&store, output_ptr as usize, &mut output)?;

    free.call(&mut store, (output_ptr, size))?;
    free.call(&mut store, (ptr, len))?;
    let fuel = budget - store.get_fuel()?;
    let pages = memory.size(&store);
    Ok((output, fuel, pages))
}

pub fn amounts(coins: &Coins) -> Vec<u8> {
    let mut out = Vec::new();
    for (id, amount) in coins {
        out.extend(id.to_le_bytes());
        out.extend(amount.to_le_bytes());
    }
    out
}

fn address(buf: &mut Vec<u8>, a: AccountAddress) {
    buf.extend(a.dapp_id);
    buf.extend(a.account_id);
}

fn input(case: &super::Case, account: &Account, msg: &MessageView<'_>) -> Result<Vec<u8>> {
    let mut data = b"ACMI".to_vec();
    data.extend(u64::from(case.height).to_le_bytes());
    data.extend(case.time.to_le_bytes());
    data.extend(case.height.to_le_bytes());
    data.extend([0x42; 32]); // deterministic block_rand in the local fixture
    let wire = match msg {
        MessageView::External(m) => {
            data.extend(1u64.to_le_bytes());
            data.extend([0; 64]);
            data.extend(m.pubkey());
            address(&mut data, m.dst_account_address());
            m.original_canonical_bytes()
        }
        MessageView::Internal(m) => {
            data.extend([0; 8]);
            address(&mut data, m.source_account_address());
            data.extend([0; 32]);
            address(&mut data, m.dst_account_address());
            m.original_canonical_bytes()
        }
    };
    data.extend(hex::decode(&case.selection)?);
    data.extend([0; 8]); // FullReplace
    data.extend(u16::try_from(account.balances.len())?.to_le_bytes());
    data.extend(amounts(&account.balances));
    for part in [hex::decode(&account.state)?.as_slice(), wire, &[0; 4]] {
        data.extend(u32::try_from(part.len())?.to_le_bytes());
        data.extend(part);
    }
    Ok(data)
}

pub struct Intent {
    pub to: AccountAddress,
    pub reserve: u128,
    pub extra: Coins,
    pub method: u64,
    pub body: Vec<u8>,
    pub handler: Option<u64>,
}

fn take<const N: usize>(data: &mut &[u8]) -> Result<[u8; N]> {
    let mut bytes = [0; N];
    std::io::Read::read_exact(data, &mut bytes)?;
    Ok(bytes)
}

pub struct Effects {
    pub status: u32,
    pub send: Option<Intent>,
    pub receipt: Value,
    pub required: u128,
}

// Both pinned guests send one message and request at most one callback.
fn output(mut data: &[u8], account: &mut Account, external: bool) -> Result<(u32, Option<Intent>)> {
    ensure!(&take::<4>(&mut data)? == b"ACMO", "invalid output magic");
    let status = u32::from_le_bytes(take(&mut data)?);
    if status != 0 {
        ensure!(!external && data == [0; 17], "unexpected failure effects");
        return Ok((status, None));
    }
    ensure!(
        take::<5>(&mut data)? == [1, 0, 0, 0, 0],
        "expected FullReplace"
    );
    ensure!(
        u32::from_le_bytes(take(&mut data)?) == 48,
        "unexpected state length"
    );
    let state = take::<48>(&mut data)?;
    ensure!(
        take::<4>(&mut data)? == [0; 4],
        "callback result unsupported"
    );
    let send = if external {
        ensure!(
            u32::from_le_bytes(take(&mut data)?) == 1 && take::<4>(&mut data)? == [0; 4],
            "expected a single outbound"
        );
        let to = AccountAddress {
            dapp_id: take(&mut data)?,
            account_id: take(&mut data)?,
        };
        let reserve = u128::from_le_bytes(take(&mut data)?);
        let mut extra = Coins::new();
        for _ in 0..u16::from_le_bytes(take(&mut data)?) {
            let id = u32::from_le_bytes(take(&mut data)?);
            ensure!(
                extra.keys().last().is_none_or(|last| *last < id),
                "unordered ECC"
            );
            extra.insert(id, u128::from_le_bytes(take(&mut data)?));
        }
        let method = u64::from_le_bytes(take(&mut data)?);
        ensure!(
            u32::from_le_bytes(take(&mut data)?) == 1,
            "unexpected body length"
        );
        let body = take::<1>(&mut data)?.to_vec();
        let handler = match u32::from_le_bytes(take(&mut data)?) {
            0 => None,
            1 => {
                ensure!(take::<4>(&mut data)? == [0; 4], "wrong outbound index");
                Some(u64::from_le_bytes(take(&mut data)?))
            }
            _ => anyhow::bail!("unexpected callback count"),
        };
        Some(Intent {
            to,
            reserve,
            extra,
            method,
            body,
            handler,
        })
    } else {
        ensure!(take::<8>(&mut data)? == [0; 8], "unexpected nested effects");
        None
    };
    ensure!(data == [0; 4], "events or trailing bytes");
    account.state = hex::encode(state);
    Ok((0, send))
}

pub fn invoke(
    module: &Module,
    case: &super::Case,
    account: &mut Account,
    msg: &MessageView<'_>,
    budget: u64,
    scale: u64,
) -> Result<Effects> {
    let input = input(case, account, msg)?;
    let (result, fuel, pages) = execute(module, &input, budget)?;
    let memory_units = pages * PAGE_PRICE;
    let required = (u128::from(fuel) + u128::from(memory_units)).div_ceil(u128::from(scale));
    let (status, send) = output(&result, account, matches!(msg, MessageView::External(_)))?;
    let receipt = json!({
        "message_id": hex::encode(avm_message_codec::message_hash(msg)),
        "input": hex::encode(&input), "output": hex::encode(&result),
        "fuel_budget": budget, "fuel_used": fuel, "pages": pages,
        "memory_units": memory_units, "status": status
    });
    Ok(Effects {
        status,
        send,
        receipt,
        required,
    })
}
