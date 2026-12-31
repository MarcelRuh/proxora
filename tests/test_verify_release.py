"""Offline tests for the release scripts: python3 -m unittest discover -s tests -p 'test_*.py'

Needs `minisign`. Uses throwaway keys, a fake `gh` and a local web server; nothing leaves the machine.
"""
import base64
import functools
import hashlib
import http.server
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import threading
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
VERSION = "9.8.7"
TAG = f"v{VERSION}"

FAKE_GH = f"""#!{sys.executable}
import os, shutil, sys
from pathlib import Path
state = Path(os.environ["FAKE_GH_STATE"])
with (state / "calls").open("a") as calls:
    calls.write(sys.argv[2] + "\\n")
if not (state / "release.json").exists():
    sys.exit("release not found")
if sys.argv[2] == "view":
    print((state / "release.json").read_text())
else:
    shutil.copytree(state / "assets", sys.argv[sys.argv.index("-D") + 1], dirs_exist_ok=True)
"""


def load_module():
    spec = importlib.util.spec_from_file_location("verify_release", SCRIPTS / "verify-release.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = load_module()
BUNDLES = release.signed_bundles(VERSION)


class ReleaseTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which("minisign"):
            raise RuntimeError("these tests need minisign")
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cls.template = cls.root / "template"
        cls.template.mkdir()
        for key in ("release", "other"):
            cls.minisign("-G", "-W", "-p", cls.root / f"{key}.pub", "-s", cls.root / f"{key}.key")
        cls.config = cls.root / "tauri.conf.json"
        public_key = base64.b64encode((cls.root / "release.pub").read_bytes()).decode()
        cls.config.write_text(json.dumps({"plugins": {"updater": {"pubkey": public_key}}}))
        for name in release.packages(VERSION):
            path = cls.template / name
            path.write_bytes(name.encode())
            os.truncate(path, release.MIN_PACKAGE_BYTES)
        for name in BUNDLES.values():
            cls.sign(cls.template, name)
        cls.build_manifest(cls.template)

        gh = cls.root / "bin" / "gh"
        gh.parent.mkdir()
        gh.write_text(FAKE_GH)
        gh.chmod(0o755)

    def setUp(self):
        tmp = TemporaryDirectory(dir=self.root)
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name)
        self.dist = self.state / "assets"
        shutil.copytree(self.template, self.dist)

    @staticmethod
    def minisign(*args):
        subprocess.run(["minisign", *map(str, args)], check=True, capture_output=True)

    @classmethod
    def sign(cls, directory, name, key="release"):
        signature = directory / f"{name}.sig"
        cls.minisign("-S", "-s", cls.root / f"{key}.key", "-m", directory / name, "-x", signature)
        signature.write_text(base64.b64encode(signature.read_bytes()).decode())

    @staticmethod
    def build_manifest(directory, *args):
        command = [sys.executable, SCRIPTS / "desktop-latest-json.py", TAG, "--dir", directory, *args]
        return subprocess.run(command, check=True, capture_output=True, text=True)

    def edit_manifest(self, change):
        path = self.dist / "latest.json"
        manifest = json.loads(path.read_text())
        change(manifest)
        path.write_text(json.dumps(manifest))

    def publish(self, change=lambda assets: None):
        """Describe the current files the way GitHub would, then let the test break something."""
        assets = {
            path.name: {
                "name": path.name,
                "size": path.stat().st_size,
                "state": "uploaded",
                "digest": "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest(),
            }
            for path in self.dist.iterdir()
        }
        change(assets)
        (self.state / "release.json").write_text(json.dumps({"tagName": TAG, "assets": list(assets.values())}))

    def verify(self, *args, path=None):
        env = {
            **os.environ,
            "FAKE_GH_STATE": str(self.state),
            "PATH": path or f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}",
        }
        command = [sys.executable, SCRIPTS / "verify-release.py", TAG, "--config", self.config, *args]
        return subprocess.run(command, capture_output=True, text=True, env=env, check=False)

    def gh_calls(self):
        calls = self.state / "calls"
        return calls.read_text().split() if calls.exists() else []

    def assert_ok(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)

    def assert_rejected(self, result, *messages):
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        for message in messages:
            self.assertIn(message, result.stderr)

    def verify_local(self, **kwargs):
        return self.verify("--local", "--dir", self.dist, **kwargs)


