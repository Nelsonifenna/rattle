#!/usr/bin/env python3
"""Independently recompute inspect-avm whole-account block balance rows."""
import hashlib
import json
import shutil
import subprocess
import tempfile
import sys
from pathlib import Path


def fail(message):
    raise SystemExit(f"inspect-balances: {message}")


def integer(value, where):
    if not isinstance(value, str) or not value.isdecimal():
        fail(f"invalid unsigned amount at {where}")
    return int(value)


def address(row):
    return f'{row["dappId"]}:{row["accountId"]}'


def main(folder):
    report = json.loads((folder / "report.json").read_text())
    history = json.loads((folder / "history.json").read_text())
    if report.get("selection", {}).get("reconcile") is not True:
        fail("report was not produced with --reconcile")

    scope = {}
    for observation in report["graph"]["observations"]:
        block = observation["block"]
        message = observation["message"]
        actors = scope.setdefault(block, set())
        if message["location"] != "consumed":
            actors.add(message["source"])
        if message["location"] != "produced":
            actors.add(message["destination"])

    rows = []
    overlaps = []
    unresolved_gaps = []
    matched = differences = missing = unresolved_transfers = 0
    for block in history["blockAssertions"]:
        block_id = block["blockId"]
        if block_id not in scope:
            continue
        accounts = {account: {"previous": None, "next": None, "currencies": {}}
                    for account in scope[block_id]}

        def currency(account, currency_id):
            return account["currencies"].setdefault(currency_id, {
                "before": None, "after": None, "credit": 0, "debit": 0,
                "burn": 0, "incoming": 0, "outgoing": 0,
                "records": [], "transfers": [], "unresolvedIncoming": False})

        for update in block["accountUpdates"]:
            account_id = address(update)
            if account_id not in accounts:
                continue
            body = update["body"]
            for key, slot in (("previousBalances", "before"), ("nextBalances", "after")):
                image = body[key]
                if image is None:
                    continue
                accounts[account_id]["previous" if slot == "before" else "next"] = True
                for coin in image:
                    row = currency(accounts[account_id], coin["currencyId"])
                    if row[slot] is not None:
                        fail(f"duplicate {slot} currency in {block_id} {account_id}")
                    row[slot] = integer(coin["amount"], key)

        for record in block["economicsRecords"]:
            account_id = address(record)
            if account_id not in accounts:
                continue
            row = currency(accounts[account_id], record["currencyId"])
            credit = integer(record["creditAmount"], "creditAmount")
            debit = integer(record["debitAmount"], "debitAmount")
            burn = integer(record["burnAmount"], "burnAmount")
            row["credit"] += credit
            row["debit"] += debit
            row["burn"] += burn
            row["records"].append({"ordinal": record["ordinal"], "reason": record["reason"],
                                   "credit": record["creditAmount"],
                                   "debit": record["debitAmount"],
                                   "burn": record["burnAmount"]})

        refused = set()
        for callback_message in block["queueInternal"]:
            callback = callback_message["callback"]
            if (callback_message["location"] != "consumed" and callback is not None
                    and callback["status"] != 0):
                refused.add((callback["cause"], callback_message["destination"],
                             callback_message["source"], callback_message["method"]))

        for index, message in enumerate(block["queueInternal"]):
            failed = (message["messageId"], message["source"], message["destination"],
                      message["handler"]) in refused
            for key, excluded, direction, bucket in (
                    ("source", "consumed", "out", "outgoing"),
                    ("destination", "produced", "in", "incoming")):
                if message["location"] == excluded or message[key] not in accounts:
                    continue
                for coin in message["value"]:
                    value = integer(coin["amount"], "queueInternal.value.amount")
                    row = currency(accounts[message[key]], coin["currencyId"])
                    row[bucket] += value
                    if direction == "in" and value > 0 and failed:
                        row["unresolvedIncoming"] = True
                    row["transfers"].append({"messageId": message["messageId"],
                                             "queueIndex": index, "direction": direction,
                                             "amount": coin["amount"]})

        for account_id in sorted(accounts):
            account = accounts[account_id]
            complete = account["previous"] is True and account["next"] is True
            if not complete:
                missing += 1
            currency(account, 2)
            for currency_id in sorted(account["currencies"]):
                values = account["currencies"][currency_id]
                before, after = values["before"] or 0, values["after"] or 0
                residual = None
                if values["unresolvedIncoming"]:
                    unresolved_transfers += 1
                    unresolved_gaps.append({"code": "UNRESOLVED_INCOMING_VALUE",
                                            "block": block_id, "account": account_id,
                                            "currencyId": currency_id})
                elif complete:
                    high = (before + values["credit"] + values["incoming"]
                            - after - values["debit"] - values["outgoing"])
                    shared = min(values["incoming"], sum(int(r["credit"]) for r in values["records"]
                                                         if r["reason"] == 11))
                    if shared:
                        overlaps.append({"code": "POSSIBLE_CREDIT_OVERLAP", "block": block_id,
                                         "account": account_id, "currencyId": currency_id,
                                         "maximumOverlap": str(shared), "minimumResidual": str(high - shared),
                                         "maximumResidual": str(high)})
                    else:
                        residual = str(high)
                        matched += high == 0
                        differences += high != 0
                rows.append({
                    "block": block_id, "account": account_id, "currencyId": currency_id,
                    "before": str(before) if account["previous"] else None,
                    "after": str(after) if account["next"] else None,
                    "beforePresent": (values["before"] is not None) if account["previous"] else None,
                    "afterPresent": (values["after"] is not None) if account["next"] else None,
                    "credit": str(values["credit"]), "debit": str(values["debit"]),
                    "burn": str(values["burn"]), "incoming": str(values["incoming"]),
                    "outgoing": str(values["outgoing"]), "records": values["records"],
                    "transfers": values["transfers"], "residual": residual})

    if overlaps != [g for g in report["gaps"] if g["code"] == "POSSIBLE_CREDIT_OVERLAP"]:
        fail("credit overlap bounds differ from independent calculation")
    actual_unresolved = [g for g in report["gaps"]
                         if g["code"] == "UNRESOLVED_INCOMING_VALUE"]
    if unresolved_gaps != actual_unresolved:
        fail("failed incoming transfer gaps differ from independent calculation")
    actual = report["economics"]["reconciliation"]
    expected = {"scope": "whole-account-block", "matched": matched,
                "differences": differences, "possibleOverlaps": len(overlaps),
                "unresolvedTransfers": unresolved_transfers,
                "missingAccountImages": missing, "rows": rows}
    if actual != expected:
        for key in expected:
            if actual.get(key) != expected[key]:
                fail(f"{key} differs from independent calculation")
    if (overlaps or differences or missing or unresolved_transfers) and report["exit"] != 5:
        fail("exit code does not reflect balance differences or missing images")
    print(f"verified {len(rows)} currency rows, {matched} matched, "
          f"{differences} differences, {len(overlaps)} possible overlaps, "
          f"{unresolved_transfers} unresolved incoming transfers, {missing} incomplete account images")


