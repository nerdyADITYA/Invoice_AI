# Aditya: Week 3 eval scoring (plan section 8.2). Sends every labelled invoice in a folder to the AI
# service and reports header / line-item / GST-amount accuracy, accuracy by evidence, latency and tokens.
# Standard library only, so it runs anywhere Python 3.10+ is installed. Usage: see eval/README.md.
import argparse
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

TYPES = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}
GST_AMOUNTS = {"taxable_amount", "cgst", "sgst", "igst", "cess", "grand_total"}


def matches(expected, actual) -> bool:
    if expected is None or actual is None:
        return expected is None and actual is None
    if isinstance(expected, bool) or isinstance(actual, bool):
        return expected == actual
    if isinstance(expected, (int, float)):
        return isinstance(actual, (int, float)) and abs(expected - actual) <= 0.01
    return " ".join(str(expected).split()).casefold() == " ".join(str(actual).split()).casefold()


def extract(url: str, token: str, path: Path) -> dict:
    request = urllib.request.Request(
        f"{url.rstrip('/')}/internal/v1/extract-invoice", data=path.read_bytes(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": TYPES[path.suffix.lower()]},
    )
    with urllib.request.urlopen(request, timeout=900) as res:
        return json.load(res)


def score(label: dict, result: dict, tally: dict) -> list[str]:
    misses = []

    def record(group, key, expected, field):
        ok = matches(expected, field["value"] if field else None)
        tally.setdefault(group, [0, 0])[0] += ok
        tally[group][1] += 1
        # Evidence buckets show whether "found on the page" / "from QR" really means "correct".
        evidence = "qr" if field and field["source"] == "qr" else "found on page" if field and field["bbox"] else "not found"
        if expected is not None and group != "GST amounts":  # GST amounts are already counted under header
            tally.setdefault(f"by evidence: {evidence}", [0, 0])[0] += ok
            tally[f"by evidence: {evidence}"][1] += 1
        if not ok and group != "GST amounts":
            misses.append(f"{key}: expected {expected!r}, got {field['value'] if field else None!r}")

    for key, expected in label.items():
        if key == "line_items":
            continue
        record("header", key, expected, result["header"].get(key))
        if key in GST_AMOUNTS:
            record("GST amounts", key, expected, result["header"].get(key))
    predicted = result["lineItems"]
    for i, line in enumerate(label.get("line_items", [])):
        for key, expected in line.items():
            record("line items", f"line {i + 1}.{key}", expected, predicted[i].get(key) if i < len(predicted) else None)
    return misses


def main() -> int:
    parser = argparse.ArgumentParser(description="Score AI extraction against hand-labelled invoices.")
    parser.add_argument("folder", type=Path, help="folder with invoice files and a same-named .json label for each")
    parser.add_argument("--url", default=os.environ.get("AI_SERVICE_URL", "http://127.0.0.1:18000"))
    parser.add_argument("--limit", type=int, default=0, help="score only the first N invoices (quick check)")
    args = parser.parse_args()
    token = os.environ.get("AI_SERVICE_TOKEN")
    if not token:
        sys.exit("Set AI_SERVICE_TOKEN (same value as in .env)")

    files = sorted(p for p in args.folder.iterdir() if p.suffix.lower() in TYPES and p.with_suffix(".json").exists())
    if args.limit:
        files = files[: args.limit]
    if not files:
        sys.exit(f"No invoice files with .json labels found in {args.folder}")

    tally, durations, tokens, failures, report = {}, [], [], 0, []
    for n, path in enumerate(files, 1):
        label = json.loads(path.with_suffix(".json").read_text(encoding="utf-8"))
        started = time.monotonic()
        try:
            result = extract(args.url, token, path)
        except (urllib.error.URLError, TimeoutError) as err:
            failures += 1
            print(f"[{n}/{len(files)}] {path.name}: FAILED {err}")
            report.append({"file": path.name, "error": str(err)})
            continue
        durations.append(time.monotonic() - started)
        tokens.append(result["usage"]["inputTokens"] + result["usage"]["outputTokens"])
        misses = score(label, result, tally)
        print(f"[{n}/{len(files)}] {path.name}: {len(misses)} miss(es) in {durations[-1]:.0f}s")
        report.append({"file": path.name, "engine": result["engine"], "misses": misses, "usage": result["usage"]})

    print("\nAccuracy")
    for group, (ok, total) in sorted(tally.items()):
        print(f"  {group:28} {ok:5}/{total:<5} {100 * ok / total:6.1f}%")
    if durations:
        p95 = sorted(durations)[max(0, round(0.95 * len(durations)) - 1)]
        print(f"\nLatency  median {statistics.median(durations):.0f}s  p95 {p95:.0f}s   tokens/invoice  median {statistics.median(tokens):.0f}")
    print(f"Failed   {failures}/{len(files)}")

    out = Path(__file__).parent / "results" / f"eval-{time.strftime('%Y%m%d-%H%M%S')}.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps({"accuracy": tally, "files": report}, indent=2), encoding="utf-8")
    print(f"Details  {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
