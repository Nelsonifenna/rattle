"""Replay a real window against a local provider that retained no older blocks."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
import sys
from threading import Thread


def run(driver, root, name="retained"):
    bundle = root / "account"
    rpc = bundle / "captures/000/rpc"
    saved = json.loads((bundle / "report.json").read_bytes())
    pages = sorted(rpc.glob("*.response.json"))
    short = name != "retained"
    if short:
        pages = pages[:2]
    first = saved["selection"]["from"] if name == "short" else saved["coverage"]["oldestCaptured"] - 1
    requests = []

    class Provider(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            i = len(requests)
            requests.append(body)
            if i < len(pages):
                response = pages[i].read_bytes()
                if short and i == len(pages) - 1:
                    page = json.loads(response)
                    page["data"]["blockchain"]["blocks"]["pageInfo"]["hasPreviousPage"] = False
                    response = json.dumps(page).encode()
            else:
                response = json.dumps({"data": {"blockchain": {"blocks": {
                    "pageInfo": {"hasPreviousPage": False, "startCursor": None},
                    "edges": []}}}}).encode()
            self.send_response(200)
            self.end_headers()
            self.wfile.write(response)

    out = root / name
    with HTTPServer(("127.0.0.1", 0), Provider) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            result = subprocess.run([
                driver, "inspect", "avm", "--account", saved["selection"]["id"],
                "--endpoint", f"http://127.0.0.1:{server.server_port}",
                "--network", saved["network"], "--genesis", saved["genesis"],
                "--system-minters", bundle / "system-minters.txt",
                "--from", str(first),
                "--to", str(saved["selection"]["to"]), "--out", out,
            ], stdout=subprocess.PIPE)
        finally:
            server.shutdown()
            thread.join()
    expected = [json.loads(p.read_bytes())["body"] for p in sorted(rpc.glob("*.request.json"))]
    if short:
        if requests != expected[:2]:
            raise SystemExit("Expected exactly two retained pages")
    elif requests[:-1] != expected:
        raise SystemExit("Expected one exhausted window after the recorded pages")
    report = json.loads(result.stdout)
    uncovered = name != "short"
    if (result.returncode != (5 if uncovered else 0)
            or report.get("coverage", {}).get("captures") != 1
            or any(g["code"] == "WINDOW_START_UNCOVERED" for g in report["gaps"]) != uncovered
            or not set(saved["graph"]["messageIds"]) <= set(report["graph"]["messageIds"])):
        raise SystemExit(f"Unexpected coverage for {name}")
    if short:
        snapshot = json.loads((out / "captures/000/snapshot.json").read_bytes())
        if snapshot["window"]["count"] != 100 or len(snapshot["blocks"]) != 100:
            raise SystemExit("Expected 100 retained blocks")
    (root / f"{name}.json").write_bytes(result.stdout)


if __name__ == "__main__":
    for case in ("retained", "short", "short-partial"):
        run(sys.argv[1], Path(sys.argv[2]), case)
