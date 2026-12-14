"""Review signed Dependabot changes as data. Never run code from a PR."""

import base64
import json
import os
import re
import subprocess
import sys
import tomllib
from pathlib import Path

BOT = {"login": "dependabot[bot]", "id": 49699333}
FILES = {
    "npm_and_yarn": ("package.json", "package-lock.json"),
    "uv": ("pyproject.toml", "uv.lock"),
}
CHECKS = {
    "ci.yml": {
        "checks (24)",
        "checks (26)",
        "container (full)",
        "container (compact)",
        "secrets",
    },
    "docker-publish.yml": {"arm-preview"},
}


class ManualReview(Exception):
    """The change must remain open."""


def require(ok, reason):
    if not ok:
        raise ManualReview(reason)


def patch(old, new):
    pattern = r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    a, b = (re.fullmatch(pattern, v, re.ASCII) for v in (old, new))
    require(
        a and b and a.groups()[:2] == b.groups()[:2] and int(a[3]) < int(b[3]),
        "Not a stable patch",
    )


def npm(before, after):
    first, last = [json.loads(v["package.json"]) for v in (before, after)]
    old, new = [json.loads(v["package-lock.json"]) for v in (before, after)]
    locked, updated = old.pop("packages"), new.pop("packages")
    require(old == new and locked.keys() == updated.keys(), "Lock structure changed")
    changed = set()
    for group in ("dependencies", "devDependencies"):
        a, b = first.pop(group, {}), last.pop(group, {})
        require(a.keys() == b.keys(), "Dependencies added or removed")
        for root, versions in [(locked[""], a), (updated[""], b)]:
            require(root.pop(group, {}) == versions, "Lock pins differ")
        for name in a:
            if a[name] != b[name]:
                patch(a[name], b[name])
                changed.add("node_modules/" + name)
                require(
                    updated["node_modules/" + name]["version"] == b[name], "Bad pin"
                )
    require(first == last and locked[""] == updated[""], "Manifest metadata changed")
    for path, item in updated.items():
        previous = locked[path]
        if item == previous:
            continue
        patch(previous["version"], item["version"])
        require(
            item.get("resolved", "").startswith("https://registry.npmjs.org/")
            and re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", item.get("integrity", ""))
            and not item.get("link")
            and not item.get("hasInstallScript"),
            "Untrusted package source or lifecycle script",
        )
        changed.add(path)
    require(changed, "No npm patch")


def python_pins(project):
    pins = {}
    groups = [
        project["project"]["dependencies"],
        *project["project"].get("optional-dependencies", {}).values(),
        *project.get("dependency-groups", {}).values(),
    ]
    for group in groups:
        for index, spec in enumerate(group):
            name, sep, version = spec.partition("==")
            key = name.split("[")[0]
            require(sep and key not in pins, "Unexpected Python requirement")
            group[index] = name
            pins[key] = version
    return pins


def uv(before, after):
    first, last = [tomllib.loads(v["pyproject.toml"]) for v in (before, after)]
    a, b = python_pins(first), python_pins(last)
    require(first == last and a.keys() == b.keys(), "Project structure changed")
    old, new = [tomllib.loads(v["uv.lock"]) for v in (before, after)]
    packages, updates = old.pop("package"), new.pop("package")
    require(
        old.pop("revision", 0) <= new.pop("revision", 0) and old == new,
        "Lock settings changed",
    )
    changed = set()
    require(len(packages) == len(updates), "Python package set changed")
    for previous, item in zip(packages, updates, strict=True):
        name = item["name"]
        require(name == previous["name"], "Python package set changed")
        if name == "mcp-yt-dlp":
            for root, pins in ((previous, a), (item, b)):
                meta = root["metadata"]
                for req in [*meta["requires-dist"], *meta["requires-dev"]["dev"]]:
                    require(
                        req.pop("specifier") == "==" + pins[req["name"]], "Bad lock pin"
                    )
            require(previous == item, "Project metadata changed")
        elif previous != item:
            patch(previous["version"], item["version"])
            require(
                item["source"] == {"registry": "https://pypi.org/simple"},
                "Unexpected registry",
            )
            artifacts = [*item.get("wheels", [])]
            if "sdist" in item:
                artifacts.append(item["sdist"])
            require(
                artifacts
                and all(
                    f["url"].startswith("https://files.pythonhosted.org/packages/")
                    and re.fullmatch(r"sha256:[a-f0-9]{64}", f["hash"])
                    for f in artifacts
                ),
                "Unexpected Python artifact",
            )
            changed.add(name)
        if name in b:
            require(
                previous["version"] == a[name] and item["version"] == b[name],
                "Bad version",
            )
    require(
        changed and {k for k in a if a[k] != b[k]} <= changed, "Missing Python patch"
    )


