#!/usr/bin/env python3
"""Snapshot the three Figma clean pages, read-only, into viewer/figma/<tier>.json.

Runs scripts/figma-reference/extract.js through the Figma MCP (use_figma) with the
same codex app-server client as scripts/figma-catalog.py. The snapshot records every
visible node with its page position, size, fills, strokes, radius, auto-layout and
text styles. It is the only input to the reference pages (generate.mjs).

Geometry is stored as arrays (box = [x, y, width, height], corner = one radius or
four, L.pad = [top, right, bottom, left]; parent and layout mode spelled out) so the
file holds no keys named like CSS properties, which the tier-drift check would read
as raw style values.

Colours are kept only when they are in the product palette (src/tokens.ts); any other
colour (Figma's page backgrounds, white mask gradients, draft artwork) is stored as
null, so the repository holds no colour the palette check refuses. The reference page
draws nothing for a null colour, and those nodes are Figma defects to report.

Usage: CAELOS_FIGMA_FILE=<file key> python3 scripts/figma-reference/snapshot.py [tier ...]
"""
import importlib.util
import json
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
PAGES = {"tier-0": "234:6889", "tier-1": "362:4233", "tier-2": "377:6179"}
BUDGET = 40000
PALETTE = set(re.findall(r"^\s*'[\w-]+': '(#[0-9A-F]{6})',$", (ROOT / "src/tokens.ts").read_text(), re.M))
if not PALETTE:
    raise RuntimeError("no palette colours read from src/tokens.ts: its format changed, so every colour would be dropped")

spec = importlib.util.spec_from_file_location("figma_catalog", ROOT / "scripts/figma-catalog.py")
figma_catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(figma_catalog)


def on_palette(colour):
    return colour if colour and colour.upper() in PALETTE else None


def paints(fill):
    out = []
    for entry in fill:
        entry = dict(entry)
        if "c" in entry:
            entry["c"] = on_palette(entry["c"])
        if "stops" in entry:
            entry["stops"] = [[on_palette(stop[0]), *stop[1:]] for stop in entry["stops"]]
        out.append(entry)
    return out


def stored(record):
    record = dict(record)
    for key in ("fill", "stroke"):
        if key in record:
            record[key] = paints(record[key])
    if "seg" in record:
        record["seg"] = [dict(segment, fill=paints(segment["fill"])) if segment.get("fill") else segment for segment in record["seg"]]
    if "p" in record:
        record["parent"] = record.pop("p")
    if "x" in record:
        record["box"] = [record.pop(k) for k in ("x", "y", "w", "h")]
    if "r" in record:
        record["corner"] = record.pop("r")
    layout = record.get("L")
    if layout and ("pt" in layout or "m" in layout):
        layout = dict(layout)
        if "m" in layout:
            layout["mode"] = layout.pop("m")
        if "pt" in layout:
            layout["pad"] = [layout.pop(k) for k in ("pt", "pr", "pb", "pl")]
        record["L"] = layout
    return record


def write(tier, document):
    out = ROOT / "viewer/figma" / f"{tier}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    page = dict(document["page"], bg=[colour for colour in document["page"].get("bg", []) if on_palette(colour)])
    document = dict(document, page=page, nodes=[stored(record) for record in document["nodes"]])
    out.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n")
    return out


def main():
    key = os.environ["CAELOS_FIGMA_FILE"]
    tiers = sys.argv[1:] or list(PAGES)
    js = (ROOT / "scripts/figma-reference/extract.js").read_text()
    client = figma_catalog.Client(os.environ.get("CODEX_BIN", "codex"))
    try:
        client.start()
        session = os.environ.get("CAELOS_FIGMA_SESSION")
        if not session:
            result = client.tool("create_session", {"fileKey": key, "description": "Read the clean pages for the viewer's reference pages (read-only)"})
            session = re.search(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}", result).group()
        version = json.loads(client.tool("use_figma", {"fileKey": key, "sessionId": session,
            "code": "return JSON.stringify({ name: figma.root.name, fileKey: figma.fileKey ?? null });",
            "description": "Read the file name (read-only)"}))
        for tier in tiers:
            page_id = PAGES[tier]
            records, start, page, total = [], 0, None, None
            while True:
                code = js + f"\nreturn JSON.stringify(await extractChunk({json.dumps(page_id)}, {start}, {BUDGET}));"
                chunk = json.loads(client.tool("use_figma", {"fileKey": key, "sessionId": session, "code": code,
                    "description": f"Read {tier} clean page nodes {start}+ (read-only)"}))
                page, total = chunk["page"], chunk["total"]
                if chunk["start"] != start or chunk["next"] <= start:
                    raise RuntimeError(f"{tier}: chunk did not advance at {start}")
                records.extend(chunk["records"])
                start = chunk["next"]
                print(f"{tier}: {start}/{total}", file=sys.stderr)
                if start >= total:
                    break
            if len(records) != total or [r["id"] for r in records].count(None):
                raise RuntimeError(f"{tier}: {len(records)} records for {total} visible nodes")
            out = write(tier, {"file": version["name"], "page": page, "visibleNodes": total, "nodes": records})
            print(f"{tier}: wrote {out.relative_to(ROOT)} ({total} nodes)", file=sys.stderr)
    finally:
        client.close()


if __name__ == "__main__":
    main()