def challenge(folder, driver):
    """Change one digit, refresh the index and require a replay mismatch."""
    with tempfile.TemporaryDirectory() as work:
        root = shutil.copytree(folder, Path(work) / "changed")
        report = root / "report.json"
        raw = report.read_bytes()
        changed = raw.replace(b'"residual": "0"', b'"residual": "1"', 1)
        if changed == raw:
            fail("no matched row to challenge")
        report.write_bytes(changed)
        index = root / "index.json"
        data = index.read_bytes()
        updated = data.replace(hashlib.sha256(raw).hexdigest().encode(),
                               hashlib.sha256(changed).hexdigest().encode(), 1)
        if updated == data:
            fail("report digest missing from index")
        index.write_bytes(updated)
        result = subprocess.run(
            [driver, "audit", "avm-history", "--evidence", str(root),
             "--index-sha256", hashlib.sha256(updated).hexdigest()],
            capture_output=True, timeout=120)
        if result.returncode != 5 or json.loads(result.stdout).get("error", {}).get("code") != "HISTORY_REPLAY_MISMATCH":
            fail("expected a replay mismatch for the changed residual")
        print("replay rejected a reindexed one-unit change")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        fail("usage: inspect_balances.py REPORT_DIRECTORY [DRIVER]")
    main(Path(sys.argv[1]))
    if len(sys.argv) == 3:
        challenge(Path(sys.argv[1]), sys.argv[2])
