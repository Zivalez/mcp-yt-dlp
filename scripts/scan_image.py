"""Scan an immutable local image. Keep Trivy source excerpts out of CI logs."""

import hashlib
import json
import subprocess
import sys
import tempfile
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


def scan(image: str) -> dict:
    with tempfile.TemporaryDirectory() as directory:
        docker("image", "save", "-o", str(Path(directory) / "image.tar"), image)
        report = docker(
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
            "--scanners",
            "vuln,secret",
            "--severity",
            "HIGH,CRITICAL",
            "--format",
            "json",
            "--no-progress",
        )
        return json.loads(report)


def check(report: dict, image: str) -> bool:
    if report.get("SchemaVersion") != 2 or not report.get("Results"):
        raise ValueError("Unexpected Trivy report")
    if not any(row.get("Class") == "os-pkgs" for row in report["Results"]):
        raise ValueError("No OS package scan in the Trivy report")
    blocked = 0
    reviewed = 0
    for row in report["Results"]:
        for issue in row.get("Vulnerabilities", []):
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
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 scripts/scan_image.py IMAGE")
    image_id = (
        docker("image", "inspect", "--format", "{{.Id}}", sys.argv[1]).decode().strip()
    )
    print("Scanning", image_id, flush=True)
    sys.exit(0 if check(scan(image_id), image_id) else 1)
