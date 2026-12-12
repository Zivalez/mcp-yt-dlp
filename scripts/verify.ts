import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export async function verify(
  base: string,
  protectedServer: boolean,
  token: string | undefined,
  checks: Record<string, boolean>,
) {
  const request = (path: string, options: RequestInit = {}) =>
    fetch(base + path, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
  const health = await request("/health");
  checks.health = health.ok && (await health.json()).status === "ok";
  const ready = await request("/ready");
  checks.ready = ready.ok && (await ready.json()).ready === true;
  const page = await request("/dashboard/");
  checks.dashboard = page.ok && (await page.text()).includes("MCP yt-dlp");
  const jobs = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  };
  const anonymous = await request("/api/jobs/list-downloads", jobs);
  checks.authentication = anonymous.status === (protectedServer ? 401 : 200);
  if (!checks.authentication || (protectedServer && !token))
    throw Error("Authentication");
  const headers: Record<string, string> = protectedServer
    ? { Authorization: "Bearer " + token }
    : {};
  const client = new Client({ name: "verify", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
    requestInit: { headers, redirect: "error" },
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      }),
  });
  try {
    checks.initialize = false;
    await client.connect(transport);
    checks.initialize = true;
    const { tools } = await client.listTools();
    const names = new Set(tools.map((t) => t.name));
    checks.discovery =
      names.size === (names.has("debug-info") ? 23 : 22) &&
      ["get-video-info", "list-downloads", "download-video"].every((n) =>
        names.has(n),
      );
    const result = await client.callTool({
      name: "list-downloads",
      arguments: { limit: 1 },
    });
    checks.jobs =
      !result.isError &&
      Array.isArray(
        (result.structuredContent as { jobs?: unknown } | undefined)?.jobs,
      );
    return names.size;
  } finally {
    if (transport.sessionId) await transport.terminateSession().catch(() => {});
    await client.close();
  }
}
