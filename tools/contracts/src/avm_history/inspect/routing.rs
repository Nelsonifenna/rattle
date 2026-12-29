use super::*;

pub(super) fn project(
    blocks: &[Value],
    routes: &Value,
    graph: &Value,
    pinned: &Value,
    sel: &Selection,
) -> Result<Value> {
    let mut ids = BTreeSet::new();
    for call in array(graph, "calls")? {
        if !sel.find_splits
            || text(call, "source")?
                .split_once(':')
                .is_some_and(|(d, _)| d == sel.id)
        {
            ids.insert(text(call, "messageId")?);
        }
    }
    let mut same = 0;
    let mut candidates = vec![];
    for case in array(routes, "cases")? {
        if ids.contains(text(case, "messageId")?) {
            if case["differentProviderThreads"] == true {
                candidates.push(case);
            } else {
                same += 1;
            }
        }
    }
    let mut configs = BTreeMap::new();
    for block in blocks {
        let hash = text(block, "configHash")?;
        *configs.entry(hash).or_insert(0usize) += 1;
    }
    let observed: Vec<_> = configs
        .iter()
        .map(|(hash, count)| json!({"hash":hash,"blocks":count,"matchesSdk":pinned==*hash}))
        .collect();
    Ok(
        json!({"candidates":candidates,"sameThread":same,"activePartition":"unknown","split":"unverified",
        "configuration":{"sdkConfigHash":pinned,"observed":observed,"individualParameters":"unknown"}}),
    )
}
