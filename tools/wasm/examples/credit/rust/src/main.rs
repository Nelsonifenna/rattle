use credit::Credit;

extern "C" fn limit(account: u64) -> u64 {
    if account == 7 { 100 } else { 0 }
}

fn main() -> Result<(), wasmtime::Error> {
    let path = std::env::args_os()
        .nth(1)
        .expect("usage: credit-demo program.wasm");
    let mut guest = Credit::open(path, limit)?;
    let mut balance = 0;
    for amount in [60, 50, 40] {
        balance = guest.apply(7, balance, amount)?;
        println!("{balance}");
    }
    println!("{}", guest.apply(8, 0, 1)?);
    Ok(())
}
