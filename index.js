import { start } from "./src/app.ts";

start().catch((e) => {
  console.error(
    "Server startup failed.",
    e.code === "CONFIG" || e.message?.startsWith("Invalid configuration:")
      ? e.message
      : "Check configuration, storage permissions and port.",
  );
  process.exit(1);
});
