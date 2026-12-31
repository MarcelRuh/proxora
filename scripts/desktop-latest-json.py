#!/usr/bin/env python3
"""Write the Tauri updater manifest (latest.json) from the .sig files in a release folder.

Usage: scripts/desktop-latest-json.py v2.7.10 --dir dist [--notes-file notes.md]

Works offline. Fails when the signature of any updater platform is missing.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
from datetime import datetime, timezone
from pathlib import Path

MAX_NOTES = 800  # the updater dialog shows only a short text


def load_verify_release():
    """File names and platforms are defined once, in verify-release.py."""
    spec = importlib.util.spec_from_file_location("verify_release", Path(__file__).with_name("verify-release.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main() -> int:
    release = load_verify_release()
    parser = argparse.ArgumentParser(description="Write latest.json for the desktop updater.")
    parser.add_argument("tag", help="release tag, e.g. v2.7.10")
    parser.add_argument("--dir", type=Path, required=True, help="folder with the .sig files; latest.json goes there")
    parser.add_argument("--repo", default=release.DEFAULT_REPO)
    parser.add_argument("--notes-file", type=Path)
    args = parser.parse_args()

    try:
        version = release.version_of(args.tag)
    except release.ReleaseError as err:
        raise SystemExit(f"error: {err}") from None
    expected = release.expected_platforms(version, args.repo)
    unsigned = sorted({name for name, _ in expected.values() if not (args.dir / f"{name}.sig").is_file()})
    if unsigned:
        raise SystemExit(f"error: no signature for {', '.join(unsigned)}")

    notes = args.notes_file.read_text(encoding="utf-8").strip() if args.notes_file else ""
    manifest = {
        "version": version,
        "notes": notes if len(notes) <= MAX_NOTES else notes[: MAX_NOTES - 1] + "…",
        "pub_date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "platforms": {
            key: {"signature": release.read_signature(args.dir, name), "url": url}
            for key, (name, url) in expected.items()
        },
    }
    out = args.dir / release.MANIFEST
    out.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
