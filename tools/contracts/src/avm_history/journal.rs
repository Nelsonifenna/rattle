//! Independently derive both experimental routes from the audited queue.
use super::{amount, array, text};
use crate::{Problem, Result, digest, incomplete, wire};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const PROFILE: &str = "a695a1e5aa78576927f2c5e563202450c20e9eaee3611b6326ba3686fc49e9de";
const CAP: u128 = 1_031_871_955;
const SCALE: u128 = 1_000_000;

fn actor(row: &Value, name: &str) -> Result<[u8; 64]> {
    let mut address = [0; 64];
    hex::decode_to_slice(text(row, name)?.replace(':', ""), &mut address)
        .map_err(|_| incomplete("Invalid route address"))?;
    Ok(address)
}

// Match the first differing account bit, least significant bit first.
// Keep all DApp bits in the selector. The default rule must come last.
fn view(src: &[u8; 64], dst: &[u8; 64], split: bool) -> Result<Value> {
    let epoch = if split { 2u64 } else { 1 };
    let mut digest = blake3::Hasher::new();
    digest.update(&epoch.to_le_bytes());
    let mut rules = vec![];
    let mut append = |mask: [u8; 64], value: [u8; 64], thread: [u8; 34]| {
        digest.update(&mask).update(&value).update(&thread);
        rules.push(json!({"mask":hex::encode(mask),"value":hex::encode(value),"thread":hex::encode(thread)}));
    };
    if split {
        let bit = (256..512)
            .find(|bit| (src[bit / 8] ^ dst[bit / 8]) & (1 << (bit % 8)) != 0)
            .ok_or_else(|| incomplete("Expected two account IDs"))?;
        let mut mask = [0u8; 64];
        mask[..32].fill(0xff);
        mask[bit / 8] = 1 << (bit % 8);
        append(mask, std::array::from_fn(|i| dst[i] & mask[i]), [2; 34]);
    }
    append([0; 64], [0; 64], [1; 34]);
    Ok(
        json!({"view_id":digest.finalize().to_hex().as_str(),"epoch":epoch,"rules":rules,
        "sender_thread":"01".repeat(34),"receiver_thread":if split {"02"} else {"01"}.repeat(34)}),
    )
}

fn expected(call: &Value, case: &Value) -> Result<Value> {
    let src = actor(call, "source")?;
    let dst = actor(call, "destination")?;
    if src[..32] != dst[..32] || src == dst {
        return Err(incomplete("Expected distinct actors in one DApp"));
    }
    let paid = amount(call, "reserveShells")?
        .saturating_mul(SCALE)
        .min(CAP);
    Ok(
        json!({"messageId":call["messageId"],"wireSha256":case["wireSha256"],
        "source":call["source"],"destination":call["destination"],"method":call["method"],
        "reserveShells":call["reserveShells"],"value":call["value"],"handler":call["handler"],
        "bodyBytes":call["bodyBytes"],"bodySha256":call["bodySha256"],
        "local":{"view":view(&src,&dst,false)?,"localFree":true,"fuelBudget":CAP.to_string()},
        "split":{"view":view(&src,&dst,true)?,"localFree":false,"fuelBudget":paid.to_string()}}),
    )
}

pub(super) fn audit(report: &Value, bytes: &[u8]) -> Result<Value> {
    let routes = &report["findings"]["routes"];
    let cases = array(routes, "cases")?;
    if report["schema"] != "wc/avm-routes/1"
        || report["exit"] != 0
        || cases.is_empty()
        || routes["schema"] != "wc/avm-route-inputs/1"
    {
        return Err(incomplete("Expected a complete routing input audit"));
    }
    let by_id = array(&report["findings"]["links"], "calls")?
        .iter()
        .map(|r| Ok((text(r, "messageId")?, r)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let mut journal = wire::parse(bytes)?;
    let calls = journal
        .get_mut("calls")
        .ok_or_else(|| incomplete("Missing journal calls"))?
        .take();
    let rows = calls
        .as_array()
        .ok_or_else(|| incomplete("Expected journal calls"))?;
    let header = json!({"schema":"wc/avm-route-journal/1","runtime":"rattle-avm-stand",
        "indexSha256":report["indexSha256"],"historySha256":report["historySha256"],
        "canonical":false,"profileSha256":PROFILE,"assumption":"MessageIsolated",
        "guestExecution":"not-run","settlement":"unknown","calls":null});
    if journal != header || rows.len() != cases.len() {
        return Err(incomplete("Journal header or input coverage differs"));
    }
    for (row, case) in rows.iter().zip(cases) {
        let id = text(case, "messageId")?;
        let call = by_id
            .get(id)
            .ok_or_else(|| incomplete("Missing audited call"))?;
        if *row != expected(call, case)? {
            return Err(Problem(
                4,
                "ROUTE_MISMATCH",
                format!("Route or payload differs for {id}"),
            ));
        }
    }
    Ok(
        json!({"schema":"wc/avm-route-audit/1","operation":"audit","exit":0,
        "indexSha256":report["indexSha256"],"historySha256":report["historySha256"],
        "journalSha256":digest(bytes),"profileSha256":PROFILE,"counts":routes["counts"],
        "network":report["network"],"projectLockSha256":report["projectLockSha256"],
        "assumption":"MessageIsolated","scope":"local-and-split-routing","canonical":false,
        "guestExecution":"not-run","activePartitions":"unverified","perCallMeter":"unavailable",
        "settlement":"unknown","finality":"unverified","historicalEligible":false}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reproduce_the_saved_open_stand_split() {
        let saved: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/avm/router-fee.json")).unwrap();
        let route = &saved["routing"];
        let pair = json!({"src":route["sender"]["address"],"dst":route["receiver"]["address"]});
        let split = view(
            &actor(&pair, "src").unwrap(),
            &actor(&pair, "dst").unwrap(),
            true,
        )
        .unwrap();
        assert_eq!(split["rules"], route["routerRules"]);
        assert_eq!(split["view_id"], route["sender"]["view"]);
        assert_eq!(split["sender_thread"], route["sender"]["thread"]);
        assert_eq!(split["receiver_thread"], route["receiver"]["thread"]);
    }

    #[test]
    fn distinguish_routing_from_budget_and_execution() {
        let mut call = json!({"source":format!("{}:{}","21".repeat(32),"00".repeat(32)),
            "destination":format!("{}:{}80","21".repeat(32),"00".repeat(31))});
        let case = json!({"messageId":"77".repeat(32),"wireSha256":"99".repeat(32)});
        for (reserve, paid) in [
            (0, 0),
            (1, SCALE),
            (1031, 1031 * SCALE),
            (1032, CAP),
            (u128::MAX, CAP),
        ] {
            call["reserveShells"] = json!(reserve.to_string());
            let pair = expected(&call, &case).unwrap();
            assert_eq!(pair["local"]["fuelBudget"], CAP.to_string());
            assert_eq!(pair["split"]["fuelBudget"], paid.to_string());
            assert_eq!(pair["split"]["localFree"], false);
            assert_eq!(
                pair["split"]["view"]["rules"][0]["mask"],
                format!("{}{}80", "ff".repeat(32), "00".repeat(31))
            );
            assert!(pair.get("charged").is_none());
        }
    }
}