def api(path, method="GET", data=None):
    url = f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"
    args = ["gh", "api", "--method", method, url]
    if data is not None:
        args += ["--input", "-"]
    result = subprocess.run(
        args,
        input=json.dumps(data) if data is not None else None,
        capture_output=True,
        encoding="utf-8",
        timeout=30,
        check=True,
    )
    return json.loads(result.stdout) if result.stdout else None


def read_files(ref, paths):
    return {
        path: base64.b64decode(api(f"contents/{path}?ref={ref}")["content"]).decode()
        for path in paths
    }


def verify_checks(number, sha):
    for workflow, expected in CHECKS.items():
        runs = api(
            f"actions/workflows/{workflow}/runs?event=pull_request&head_sha={sha}"
        )["workflow_runs"]
        run = next(
            (r for r in runs if any(p["number"] == number for p in r["pull_requests"])),
            None,
        )
        require(
            run and run["head_sha"] == sha and run["conclusion"] == "success",
            "Waiting for successful pull request workflows",
        )
        jobs = api(f"actions/runs/{run['id']}/jobs?filter=latest&per_page=100")["jobs"]
        require(
            expected <= {j["name"] for j in jobs if j["conclusion"] == "success"},
            "A required check is missing or did not pass",
        )


def check_pr(pr, repo, sha):
    require(
        pr["state"] == "open"
        and not pr["draft"]
        and pr["base"]["ref"] == "main"
        and pr["head"]["sha"] == sha
        and pr["head"]["repo"]["full_name"] == repo
        and pr["base"]["repo"]["full_name"] == repo,
        "Unexpected pull request",
    )
    require(
        BOT.items() <= pr["user"].items() and pr["commits"] == 1,
        "Not a single Dependabot update",
    )
    require(
        not any(label["name"].lower() == "no-automerge" for label in pr["labels"]),
        "Maintainer hold",
    )
    require(
        pr["mergeable_state"] == "clean" and pr["mergeable"],
        "Merge blocked or not ready",
    )


def review(run, merge=False):
    repo = os.environ["GITHUB_REPOSITORY"]
    require(
        run["event"] == "pull_request"
        and run["conclusion"] == "success"
        and run["head_repository"]["full_name"] == repo
        and len(run["pull_requests"]) == 1,
        "Not a successful same-repository PR run",
    )
    number = int(run["pull_requests"][0]["number"])
    sha = run["head_sha"]
    require(re.fullmatch("[a-f0-9]{40}", sha), "Invalid commit")
    path = f"pulls/{number}"
    pr = api(path)
    check_pr(pr, repo, sha)
    branch = pr["head"]["ref"].split("/", 2)
    require(
        len(branch) == 3 and branch[0] == "dependabot" and branch[1] in FILES,
        "Manual ecosystem",
    )
    files = FILES[branch[1]]
    diff = api(path + "/files")
    require(
        pr["changed_files"] == len(diff)
        and {f["filename"] for f in diff} in ({files[1]}, set(files))
        and all(f["status"] == "modified" for f in diff),
        "Unexpected file changes",
    )
    commit = api(f"commits/{sha}")
    base = pr["base"]["sha"]
    require(
        BOT.items() <= (commit["author"] or {}).items()
        and commit["commit"]["verification"]["verified"]
        and [p["sha"] for p in commit["parents"]] == [base],
        "Unsigned, edited or outdated change",
    )
    policy = npm if branch[1] == "npm_and_yarn" else uv
    policy(read_files(base, files), read_files(sha, files))
    verify_checks(number, sha)
    check_pr(api(path), repo, sha)
    require(api("branches/main")["commit"]["sha"] == base, "Main has moved")
    if merge:
        result = api(path + "/merge", "PUT", {"sha": sha, "merge_method": "squash"})
        if not result["merged"]:
            raise RuntimeError("GitHub refused the merge")
        # GITHUB_TOKEN pushes do not start other push workflows.
        api(
            "dispatches",
            "POST",
            {
                "event_type": "dependabot-patch-merged",
                "client_payload": {"sha": result["sha"]},
            },
        )
    print(f"Patch verified for PR #{number}. Merge requested: {merge}")


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    try:
        review(event["workflow_run"], sys.argv[1:] == ["--merge"])
    except ManualReview as reason:
        print(f"Leaving PR open. {reason}.")
