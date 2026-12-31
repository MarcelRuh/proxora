#!/usr/bin/env python3
"""Check that a release is complete and correctly signed before it is published.

Usage:
  scripts/verify-release.py v2.7.10 --dir dist --local   files only, before the upload
  scripts/verify-release.py v2.7.10 --dir dist           files + what GitHub stored
  scripts/verify-release.py v2.7.10                      download the release, then the same checks

Checks the exact file list, sizes, GitHub's SHA-256 digests, the minisign signature of every
desktop bundle against the updater key in tauri.conf.json, and every latest.json entry.
Needs `minisign`, and `gh` unless --local is given. Exits 1 on the first stage with a problem.
"""
from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory

DEFAULT_REPO = "MarcelRuh/proxora"
TAURI_CONFIG = Path(__file__).resolve().parent.parent / "desktop/src-tauri/tauri.conf.json"
MANIFEST = "latest.json"
MIN_PACKAGE_BYTES = 1_000_000

# Desktop bundles that ship with a .sig file.
SIGNED_BUNDLES = {
    "appimage": "Proxora_{v}_amd64.AppImage",
    "deb": "Proxora_{v}_amd64.deb",
    "rpm": "Proxora-{v}-1.x86_64.rpm",
    "msi": "Proxora_{v}_x64_en-US.msi",
    "nsis": "Proxora_{v}_x64-setup.exe",
    "macos": "Proxora_{v}_universal.app.tar.gz",
}
UNSIGNED_PACKAGES = ("proxora-{v}.apk", "Proxora_{v}_universal.dmg")
# Updater platform -> bundle. The universal macOS build serves both architectures.
PLATFORMS = {
    "linux-x86_64": "appimage",
    "linux-x86_64-deb": "deb",
    "linux-x86_64-rpm": "rpm",
    "windows-x86_64": "nsis",
    "darwin-aarch64": "macos",
    "darwin-x86_64": "macos",
}


class ReleaseError(Exception):
    """One or more problems found in the same stage."""

    def __init__(self, stage: str, problems: list[str]):
        super().__init__(f"{stage}: " + "; ".join(problems))
        self.stage = stage
        self.problems = problems


def require(stage: str, problems: list[str]) -> None:
    if problems:
        raise ReleaseError(stage, problems)
    print(f"ok: {stage}")


def version_of(tag: str) -> str:
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ReleaseError("tag", [f"{tag!r} is not vX.Y.Z"])
    return tag[1:]


def signed_bundles(version: str) -> dict[str, str]:
    return {kind: name.format(v=version) for kind, name in SIGNED_BUNDLES.items()}


def packages(version: str) -> set[str]:
    return {*signed_bundles(version).values(), *(n.format(v=version) for n in UNSIGNED_PACKAGES)}


def expected_files(version: str) -> set[str]:
    signatures = {f"{name}.sig" for name in signed_bundles(version).values()}
    return packages(version) | signatures | {MANIFEST}


def expected_platforms(version: str, repo: str) -> dict[str, tuple[str, str]]:
    """Updater platform -> (file name, download URL)."""
    bundles = signed_bundles(version)
    base = f"https://github.com/{repo}/releases/download/v{version}"
    return {key: (bundles[kind], f"{base}/{bundles[kind]}") for key, kind in PLATFORMS.items()}


def check_inventory(sizes: dict[str, int], version: str) -> list[str]:
    expected = expected_files(version)
    problems = [f"missing {name}" for name in sorted(expected - sizes.keys())]
    problems += [f"unexpected {name}" for name in sorted(sizes.keys() - expected)]
    for name in sorted(expected & sizes.keys()):
        minimum = MIN_PACKAGE_BYTES if name in packages(version) else 1
        if sizes[name] < minimum:
            problems.append(f"{name} is too small ({sizes[name]} bytes)")
    return problems