class InventoryTest(unittest.TestCase):
    def test_fifteen_files_six_signatures_six_platforms(self):
        files = release.expected_files(VERSION)
        self.assertEqual(len(files), 15)
        self.assertEqual(sum(name.endswith(".sig") for name in files), 6)
        self.assertEqual(len(release.expected_platforms(VERSION, "o/r")), 6)

    def test_tag_must_be_a_plain_version(self):
        for tag in ("9.8.7", "v9.8", "v9.8.7-rc1", "v9.8.7\n", "latest"):
            with self.subTest(tag=tag), self.assertRaises(release.ReleaseError):
                release.version_of(tag)

    def test_repository_config_has_a_usable_updater_key(self):
        self.assertRegex(release.updater_public_key(release.TAURI_CONFIG), r"^RW[A-Za-z0-9+/]{54}$")


class LocalFilesTest(ReleaseTest):
    def test_complete_release_passes_without_github(self):
        self.assert_ok(self.verify_local())
        self.assertEqual(self.gh_calls(), [])

    def test_each_missing_file_is_named(self):
        for name in sorted(release.expected_files(VERSION)):
            with self.subTest(name=name):
                moved = self.state / "moved"
                (self.dist / name).rename(moved)
                self.assert_rejected(self.verify_local(), f"missing {name}")
                moved.rename(self.dist / name)

    def test_unexpected_and_truncated_files(self):
        (self.dist / "proxora-9.8.6.apk").write_bytes(b"old")
        os.truncate(self.dist / f"proxora-{VERSION}.apk", 10)
        self.assert_rejected(self.verify_local(), "unexpected proxora-9.8.6.apk", "is too small (10 bytes)")

    def test_tampered_bundle_is_rejected(self):
        for name in BUNDLES.values():
            with self.subTest(name=name), (self.dist / name).open("r+b") as file:
                file.write(b"X")
                file.flush()
                self.assert_rejected(self.verify_local(), f"signatures: {name}")
                file.seek(0)
                file.write(name[:1].encode())

    def test_msi_signature_is_checked_although_the_manifest_does_not_list_it(self):
        shutil.copy(self.dist / f"{BUNDLES['nsis']}.sig", self.dist / f"{BUNDLES['msi']}.sig")
        self.assert_rejected(self.verify_local(), f"signatures: {BUNDLES['msi']}")

    def test_signature_from_another_key(self):
        self.sign(self.dist, BUNDLES["deb"], key="other")
        self.build_manifest(self.dist)
        self.assert_rejected(self.verify_local(), f"signatures: {BUNDLES['deb']}")

    def test_signature_that_is_not_base64(self):
        (self.dist / f"{BUNDLES['msi']}.sig").write_text("not a signature")
        self.assert_rejected(self.verify_local(), f"{BUNDLES['msi']}.sig is not a Tauri signature")

    def test_missing_minisign_is_an_error(self):
        self.assert_rejected(self.verify_local(path=str(self.root / "bin")), "minisign is not installed")


