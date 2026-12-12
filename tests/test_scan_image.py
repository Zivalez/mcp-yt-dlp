"""Regression checks for the release image policy."""

import io
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from scripts import scan_image as scanner


class ImagePolicyTests(unittest.TestCase):
    def setUp(self):
        self.finding = {
            "RuleID": "aws-access-key-id",
            "StartLine": 39,
            "EndLine": 39,
            "Match": "never print this value",
            "Code": "never print this source",
        }
        self.row = {
            "Class": "secret",
            "Target": scanner.EXTRACTOR,
            "Secrets": [self.finding],
        }
        self.os = {"Class": "os-pkgs", "Vulnerabilities": []}
        self.report = {"SchemaVersion": 2, "Results": [self.os, self.row]}

    def passes(self, digest=scanner.EXTRACTOR_SHA256):
        log = io.StringIO()
        with (
            patch.object(scanner, "extractor_digest", return_value=digest),
            redirect_stdout(log),
        ):
            result = scanner.check(self.report, "test-image")
        self.assertNotIn("never print", log.getvalue())
        return result

    def test_only_the_reviewed_file_passes(self):
        self.assertTrue(self.passes())
        self.assertFalse(self.passes("changed"))
        self.row["Target"] = "/app/shahid.py"
        self.assertFalse(self.passes())

    def test_other_secrets_still_block(self):
        for change in [{"RuleID": "another-rule"}, {"StartLine": 38}, {"EndLine": 40}]:
            with self.subTest(change=change):
                self.row["Secrets"] = [self.finding | change]
                self.assertFalse(self.passes())
        self.row["Secrets"] = [self.finding, self.finding]
        self.assertFalse(self.passes())

    def test_unfixed_reported_and_fixed_blocked(self):
        issue = {"Severity": "HIGH", "VulnerabilityID": "example", "PkgName": "example"}
        self.os["Vulnerabilities"] = [issue]
        self.assertTrue(self.passes())
        issue["FixedVersion"] = "1.2.3"
        self.assertFalse(self.passes())

    def test_incomplete_scan_fails_closed(self):
        for report in [{}, {"SchemaVersion": 2, "Results": [self.row]}]:
            with self.assertRaises(ValueError):
                scanner.check(report, "test-image")
