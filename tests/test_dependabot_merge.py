"""Test the merge decision without credentials or network access."""

import base64
import copy
import json
import re
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import dependabot_merge as policy


def npm_files(version, group="dependencies"):
    manifest = {group: {"example": version}}
    lock = {
        "packages": {
            "": manifest,
            "node_modules/example": {
                "version": version,
                "resolved": f"https://registry.npmjs.org/example/-/example-{version}.tgz",
                "integrity": "sha512-" + "a" * 86 + "==",
            },
        }
    }
    return {"package.json": json.dumps(manifest), "package-lock.json": json.dumps(lock)}


class PatchTests(unittest.TestCase):
    def test_versions_and_sources(self):
        for group in ["dependencies", "devDependencies"]:
            before = npm_files("1.2.3", group)
            after = npm_files("1.2.4", group)
            policy.npm(before, after)
            for version in ["2.0.0", "1.3.0", "1.2.4-beta", "1.2.2", "1.2.3", "^1.2.4"]:
                with (
                    self.subTest(version=version),
                    self.assertRaises(policy.ManualReview),
                ):
                    policy.npm(before, npm_files(version, group))
            for change in [
                {"resolved": "https://example.org/x"},
                {"hasInstallScript": True},
                {"integrity": ""},
            ]:
                lock = json.loads(after["package-lock.json"])
                lock["packages"]["node_modules/example"].update(change)
                with self.assertRaises(policy.ManualReview):
                    policy.npm(before, after | {"package-lock.json": json.dumps(lock)})
            with self.assertRaises(policy.ManualReview):
                policy.npm(
                    before,
                    after
                    | {"package.json": '{"scripts":{},' + after["package.json"][1:]},
                )

    def test_python_group_cannot_hide_a_minor_update(self):
        before = {
            file: Path(file).read_text(encoding="utf8") for file in policy.FILES["uv"]
        }
        project = tomllib.loads(before["pyproject.toml"])
        pins = policy.python_pins(project)

        def bump(files, name, minor=False):
            old = pins[name]
            major, middle, last = map(int, old.split("."))
            new = f"{major}.{middle + int(minor)}.{last + 1}"
            return {
                key: re.sub(
                    rf'(name = "{re.escape(name)}", [^\n]*?specifier = "==){re.escape(old)}"',
                    rf'\g<1>{new}"',
                    value.replace(f"{name}=={old}", f"{name}=={new}"),
                ).replace(
                    f'name = "{name}"\nversion = "{old}"',
                    f'name = "{name}"\nversion = "{new}"',
                )
                for key, value in files.items()
            }

        after = bump(before, "ruff")
        policy.uv(before, after)
        policy.uv(before, bump(after, "av"))
        with self.assertRaises(policy.ManualReview):
            policy.uv(before, bump(after, "av", True))
        with self.assertRaises(policy.ManualReview):
            policy.uv(
                before,
                after
                | {
                    "uv.lock": after["uv.lock"].replace(
                        "files.pythonhosted.org", "example.org"
                    )
                },
            )


class GateTests(unittest.TestCase):
    def setUp(self):
        sha, base = "a" * 40, "b" * 40
        repo = {"full_name": "Example/Media"}
        self.run = {
            "pull_requests": [{"number": 10}],
            "event": "pull_request",
            "head_sha": sha,
            "head_repository": repo,
            "conclusion": "success",
        }
        self.pr = {
            "head": {"sha": sha, "ref": "dependabot/npm_and_yarn/group", "repo": repo},
            "base": {"sha": base, "ref": "main", "repo": repo},
            "user": policy.BOT,
            "draft": False,
            "state": "open",
            "mergeable": True,
            "mergeable_state": "clean",
            "commits": 1,
            "labels": [],
            "changed_files": 2,
        }
        self.files = [
            {"filename": f, "status": "modified"} for f in policy.FILES["npm_and_yarn"]
        ]
        self.commit = {
            "author": policy.BOT,
            "parents": [{"sha": base}],
            "commit": {"verification": {"verified": True}},
        }
        self.responses = {
            "pulls/10": self.pr,
            "pulls/10/files": self.files,
            "commits/" + sha: self.commit,
            "branches/main": {"commit": {"sha": base}},
        }
        for ref, version in [(base, "1.2.3"), (sha, "1.2.4")]:
            for file, content in npm_files(version).items():
                self.responses[f"contents/{file}?ref={ref}"] = {
                    "content": base64.b64encode(content.encode())
                }
        for i, (name, jobs) in enumerate(policy.CHECKS.items()):
            self.responses[
                f"actions/workflows/{name}/runs?event=pull_request&head_sha={sha}"
            ] = {"workflow_runs": [self.run | {"id": i}]}
            self.responses[f"actions/runs/{i}/jobs?filter=latest&per_page=100"] = {
                "jobs": [{"name": j, "conclusion": "success"} for j in jobs]
            }
        self.writes = []

        def fake(path, method="GET", data=None):
            if method == "GET":
                return copy.deepcopy(self.responses[path])
            self.writes.append((method, path, data))
            return {"merged": True, "sha": "c" * 40}

        self.enterContext(patch.dict("os.environ", GITHUB_REPOSITORY=repo["full_name"]))
        self.enterContext(patch.object(policy, "api", side_effect=fake))

    def test_merge_only_the_tested_sha_and_dispatch(self):
        policy.review(self.run)
        self.assertFalse(self.writes)
        policy.review(self.run, merge=True)
        self.assertEqual(
            self.writes,
            [
                ("PUT", "pulls/10/merge", {"merge_method": "squash", "sha": "a" * 40}),
                (
                    "POST",
                    "dispatches",
                    {
                        "event_type": "dependabot-patch-merged",
                        "client_payload": {"sha": "c" * 40},
                    },
                ),
            ],
        )

    def test_holds_and_identity(self):
        for changes in [
            {"user": {"login": "dependabot[bot]", "id": 1}},
            {"draft": True},
            {"commits": 2},
            {"labels": [{"name": "no-automerge"}]},
            {"mergeable_state": "blocked"},
            {"head": self.pr["head"] | {"sha": "d" * 40}},
            {"head": self.pr["head"] | {"ref": "dependabot/docker/node"}},
            {"head": self.pr["head"] | {"repo": {"full_name": "other/fork"}}},
        ]:
            self.responses["pulls/10"] = self.pr | changes
            self.reject()

    def reject(self):
        with self.assertRaises(policy.ManualReview):
            policy.review(self.run, merge=True)
        self.assertFalse(self.writes)

    def test_unexpected_file(self):
        self.files[0]["filename"] = "scripts/cli.ts"
        self.reject()

    def test_unsigned(self):
        self.commit["commit"]["verification"]["verified"] = False
        self.reject()

    def test_stale_main(self):
        self.responses["branches/main"]["commit"]["sha"] = "d" * 40
        self.reject()

    def test_missing_or_failed_checks(self):
        for i in [0, 1]:
            jobs = self.responses[f"actions/runs/{i}/jobs?filter=latest&per_page=100"][
                "jobs"
            ]
            for result in ["failure", "skipped", "cancelled", None]:
                jobs[0]["conclusion"] = result
                self.reject()
            jobs[0]["conclusion"] = "success"
        jobs.clear()
        self.reject()