def sha256(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def github_assets(tag: str, repo: str) -> list[dict]:
    result = subprocess.run(
        ["gh", "release", "view", tag, "-R", repo, "--json", "tagName,assets"],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        raise ReleaseError("GitHub release", [result.stderr.strip() or "gh failed"])
    release = json.loads(result.stdout)
    if release["tagName"] != tag:
        raise ReleaseError("GitHub release", [f"got {release['tagName']} instead of {tag}"])
    return release["assets"]


def check_github_metadata(assets: list[dict]) -> list[str]:
    problems = []
    for asset in assets:
        if asset.get("state") != "uploaded":
            problems.append(f"{asset['name']} is not fully uploaded ({asset.get('state')})")
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", asset.get("digest") or ""):
            problems.append(f"{asset['name']} has no SHA-256 digest on GitHub")
    return problems


def check_github_digests(assets: list[dict], directory: Path) -> list[str]:
    problems = []
    for asset in assets:
        path = directory / asset["name"]
        if asset["size"] != path.stat().st_size:
            problems.append(f"{path.name}: size differs from GitHub")
        elif asset["digest"] != f"sha256:{sha256(path)}":
            problems.append(f"{path.name}: SHA-256 differs from GitHub")
    return problems


def check_manifest(directory: Path, version: str, repo: str) -> list[str]:
    try:
        manifest = json.loads((directory / MANIFEST).read_text(encoding="utf-8"))
        platforms = dict(manifest["platforms"])
        published = datetime.fromisoformat(manifest["pub_date"])
    except (ValueError, KeyError, TypeError) as err:
        return [f"{MANIFEST} is unusable: {err!r}"]
    problems = []
    if manifest.get("version") != version:
        problems.append(f"version is {manifest.get('version')!r}, expected {version!r}")
    if published.tzinfo is None:
        problems.append("pub_date has no time zone")
    expected = expected_platforms(version, repo)
    problems += [f"missing platform {key}" for key in expected if key not in platforms]
    problems += [f"unexpected platform {key}" for key in platforms if key not in expected]
    for key, (name, url) in expected.items():
        entry = platforms.get(key)
        if not isinstance(entry, dict):
            continue
        if entry.get("url") != url:
            problems.append(f"{key}: url is {entry.get('url')!r}, expected {url!r}")
        if entry.get("signature") != read_signature(directory, name):
            problems.append(f"{key}: signature differs from {name}.sig")
    return problems


def read_signature(directory: Path, name: str) -> str:
    return (directory / f"{name}.sig").read_text(encoding="utf-8", errors="replace").strip()


def updater_public_key(config: Path) -> str:
    encoded = json.loads(config.read_text(encoding="utf-8"))["plugins"]["updater"]["pubkey"]
    return base64.b64decode(encoded, validate=True).decode().strip().splitlines()[-1]


def check_signatures(directory: Path, version: str, config: Path) -> list[str]:
    minisign = shutil.which("minisign")
    if not minisign:
        return ["minisign is not installed"]
    public_key = updater_public_key(config)
    problems = []
    with TemporaryDirectory() as tmp:
        decoded = Path(tmp) / "bundle.minisig"
        for name in signed_bundles(version).values():
            try:
                # Tauri stores the minisign file base64-encoded.
                decoded.write_bytes(base64.b64decode(read_signature(directory, name), validate=True))
            except (binascii.Error, ValueError):
                problems.append(f"{name}.sig is not a Tauri signature")
                continue
            command = [minisign, "-V", "-q", "-P", public_key, "-m", str(directory / name), "-x", str(decoded)]
            result = subprocess.run(command, capture_output=True, text=True, check=False)
            if result.returncode:
                detail = (result.stderr or result.stdout).strip()
                problems.append(f"{name}: {detail or 'signature verification failed'}")
    return problems


def verify_directory(directory: Path, version: str, repo: str, config: Path, assets: list[dict] | None) -> None:
    """Cheapest checks first, so a broken release stops before anything is hashed."""
    sizes = {p.name: p.stat().st_size if p.is_file() else 0 for p in directory.iterdir()}
    require("local files", check_inventory(sizes, version))
    require(MANIFEST, check_manifest(directory, version, repo))
    if assets is not None:
        require("GitHub SHA-256", check_github_digests(assets, directory))
    require("signatures", check_signatures(directory, version, config))


def verify(tag: str, repo: str, directory: Path | None, local: bool, config: Path) -> None:
    version = version_of(tag)
    assets = None
    if not local:
        assets = github_assets(tag, repo)
        sizes = {asset["name"]: asset["size"] for asset in assets}
        require("GitHub files", check_inventory(sizes, version) + check_github_metadata(assets))
    if directory:
        verify_directory(directory, version, repo, config, assets)
        return
    with TemporaryDirectory(prefix="proxora-release-") as tmp:
        result = subprocess.run(["gh", "release", "download", tag, "-R", repo, "-D", tmp], check=False)
        if result.returncode:
            raise ReleaseError("download", [f"gh exited with {result.returncode}"])
        verify_directory(Path(tmp), version, repo, config, assets)


def main() -> int:
    parser = argparse.ArgumentParser(description="Check a release before it is published.")
    parser.add_argument("tag", help="release tag, e.g. v2.7.10")
    parser.add_argument("--repo", default=DEFAULT_REPO)
    parser.add_argument("--dir", type=Path, help="folder with the release files (default: download them)")
    parser.add_argument("--local", action="store_true", help="do not ask GitHub; needs --dir")
    parser.add_argument("--config", type=Path, default=TAURI_CONFIG, help="tauri.conf.json with the updater key")
    args = parser.parse_args()
    if args.local and not args.dir:
        parser.error("--local needs --dir")
    if args.dir and not args.dir.is_dir():
        parser.error(f"{args.dir} is not a folder")
    try:
        verify(args.tag, args.repo, args.dir, args.local, args.config)
    except ReleaseError as err:
        for problem in err.problems:
            print(f"error: {err.stage}: {problem}", file=sys.stderr)
        return 1
    print(f"Release {args.tag} is complete.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
