"""Exercise the release shell gates without a registry, signing key or token."""

import io
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.name == "posix" and shutil.which("bash"), "Linux release tools")
class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {
            "PATH": f"{self.root}:/usr/bin:/bin",
            "RUNNER_TEMP": str(self.root),
            "GITHUB_OUTPUT": str(self.root / "output"),
            "GITHUB_REPOSITORY": "Example/Media",
            "GITHUB_SHA": "a" * 40,
            "GITHUB_RUN_ID": "25",
            "GITHUB_RUN_ATTEMPT": "1",
        }
        self.digest = "sha256:" + "b" * 64
        self.calls = self.root / "calls"

    def tool(self, name, body):
        path = self.root / name
        path.write_text('#!/bin/bash\necho "$0 $*" >> "$RUNNER_TEMP/calls"\n' + body)
        path.chmod(0o700)

    def invoke(self, script, *args):
        return subprocess.run(
            ["bash", str(Path(f"scripts/{script}.sh").resolve()), *args],
            cwd=self.root,
            env=self.env,
            capture_output=True,
            timeout=10,
            check=False,
        )

    def test_candidate_requires_matching_config(self):
        manifest = json.dumps([{"Config": "blobs/sha256/" + "c" * 64}]).encode()
        with tarfile.open(self.root / "image.tar", "w") as archive:
            item = tarfile.TarInfo("manifest.json")
            item.size = len(manifest)
            archive.addfile(item, io.BytesIO(manifest))
        self.tool(
            "docker",
            """
case "$1" in
image) cat "$RUNNER_TEMP/image.tar" ;;
tag) exit 0 ;;
push) echo "check: digest: $DIGEST size: 123" ;;
buildx) printf '{"config":{"digest":"%s"}}' "$CONFIG" ;;
*) exit 1 ;;
esac
""",
        )
        self.tool(
            "jq",
            """exec python3 -c 'import sys,json; sys.exit(json.load(sys.stdin)["config"]["digest"]!=sys.argv[1])' "$4" """,
        )
        self.env.update(DIGEST=self.digest, CONFIG="sha256:" + "e" * 64)
        self.assertNotEqual(self.invoke("publish-candidate", self.digest).returncode, 0)
        self.assertFalse((self.root / "output").exists())
        self.env["CONFIG"] = "sha256:" + "c" * 64
        self.assertEqual(self.invoke("publish-candidate", self.digest).returncode, 0)
        self.assertIn("digest=" + self.digest, (self.root / "output").read_text())
        self.assertEqual(
            self.invoke("publish-candidate", self.digest, "arm64").returncode, 0
        )
        self.assertIn("push --platform linux/arm64", self.calls.read_text())
        self.assertNotEqual(
            self.invoke("publish-candidate", self.digest, "other").returncode, 0
        )

    def test_index_requires_both_verified_platforms(self):
        self.tool(
            "docker",
            """
case "$3" in
create) exit 0 ;;
inspect) if [[ $5 == --raw ]]; then echo "$INDEX"; else echo "Digest: $DIGEST"; fi ;;
*) exit 1 ;;
esac
""",
        )
        self.env["DIGEST"] = self.digest
        manifests = []
        for arch, char in [("amd64", "a"), ("arm64", "c")]:
            folder = self.root / "reports" / f"platform-{arch}"
            folder.mkdir(parents=True)
            digest = "sha256:" + char * 64
            (folder / f"{arch}.digest").write_text(digest)
            manifests.append(
                {"platform": {"architecture": arch, "os": "linux"}, "digest": digest}
            )
        for invalid in [
            manifests[:1],
            [manifests[0], manifests[0]],
            [manifests[0], manifests[1] | {"digest": self.digest}],
            [*manifests, manifests[1]],
        ]:
            self.env["INDEX"] = json.dumps({"manifests": invalid})
            self.assertNotEqual(self.invoke("publish-index").returncode, 0)
            self.assertFalse((self.root / "output").exists())
        self.env["INDEX"] = json.dumps({"manifests": manifests})
        result = self.invoke("publish-index")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("digest=" + self.digest, (self.root / "output").read_text())
        self.assertNotIn(":latest", self.calls.read_text())

    def test_signature_and_both_attestations_are_required(self):
        args = ("verify-release", "Example/Media", "v2.1.0", self.digest)
        self.tool("cosign", "exit 1")
        self.tool("gh", "exit 0")
        self.assertNotEqual(self.invoke(*args).returncode, 0)
        self.assertNotIn("attestation verify", self.calls.read_text())
        self.tool("cosign", "exit 0")
        self.tool("gh", '[[ "$*" != *cyclonedx* ]]')
        self.assertNotEqual(self.invoke(*args).returncode, 0)
        self.tool("gh", "exit 0")
        self.assertEqual(self.invoke(*args).returncode, 0)
        log = self.calls.read_text()
        self.assertIn("publish.yml@refs/tags/v2.1.0", log)
        self.assertIn("--source-digest " + self.env["GITHUB_SHA"], log)
        self.assertIn("--deny-self-hosted-runners", log)
        self.assertNotEqual(self.invoke(*args[:-1], "latest").returncode, 0)
