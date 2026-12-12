import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { port: { type: "string" }, ai: { type: "boolean" } },
});
function run(command: string, ...args: string[]) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error)
    console.error("Cannot start " + command + ". Check your PATH.");
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (
  !process.env.npm_execpath ||
  existsSync("node_modules") ||
  existsSync(".venv") ||
  existsSync(".env")
) {
  console.error(
    "Run npm run bootstrap in a fresh checkout. For an existing installation, follow docs/installation.md.",
  );
  process.exit(1);
}
run("uv", "sync", "--locked", ...(values.ai ? ["--extra", "ai"] : []));
run(process.execPath, process.env.npm_execpath, "ci", "--ignore-scripts");
run(
  process.execPath,
  "scripts/cli.ts",
  "setup",
  ...(values.port ? ["--port", values.port] : []),
);
run(process.execPath, "scripts/cli.ts", "doctor");
console.log("Start with npm start. Use npm run verify in a second terminal.");
