#!/usr/bin/env python3
"""Exercise a killed subprocess. No model result is produced by this control."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import signal
import tempfile

import schedules


with tempfile.TemporaryDirectory() as work:
    child = Path(work) / "interrupt"
    child.write_text("#!/bin/sh\nkill -KILL $$\n")
    child.chmod(0o700)
    buffer = io.StringIO()
    with redirect_stdout(buffer):
        status = schedules.main(["--rattle"], model=child)
    report = json.loads(buffer.getvalue())
    if not (status == 5 and not report["explored"] and len(report["omitted"]) == 15
            and report["failure"]["status"] == -signal.SIGKILL):
        raise SystemExit(f"Interrupted child incorrectly counted as coverage {report}")
    print("SIGKILL left all 15 schedules open")
