/// Rate per thousand units, rounded down, limited to this job's deposit.
#[inline(never)]
pub fn charge(units: u32, rate: u32, deposit: u32) -> u32 {
    let due = u64::from(units) * u64::from(rate) / 1000;
    due.min(u64::from(deposit)) as u32
}
