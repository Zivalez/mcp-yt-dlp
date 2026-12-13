"""Scan an immutable local image. Keep Trivy source excerpts out of CI logs."""

import argparse
import hashlib
import json
import subprocess
import sys
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path

TRIVY = "aquasec/trivy@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36"
EXTRACTOR = "/opt/venv/lib/python3.13/site-packages/yt_dlp/extractor/shahid.py"
# Verified against the official yt-dlp 2026.12.6 wheel pinned in uv.lock.
EXTRACTOR_SHA256 = "f82c1f065f6aa3dd5ce8ee3491d4c49f245d1e7ba921b8cc0cc9c8658a634fbd"


def docker(*args: str) -> bytes:
    return subprocess.check_output(["docker", *args])


def extractor_digest(image: str) -> str:
    # Copy from a stopped container without executing code from the image.
    container = docker("create", "--network", "none", image).decode().strip()
    try:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "shahid.py"
            docker("cp", f"{container}:{EXTRACTOR}", str(path))
            if path.is_symlink() or not path.is_file():
                raise ValueError("Expected a regular extractor file")
            return hashlib.sha256(path.read_bytes()).hexdigest()
    finally:
        docker("rm", "-v", container)


BASELINE = Path(__file__).with_name("image-baseline.json")


def profile_ok(sbom: dict, report: dict, expected: str | None) -> bool:
    names = {component["name"] for component in sbom["components"]}
    compact = "mcp-ffmpeg" in names
    if compact == ("ffmpeg" in names):
        print("Expected exactly one media package")
        return False
    if expected and expected != ("compact" if compact else "full"):
        print("Unexpected media profile")
        return False
    if compact:
        if names.intersection({"libxml2", "libmbedcrypto16"}):
            print("Excluded media libraries returned to the compact image")
            return False
        if any(
            issue["Severity"] == "CRITICAL"
            for row in report["Results"]
            for issue in row.get("Vulnerabilities", [])
        ):
            print("Critical finding in compact image")
            return False
    return True


def scan(image: str, output: Path | None = None) -> dict:
    with tempfile.TemporaryDirectory() as directory:
        docker("image", "save", "-o", str(Path(directory) / "image.tar"), image)
        args = (
            "run",
            "--rm",
            "-v",
            f"{directory}:/scan:ro",
            "-v",
            "mcp-trivy-cache:/root/.cache/trivy",
            TRIVY,
            "image",
            "--input",
            "/scan/image.tar",
            "--no-progress",
        )
        report = docker(
            *args,
            "--scanners",
            "vuln,secret",
            "--format",
            "json",
        )
        if output:
            output.mkdir(parents=True, exist_ok=True)
            sbom = json.loads(
                docker(*args, "--format", "cyclonedx", "--scanners", "vuln")
            )
            if sbom.get("bomFormat") != "CycloneDX" or not sbom.get("components"):
                raise ValueError("Missing SBOM components")
            save(output / "sbom.cdx.json", sbom)
        return json.loads(report)


def save(path: Path, data: dict):
    path.write_text(json.dumps(data, sort_keys=True) + "\n", encoding="utf8")


def inventory(report: dict, image: str, output: Path | None, baseline: dict) -> bool:
    issues = []
    new = set()
    tracked = set()
    for row in report["Results"]:
        for issue in row.get("Vulnerabilities", []):
            name = issue["VulnerabilityID"]
            package = issue["PkgName"]
            severity = issue["Severity"]
            issues.append(
                {
                    key: issue.get(key)
                    for key in (
                        "VulnerabilityID",
                        "PkgName",
                        "InstalledVersion",
                        "FixedVersion",
                        "Severity",
                        "SeveritySource",
                        "Status",
                    )
                }
            )
            if severity not in {"HIGH", "CRITICAL"}:
                continue
            tracked.add(name)
            previous = baseline.get(name, {})
            if (
                row.get("Class") != "os-pkgs"
                or package not in previous.get("packages", [])
                or (severity == "CRITICAL" and previous["severity"] != "CRITICAL")
            ):
                new.add((name, package))
    for name, package in sorted(new):
        print("New or escalated risk:", name, package)
    print(
        f"{len(issues)} package findings, {len({i['VulnerabilityID'] for i in issues})} unique IDs, {len(tracked)} unique High or Critical IDs."
    )
    if output:
        save(
            output / "inventory.json",
            {
                "image": image,
                "issues": issues,
                "new": sorted(new),
                "no_longer_high_or_critical": sorted(set(baseline) - tracked),
            },
        )
        # An investigation record is never an exemption from the release policy.
        stamp = datetime.now(UTC).isoformat()
        save(
            output / "openvex.json",
            {
                "@context": "https://openvex.dev/ns/v0.2.0",
                "@id": "urn:uuid:" + str(uuid.uuid4()),
                "author": "mcp-yt-dlp image review",
                "timestamp": stamp,
                "version": 1,
                "statements": [
                    {
                        "vulnerability": {"name": name},
                        "products": [
                            {"@id": "urn:sha256:" + image.removeprefix("sha256:")}
                        ],
                        "status": "under_investigation",
                    }
                    for name in sorted(tracked)
                ],
            },
        )
    return not new


def check(report: dict, image: str) -> bool:
    if report.get("SchemaVersion") != 2 or not report.get("Results"):
        raise ValueError("Unexpected Trivy report")
    if not any(row.get("Class") == "os-pkgs" for row in report["Results"]):
        raise ValueError("No OS package scan in the Trivy report")
    blocked = 0
    reviewed = 0
    for row in report["Results"]:
        for issue in row.get("Vulnerabilities", []):
            if issue["Severity"] not in {"HIGH", "CRITICAL"}:
                continue
            fix = issue.get("FixedVersion")
            print(
                issue["Severity"],
                issue["VulnerabilityID"],
                issue["PkgName"],
                "fix " + fix if fix else "no fix listed",
            )
            if fix:
                blocked += 1
        for finding in row.get("Secrets", []):
            if finding.get("Severity") in {"LOW", "MEDIUM", "UNKNOWN"}:
                continue
            if (
                not reviewed
                and row["Target"] == EXTRACTOR
                and finding["RuleID"] == "aws-access-key-id"
                and finding["StartLine"] == finding["EndLine"] == 39
                and extractor_digest(image) == EXTRACTOR_SHA256
            ):
                reviewed += 1
                print(
                    "Reviewed upstream finding: yt-dlp shahid.py:39 (SHA-256 verified)"
                )
                continue
            # Never print Match, Code, or nearby lines from a secret finding.
            print(
                "Blocked secret",
                finding["RuleID"],
                json.dumps(row["Target"]),
                finding["StartLine"],
            )
            blocked += 1
    print(f"Reviewed upstream findings: {reviewed}. Blocking findings: {blocked}.")
    return blocked == 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("image")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--profile", choices=["full", "compact"])
    args = parser.parse_args()
    image_id = (
        docker("image", "inspect", "--format", "{{.Id}}", args.image).decode().strip()
    )
    print("Scanning", image_id, flush=True)
    with tempfile.TemporaryDirectory() as temporary:
        destination = args.output or Path(temporary)
        report = scan(image_id, destination)
        bom = json.loads((destination / "sbom.cdx.json").read_text(encoding="utf8"))
    passed = check(report, image_id)
    reviewed = inventory(
        report, image_id, args.output, json.loads(BASELINE.read_text(encoding="utf8"))
    )
    passed = profile_ok(bom, report, args.profile) and passed
    sys.exit(0 if passed and reviewed else 1)