class ManifestTest(ReleaseTest):
    def test_each_platform_is_required(self):
        original = (self.dist / "latest.json").read_text()
        for key in release.PLATFORMS:
            with self.subTest(platform=key):
                self.edit_manifest(lambda m, key=key: m["platforms"].pop(key))
                self.assert_rejected(self.verify_local(), f"missing platform {key}")
                (self.dist / "latest.json").write_text(original)

    def test_wrong_contents_are_reported_together(self):
        def change(manifest):
            manifest["version"] = "9.8.6"
            manifest["pub_date"] = "2026-01-01T00:00:00"
            manifest["platforms"]["linux-riscv64"] = {}
            manifest["platforms"]["linux-x86_64"]["url"] = "https://example.com/x.AppImage"
            manifest["platforms"]["windows-x86_64"]["signature"] = "other"

        self.edit_manifest(change)
        self.assert_rejected(
            self.verify_local(),
            "version is '9.8.6'",
            "pub_date has no time zone",
            "unexpected platform linux-riscv64",
            "linux-x86_64: url is",
            f"windows-x86_64: signature differs from {BUNDLES['nsis']}.sig",
        )

    def test_unusable_manifest(self):
        for content in ("", "[]", "{}", '{"platforms": null, "pub_date": "x"}'):
            with self.subTest(content=content):
                (self.dist / "latest.json").write_text(content or " ")
                self.assert_rejected(self.verify_local(), "latest.json is unusable")

    def test_generator_shortens_notes_and_needs_every_signature(self):
        notes = self.state / "notes.md"
        notes.write_text("ä" * 2000)
        self.build_manifest(self.dist, "--notes-file", notes)
        self.assertEqual(len(json.loads((self.dist / "latest.json").read_text())["notes"]), 800)
        self.assert_ok(self.verify_local())
        (self.dist / f"{BUNDLES['rpm']}.sig").unlink()
        with self.assertRaises(subprocess.CalledProcessError) as failed:
            self.build_manifest(self.dist)
        self.assertIn(f"{BUNDLES['rpm']}.sig"[:-4], failed.exception.stderr)


class GitHubTest(ReleaseTest):
    def test_uploaded_release_passes(self):
        self.publish()
        self.assert_ok(self.verify("--dir", self.dist))
        self.assertEqual(self.gh_calls(), ["view"])

    def test_release_is_downloaded_without_a_folder(self):
        self.publish()
        self.assert_ok(self.verify())
        self.assertEqual(self.gh_calls(), ["view", "download"])

    def test_incomplete_release_stops_before_the_download(self):
        apk, dmg = (name.format(v=VERSION) for name in release.UNSIGNED_PACKAGES)

        def change(assets):
            del assets[apk], assets[dmg]
            assets[BUNDLES["msi"]]["digest"] = None
            assets[BUNDLES["deb"]]["state"] = "starter"

        self.publish(change)
        self.assert_rejected(
            self.verify(),
            f"missing {apk}",
            f"missing {dmg}",
            f"{BUNDLES['msi']} has no SHA-256 digest",
            f"{BUNDLES['deb']} is not fully uploaded",
        )
        self.assertEqual(self.gh_calls(), ["view"])

    def test_upload_that_differs_from_the_build(self):
        apk, dmg = (name.format(v=VERSION) for name in release.UNSIGNED_PACKAGES)

        def change(assets):
            assets[apk]["digest"] = "sha256:" + "0" * 64
            assets[dmg]["size"] += 1

        self.publish(change)
        self.assert_rejected(
            self.verify("--dir", self.dist),
            f"{apk}: SHA-256 differs",
            f"{dmg}: size differs",
        )

    def test_release_lookup_failure(self):
        self.assert_rejected(self.verify(), "GitHub release: release not found")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class SmokeTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        handler = functools.partial(QuietHandler, directory=tmp.name)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{server.server_port}"
        (self.root / "app.exe").write_bytes(b"x")

    def smoke(self, tag, file="app.exe"):
        manifest = {"version": VERSION, "platforms": {"windows-x86_64": {"url": f"{self.base}/{file}"}}}
        (self.root / "latest.json").write_text(json.dumps(manifest))
        env = {
            **os.environ,
            "UPDATER_ENDPOINT": f"{self.base}/latest.json",
            "SMOKE_ATTEMPTS": "2",
            "SMOKE_DELAY": "0",
        }
        command = ["bash", SCRIPTS / "desktop-updater-smoke.sh", *([tag] if tag else [])]
        return subprocess.run(command, capture_output=True, text=True, env=env, check=False)

    def test_published_update(self):
        for tag in (TAG, ""):
            with self.subTest(tag=tag):
                result = self.smoke(tag)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("ok: app.exe", result.stdout)

    def test_old_version_and_missing_file(self):
        result = self.smoke("v9.9.9")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"offers '{VERSION}', expected '9.9.9'", result.stderr)
        self.assertNotEqual(self.smoke(TAG, file="missing.exe").returncode, 0)


if __name__ == "__main__":
    unittest.main()
