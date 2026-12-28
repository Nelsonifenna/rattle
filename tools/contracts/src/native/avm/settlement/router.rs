//! Cross-check both captured router paths against the SDK control. The split
//! occurs after the first enqueue. The changed account is idle in cases 2–9.
use super::*;

pub(super) struct Pair {
    initial: Value,
    local: Value,
    split: Value,
    split_cost: u128,
}

fn view(view: &Value, src: &str, dst: &str, epoch: u64) -> Result<bool> {
    check(
        view.as_object().is_some_and(|o| o.len() == 5)
            && view["epoch"] == epoch
            && view.get("rules").is_some(),
        "Wrong routing epoch",
    )?;
    let endpoint = |addr: &str, k: &str| json!({"address":addr,"epoch":epoch.to_string(),"view":view["view_id"],"thread":view[k]});
    resources::local_route(
        &json!({"message":"ordinary-internal","mode":"MessageIsolated",
        "routerRules":view["rules"],"sender":endpoint(src,"sender_thread"),"receiver":endpoint(dst,"receiver_thread")}),
    )
}

impl Pair {
    pub fn load(files: &Files, actors: &[Account; 3], cmp: &mut Comparison) -> Result<Self> {
        let path = "router/case.json";
        let initial = read(files, path)?;
        let mut accounts = json!({});
        for actor in actors {
            let mut item = actor.model();
            if let Some(fields) = item.as_object_mut() {
                fields.remove("debt");
                fields.remove("unpaid");
            }
            accounts[&actor.address] = item;
        }
        check(
            array(&initial, "external")?.len() == 9,
            "Incomplete signed input sequence",
        )?;
        cmp.same(
            path,
            "",
            &json!({"time":TIME,"height":4,"last_nonce":2,"lt":7,"selection":SELECTION,
            "accounts":accounts,"external":initial["external"]}),
            &initial,
        );
        let load = |mode: &str| -> Result<Value> {
            let v = read(files, &format!("router/{mode}.json"))?;
            check(
                v["runtime"] == "rattle-avm-stand"
                    && v["canonical"] == false
                    && v["mode"] == mode
                    && v["profile_sha256"] == PROFILE
                    && v["wasm_sha256"] == WASM
                    && v["case_sha256"] == digest(raw(files, path)?)
                    && v.as_object().is_some_and(|m| m.len() == 7)
                    && array(&v, "calls")?.len() == 9,
                "Wrong router input or scope",
            )?;
            Ok(v)
        };
        Ok(Self {
            initial,
            local: load("local")?,
            split: load("split")?,
            split_cost: 0,
        })
    }

    pub fn compare(
        &mut self,
        step: &mut ledger::Step,
        actors: &[Account; 3],
        cmp: &mut Comparison,
    ) -> Result<()> {
        let i = cmp.step - 1;
        cmp.same(
            "router/case.json",
            &format!("/external/{i}"),
            &json!(step.external),
            &self.initial["external"][i],
        );
        let src = &actors[0].address;
        let dst = &actors[if i == 0 { 1 } else { 2 }].address;
        let base = &self.local["calls"][0]["delivery"];
        let changed = &self.split["calls"][0]["delivery"];
        for (split, trace, name) in [
            (false, &self.local, "router/local.json"),
            (true, &self.split, "router/split.json"),
        ] {
            let call = &trace["calls"][i];
            let after = if split { changed } else { base };
            let before = if split && i != 0 { changed } else { base };
            let mut expected = step.model.clone();
            for (slot, v, epoch) in [
                ("enqueue", before, if split && i != 0 { 2 } else { 1 }),
                ("delivery", after, if split { 2 } else { 1 }),
            ] {
                let mut route = v.clone();
                // Only the local peer was moved. The other DApp stays on the home thread.
                if i != 0 {
                    route["receiver_thread"] = route["sender_thread"].clone();
                }
                let free = view(&route, src, dst, epoch)?;
                check(
                    free == (i == 0 && epoch == 1),
                    "Wrong local or split assignment",
                )?;
                if slot == "enqueue" {
                    expected["enqueue"]["view"] = route;
                } else {
                    expected["delivery"] = route;
                }
            }
            if split && i == 0 {
                let cost = wire::decimal(&step.report["meter"]["paidShells"])
                    .ok_or_else(|| incomplete("Missing paid preview"))?;
                self.split_cost = cost;
                expected["guests"][1]["fuel_budget"] = json!(8_000_000);
                expected["settlement"]["free"] = json!(false);
                expected["settlement"]["charged"] = json!(cost);
                expected["settlement"]["unused"] = json!(8 - cost);
                step.report["splitModel"] = json!({"chargedShells":cost.to_string(),"receiverCredit":(13-cost).to_string(),
                    "beforeView":base["view_id"],"deliveryView":changed["view_id"],"committedByTarget":false});
            }
            expected["accounts"] = json!({});
            expected["images"] = json!({});
            for (k, account) in actors.iter().enumerate() {
                let mut actor = account.clone();
                if split && k == 1 {
                    actor.shells -= self.split_cost;
                }
                expected["accounts"][&actor.address] = actor.model();
                expected["images"][&actor.address] = actor.image()?;
            }
            cmp.same(name, &format!("/calls/{i}"), &expected, call);
        }
        Ok(())
    }
}
