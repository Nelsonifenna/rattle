#!/usr/bin/env python3
"""Offline acceptance and negative controls for WC AVM settlement evidence."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def fail(message):
    raise RuntimeError(message)


def run(cmd, expected, label):
    p = subprocess.run(cmd, text=True, capture_output=True, timeout=60)
    if p.returncode != expected:
        fail(f'{label}: expected exit {expected}, got {p.returncode}')
    return p


def read(path):
    return json.loads(path.read_text())


def write(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def reindex(root):
    files = []
    for path in sorted(p for p in root.rglob('*') if p.is_file() and p.name != 'index.json'):
        data = path.read_bytes()
        files.append({'path': path.relative_to(root).as_posix(), 'sha256': sha(data), 'size': len(data)})
    raw = json.dumps({'files': files, 'schema': 'wc/bundle-index/1'}, separators=(',', ':')).encode()
    (root / 'index.json').write_bytes(raw)
    return sha(raw)


def ingest(driver, sdk, out, router=None, expected=0):
    cmd = [driver, 'settlement', '--sdk-run', str(sdk)]
    if router:
        cmd += ['--router-run', str(router)]
    p = run(cmd + ['--out', str(out)], expected, 'settlement ingest')
    return json.loads(p.stdout) if p.stdout else {}


def check_bundle(driver, out, result, expected, label, mismatch_case=None):
    report = read(out / 'report.json')
    index = result.get('indexSha256')
    if not isinstance(index, str) or len(index) != 64:
        fail(f'{label}: missing index digest')
    saved = dict(report, indexSha256=index)
    if saved != result:
        fail(f'{label}: ingest result differs from saved report')
    audit = run([driver, 'audit', 'avm-settlement', '--evidence', str(out), '--index-sha256', index], expected, label)
    replay = json.loads(audit.stdout)
    expected_replay = dict(report, operation='audit', indexSha256=index)
    if replay != expected_replay:
        fail(f'{label}: audit result differs from saved report')
    if mismatch_case is not None:
        mismatch = report.get('firstMismatch')
        prefix = max(0, mismatch_case - 1)
        if (not isinstance(mismatch, dict) or mismatch.get('case') != mismatch_case or
                report.get('matchedPrefix') != prefix or len(report['calls']) != prefix):
            fail(f'{label}: unexpected firstMismatch case or matchedPrefix')
    if expected == 0 and (report.get('firstMismatch') is not None or report.get('matchedPrefix') != 9):
        fail(f'{label}: clean replay did not match all nine calls')


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--sdk-run', required=True, type=Path)
    ap.add_argument('--router-run', type=Path)
    ap.add_argument('--out', required=True, type=Path)
    ap.add_argument('--driver', default=os.environ.get('WC_DRIVER', 'target/debug/rattle-contract'))
    a = ap.parse_args()
    sdk = a.sdk_run.resolve(strict=True)
    router = a.router_run.resolve(strict=True) if a.router_run else None
    if a.out.exists():
        fail('--out must be fresh')
    if not sdk.is_dir() or not (sdk / 'call-1.json').is_file():
        fail('--sdk-run must contain the numbered settlement evidence')
    a.out.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix='avm-settlement-') as td:
        work = Path(td)
        result = ingest(a.driver, sdk, a.out, router)
        if result.get('exit') != 0 or result.get('operation') != 'settlement' or result.get('canonical') is not False:
            fail('clean settlement ingest returned an unexpected summary')
        if len(result.get('calls', [])) != 9 or result.get('targetSplit') != 'unobserved':
            fail('clean settlement ingest must report nine calls and an unobserved target split')
        calls = result['calls']
        if [c['remoteStatus'] for c in calls] != [0, 0, 1601, 0, 1601, 56, 56, 12, 12]:
            fail('wrong delivery statuses')
        if [c['callback']['handlerStatus'] for c in calls] != [0, 0, 0, 1602, 1602, 0, 0, 0, 0]:
            fail('wrong handler statuses')
        if [c['callback']['returned'].get('2') for c in calls] != [None, None, '12', None, '12', '8', '8', '8', '10']:
            fail('wrong callback credits')
        if (calls[-1]['unusedShells'] is not None or calls[-1]['recipient']['rejectionSource'] != 'unknown'
                or any(c['meter'] is not None for c in calls[5:])):
            fail('attributed an unobserved rejection source or meter')
        if bool(calls[0].get('splitModel')) != bool(router) or (router and
                (calls[0]['splitModel']['receiverCredit'] != '12' or calls[0]['splitModel']['committedByTarget'])):
            fail('wrong controlled split scope or credit')
        check_bundle(a.driver, a.out, result, 0, 'clean audit')
        print('PASS clean ingest and exact audit')

        fake = work / 'fabricated'
        shutil.copytree(a.out, fake)
        report_path = fake / 'report.json'
        report = read(report_path)
        report['calls'] = report['calls'][:-1]
        write(report_path, report)
        fake_index = reindex(fake)
        p = run([a.driver, 'audit', 'avm-settlement', '--evidence', str(fake), '--index-sha256', fake_index], 5, 'fabricated report')
        reply = json.loads(p.stdout)
        if reply.get('error', {}).get('code') != 'SETTLEMENT_REPLAY_MISMATCH':
            fail('fabricated report did not return SETTLEMENT_REPLAY_MISMATCH')
        print('PASS reindexed fabricated report rejected')

        def control(name, edit, expected=4, router_edit=None, mismatch_case=None):
            src = work / (name + '-sdk')
            shutil.copytree(sdk, src)
            edit(src)
            rr = router
            if router_edit:
                if not router:
                    print(f'SKIP {name}: --router-run was not supplied')
                    return
                rr = work / (name + '-router')
                shutil.copytree(router, rr)
                router_edit(rr)
            dest = work / (name + '-out')
            result = ingest(a.driver, src, dest, rr, expected)
            if expected == 4:
                check_bundle(a.driver, dest, result, 4, name, mismatch_case)
            print(f'PASS {name} rejected (exit {expected})')

        def balance(name, currency):
            def edit(root):
                p = root / name
                d = read(p)
                d['balances'][currency] = str(int(d['balances'][currency]) + 1)
                write(p, d)
            return edit

        control('opening-shell-plus-one', balance('sender-0.json', '2'), mismatch_case=0)
        control('wrong-profile', lambda d: (d / 'wasmtime-release-profile.v1').write_bytes(b'wrong'), mismatch_case=0)
        control('sender-shell-plus-one', balance('sender-1.json', '2'), mismatch_case=1)
        control('receiver-shell-plus-one', balance('receiver-1.json', '2'), mismatch_case=1)
        control('other-ecc-seven', balance('sender-1.json', '7'), mismatch_case=1)

        def fuel(root):
            p = root / 'call-4.tsv'
            text = p.read_text()
            changed = text.replace('fuel_budget=1000000000', 'fuel_budget=999999', 1)
            if changed == text:
                fail('call-4.tsv has no expected fuel budget')
            p.write_text(changed)
        control('wrong-fuel-budget', fuel, mismatch_case=4)
        control('missing-raw-input', lambda d: (d / 'sender-1.json').unlink(), 5)

        def ancestry(root):
            p = root / 'journal-4.json'
            d = read(p)
            d['account_state_root'] = '00' * 32
            write(p, d)
        control('mixed-journal-ancestry', ancestry, mismatch_case=4)

        def replay_root(root):
            p = root / 'replay.json'
            d = read(p)
            d['account_state_root'] = '00' * 32
            write(p, d)
        control('wrong-final-replay-root', replay_root, mismatch_case=10)

        def fuel_used(root):
            p = root / 'tests.tsv'
            rows = p.read_text().splitlines(keepends=True)
            value = rows[4].split('fuel_used=', 1)[1].split()[0]
            rows[4] = rows[4].replace(f'fuel_used={value}', f'fuel_used={int(value) + 1}')
            p.write_text(''.join(rows))
        control('guest-replay-fuel-plus-one', fuel_used, mismatch_case=2)

        def preview(root):
            p = root / 'paid.json'
            d = read(p)
            d['memory_payment_preview']['canonical_effects_committed'] = True
            write(p, d)
        control('paid-preview-claimed-committed', preview)

        def late_fee(root):
            p = root / 'journal-9.json'
            d = read(p)
            d['cumulative_fee_shells'] = str(int(d['cumulative_fee_shells']) + 1)
            write(p, d)
        control('late-journal-fee-plus-one', late_fee, mismatch_case=9)
        def execution_status(root):
            p = root / 'call-9.json'
            d = read(p)
            d['status'] = 'failed'
            write(p, d)
        control('late-sdk-execution-status', execution_status, mismatch_case=9)

        # Mutate the supplied router model in private copies, never the report.
        def first_call(file, edit):
            def change(root):
                p = root / file
                d = read(p)
                edit(d['calls'][0])
                write(p, d)
            return change

        control('router-wrong-beneficiary', lambda _: None, mismatch_case=1, router_edit=first_call(
            'local.json', lambda c: c['settlement'].__setitem__('beneficiary', '00' * 32)))
        control('router-wrong-status', lambda _: None, mismatch_case=1, router_edit=first_call(
            'split.json', lambda c: c['settlement'].__setitem__('status', c['settlement']['status'] + 1)))
        def local_credit(c):
            address = c['settlement']['receiver']
            c['accounts'][address]['balances']['2'] += 1
        control('router-wrong-local-credit', lambda _: None, mismatch_case=1, router_edit=first_call('local.json', local_credit))
        control('router-wrong-view', lambda _: None, mismatch_case=1, router_edit=first_call(
            'split.json', lambda c: c['delivery'].__setitem__('view_id', '00' * 32)))
        control('router-wrong-callback', lambda _: None, mismatch_case=1, router_edit=first_call(
            'local.json', lambda c: c['callback'].__setitem__('message_id', '00' * 32)))
        def frozen_recipient(root):
            p = root / 'local.json'
            d = read(p)
            c = d['calls'][-1]
            c['settlement']['status'] = 0
            c['storage']['status'] = 0
            c['storage']['rejection'] = 0
            write(p, d)
        control('late-frozen-recipient-reported-live', lambda _: None, mismatch_case=9, router_edit=frozen_recipient)
    print(f"{result['indexSha256']}  {a.out / 'index.json'}")
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (RuntimeError, OSError, ValueError, KeyError, json.JSONDecodeError, subprocess.TimeoutExpired) as exc:
        print(f'FAIL: {exc}', file=sys.stderr)
        sys.exit(1)
