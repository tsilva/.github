"""Advisory measurements of the final prebuilt tree. Never interpret caller code."""

import json
import os
from pathlib import Path
import re
import stat

KEY = "prebuiltBytesV1"
LABELS = ("Total", "Static", "Functions directory", "Largest Node.js", "Largest Python", "Largest other")
LIMITS = (100, 25, None, 5, 30, None)  # decimal MB, internal review thresholds


def runtime(bundle):
    path = bundle / ".vc-config.json"
    try:
        info = path.lstat()
        if stat.S_ISREG(info.st_mode) and info.st_size <= 65536:
            value = json.loads(path.read_bytes())
            name = value.get("runtime") if isinstance(value, dict) else None
            if isinstance(name, str):
                if name.startswith("nodejs"):
                    return 3
                if name.startswith("python"):
                    return 4
    except (OSError, ValueError, RecursionError):
        pass
    return 5


def measure(root):
    """Count regular files once per archive path, skipping symlink aliases."""
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError("Invalid output root")
    sizes = [0] * len(LABELS)
    counts = [0, 0, 0]
    bundles = {}
    pending = [(root, None, None)]
    while pending:
        directory, section, bundle = pending.pop()
        for path in directory.iterdir():
            part = {"static": 1, "functions": 2}.get(path.name) if directory == root else section
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                child = bundle
                if part == 2 and bundle is None and path.name.endswith(".func"):
                    child = path
                    bundles[child] = 0
                pending.append((path, part, child))
            elif stat.S_ISREG(info.st_mode):
                sizes[0] += info.st_size
                if part:
                    sizes[part] += info.st_size
                if bundle is not None:
                    bundles[bundle] += info.st_size
    for bundle, size in bundles.items():
        index = runtime(bundle)
        sizes[index] = max(sizes[index], size)
        counts[index - 3] += 1
    return tuple(sizes), tuple(counts)


def baseline(record):
    if not isinstance(record, dict) or record.get("prebuilt") is not True:
        return None
    meta = record.get("meta")
    raw = meta.get(KEY) if isinstance(meta, dict) else None
    if not isinstance(raw, str) or not re.fullmatch(r"[0-9]{1,10}(?:-[0-9]{1,10}){5}", raw):
        return None
    values = tuple(map(int, raw.split("-")))
    if values[0] and values[1] + values[2] <= values[0] and sum(values[3:]) <= values[2]:
        return values
    return None


def report(sizes, previous, label, counts):
    """Use only the already verified live target. No names or provider text in output."""
    old = baseline(previous)
    lines = [f"### {label} prebuilt output", "", "Uncompressed decimal MB before provider processing.", ""]
    lines.extend([f"Candidate includes {counts[0]} Node.js, {counts[1]} Python and {counts[2]} other bundles.", ""])
    if old is None:
        lines.extend(["Live baseline unavailable. This build records a new measurement.", ""])
    lines.extend(["| Category | Candidate MB | Live MB | Change | Review above MB |",
                  "| --- | ---: | ---: | ---: | ---: |"])
    for i, (name, value, limit) in enumerate(zip(LABELS, sizes, LIMITS, strict=True)):
        live = delta = "n/a"
        if old is not None:
            live = f"{old[i] / 1e6:.3f}"
            diff = value - old[i]
            delta = f"{diff:+,} B"
            if old[i]:
                delta += f" ({100 * diff / old[i]:+.1f}%)"
            elif value:
                delta += " (new)"
        lines.append(f"| {name} | {value / 1e6:.3f} | {live} | {delta} | {limit or 'n/a'} |")
        # Flag material regressions below the absolute budgets too. Require
        # both thresholds to keep tiny files and routine bundle jitter quiet.
        if old is not None and diff >= 1_000_000 and diff * 10 >= old[i]:
            print(f"::warning::{name} grew by {diff:,} bytes against live")
            lines[-1] = lines[-1].replace(f"| {delta} |", f"| **{delta}** |")
        if limit and value > limit * 1_000_000:
            warning = f"{name} exceeds {limit} MB ({value:,} bytes)"
            print("::warning::" + warning)
            lines[-1] = lines[-1].replace(f"| {name} |", f"| **{name} (over)** |")
    text = "\n".join(lines) + "\n"
    print(text)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as summary:
            print(text, file=summary)


def collect(root):
    # Never make telemetry a release gate. Only generated integers cross into CLI arguments.
    try:
        return measure(root)
    except (OSError, ValueError, RecursionError):
        print("::warning::Prebuilt size measurement unavailable")
        return None


def arguments(measurement, previous, label="Production"):
    if measurement is None:
        return []
    sizes, counts = measurement
    try:
        report(sizes, previous, label, counts)
    except (OSError, ValueError):
        print("::warning::Prebuilt size summary unavailable")
    return ["--meta", KEY + "=" + "-".join(map(str, sizes))]
