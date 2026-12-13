import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import manifest from "../package.json" with { type: "json" };
const read = (name: string) => readFileSync(name, "utf8");
const files = [
  "README.md",
  "SECURITY.md",
  "AGENTS.md",
  "llms.txt",
  ".github/copilot-instructions.md",
  ...readdirSync("docs")
    .filter((file) => file.endsWith(".md"))
    .map((file) => join("docs", file)),
];
assert.deepEqual(
  readdirSync(".").filter((file) => /^readme.*\.md$/i.test(file)),
  ["README.md"],
);
for (const file of files) {
  const text = read(file);
  for (const [, href] of text.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(href)) continue;
    const [path, fragment] = href.split("#");
    const target = path ? join(dirname(file), path) : file;
    assert.ok(existsSync(target), file + " links to missing " + target);
    if (fragment) {
      const headings = Array.from(read(target).matchAll(/^#+ (.+)$/gm), (m) =>
        m[1]
          .toLowerCase()
          .replace(/[^a-z0-9 -]/g, "")
          .replaceAll(" ", "-"),
      );
      assert.ok(
        headings.includes(fragment),
        file + " links to missing " + href,
      );
    }
  }
  for (const [, script] of text.matchAll(/npm run (?:--silent )?([\w:-]+)/g))
    assert.ok(
      Object.hasOwn(manifest.scripts, script),
      "Unknown script " + script,
    );
  for (const [, sample] of text.matchAll(/\x60{3}json\r?\n([\s\S]+?)\x60{3}/g))
    JSON.parse(sample);
}
const tools = Array.from(
  read("src/tools.ts").matchAll(/^\s*"([\w-]+)": tool\(/gm),
  (m) => m[1],
).sort();
assert.ok(tools.length > 0, "No tool definitions found");
for (const file of ["README.md", "docs/tools.md"]) {
  const documented = Array.from(
    read(file).matchAll(/^\| \x60([\w-]+)\x60 \|/gm),
    (m) => m[1],
  ).sort();
  assert.deepEqual(documented, tools, file + " must list each tool once");
}
const settings = read("docs/configuration.md");
for (const [, name] of read("src/config.ts").matchAll(/^  ([A-Z_]+): /gm))
  assert.ok(settings.includes(name), "Missing setting " + name);
assert.equal(
  JSON.parse(read("deploy/server.example.json")).version,
  manifest.version,
);
assert.ok(
  read("pyproject.toml").includes('version = "' + manifest.version + '"'),
);
console.log(files.length + " guides and " + tools.length + " tools checked.");
