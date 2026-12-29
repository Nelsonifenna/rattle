//! Keep transfers per message and balance changes per account and block.
use super::*;

pub(super) fn scope(graph: &Value) -> Result<BTreeMap<&str, BTreeSet<&str>>> {
    let mut scope = BTreeMap::<_, BTreeSet<_>>::new();
    for row in array(graph, "observations")? {
        let actors = scope.entry(text(row, "block")?).or_default();
        let m = &row["message"];
        // The opposite end of an inter-block edge executes in another block.
        if m["location"] != "consumed" {
            actors.insert(text(m, "source")?);
        }
        if m["location"] != "produced" {
            actors.insert(text(m, "destination")?);
        }
    }
    Ok(scope)
}

pub(super) fn project(history: &Value, graph: &Value, reconcile: bool) -> Result<Value> {
    let scope = scope(graph)?;
    let ledger = ledger::scoped(history, Some(&scope), reconcile)?;
    let balances = array(&ledger, "balances")?;
    let unresolved = array(&ledger, "gaps")?;
    let mut calls = vec![];
    for call in array(graph, "calls")? {
        let cb = &call["callback"];
        calls.push(json!({"messageId":call["messageId"],"sender":call["source"],"receiver":call["destination"],
            "request":{"value":call["value"],"reserveShells":call["reserveShells"]},
            "callback":if cb.is_object(){json!({"messageId":cb["messageId"],"value":cb["value"],"reserveShells":cb["reserveShells"]})}else{Value::Null},
            "perCallFee":"unknown","feePayer":"unknown"}));
    }
    Ok(
        json!({"calls":calls,"balanceScope":"whole-account-block","balanceCurrencyId":2,"balances":balances,"unresolved":unresolved}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_assets_and_scopes_ledger_without_counting_delivery_twice() {
        let call = json!({"messageId":"m","source":"a","destination":"b","reserveShells":"1",
            "value":[{"currencyId":2,"amount":"5"},{"currencyId":7,"amount":"9"}],
            "callback":{"messageId":"r","value":[{"currencyId":2,"amount":"3"}],"reserveShells":"1"}});
        let row =
            json!({"block":"one","message":{"location":"produced","source":"a","destination":"b"}});
        let history = json!({"source":{"receivers":[]},"blockAssertions":[{"blockId":"one","accountUpdates":[],"economicsRecords":[],"incoming":[],"queueInternal":[]}]});
        let report = project(
            &history,
            &json!({"calls":[call],"observations":[row,row]}),
            false,
        )
        .unwrap();
        assert_eq!(report["balances"][0]["account"], "a");
        assert_eq!(report["calls"][0]["request"]["value"][1]["amount"], "9");
        assert_eq!(report["calls"][0]["callback"]["value"][0]["amount"], "3");
        assert_eq!(report["calls"][0]["perCallFee"], "unknown");
        assert_eq!(report["balances"].as_array().unwrap().len(), 1);
        assert_eq!(report["unresolved"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn cross_dapp_and_self_calls_reconcile_only_local_images() {
        let addr = |n: u8| format!("{:064x}:{:064x}", n, n);
        let image = |n: u8| {
            json!({"dappId":format!("{n:064x}"),"accountId":format!("{n:064x}"),
            "body":{"previousBalances":[{"currencyId":2,"amount":"7"}],"nextBalances":[{"currencyId":2,"amount":"5"}]}})
        };
        let record = |n: u8| {
            json!({"dappId":format!("{n:064x}"),"accountId":format!("{n:064x}"),
            "currencyId":2,"reason":2,"debitAmount":"2","creditAmount":"0","burnAmount":"2","ordinal":0})
        };
        let mut blocks = vec![];
        let mut observations = vec![];
        for (id, location, src, dst, actor) in [
            ("a", "produced", 1, 2, 1),
            ("b", "consumed", 1, 2, 2),
            ("c", "same-block", 2, 2, 2),
        ] {
            let m = json!({"messageId":id,"source":addr(src),"destination":addr(dst),"location":location,
                "sameDapp":src==dst,"value":[],"deploy":false,"vmCredit":false});
            blocks.push(json!({"blockId":id,"queueInternal":[m],"incoming":[],"accountUpdates":[image(actor),image(3)],"economicsRecords":[record(actor),record(3)]}));
            observations.push(json!({"block":id,"message":m}));
        }
        let history =
            json!({"source":{"source":"block-window","receivers":[]},"blockAssertions":blocks});
        assert_eq!(ledger::analyze(&history).unwrap()["balances"], json!([]));
        let result = project(
            &history,
            &json!({"calls":[],"observations":observations}),
            false,
        )
        .unwrap();
        let balances = array(&result, "balances").unwrap();
        assert_eq!(balances.len(), 3);
        for (row, n) in balances.iter().zip([1, 2, 2]) {
            assert_eq!(row["account"], addr(n));
            assert_eq!(row["netChecked"], true);
            assert_eq!(row["before"], "7");
            assert_eq!(row["after"], "5");
        }
    }
}
