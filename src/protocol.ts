import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { McpServer as LegacyServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import type { Config, Principal } from "./config.ts";
import { catalog, invoke, type Services } from "./tools.ts";
import manifest from "../package.json" with { type: "json" };

const identity = { name: "yt-dlp-server", version: manifest.version };
function modern(s: Services, user: Principal) {
  const server = new McpServer(identity);
  for (const [name, t] of Object.entries(catalog(s, user))) {
    if (!user.scopes.includes(t.scope)) continue;
    const { description, inputSchema, outputSchema, annotations } = t;
    server.registerTool(
      name,
      { description, inputSchema, outputSchema, annotations },
      async (args, ctx) => {
        const { signal, notify, _meta } = ctx.mcpReq;
        const token = _meta?.progressToken;
        return invoke(
          name,
          t,
          args,
          {
            signal,
            notify:
              token === undefined
                ? undefined
                : (progress, total) =>
                    notify({
                      method: "notifications/progress",
                      params: { progressToken: token, progress, total },
                    }),
          },
          s,
        );
      },
    );
  }
  return server;
}
function legacy(s: Services, user: Principal) {
  const server = new LegacyServer(identity);
  for (const [name, t] of Object.entries(catalog(s, user))) {
    if (!user.scopes.includes(t.scope)) continue;
    const { description, inputSchema, outputSchema, annotations } = t;
    server.registerTool(
      name,
      { description, inputSchema, outputSchema, annotations },
      async (args, ctx) => {
        const token = ctx._meta?.progressToken;
        return invoke(
          name,
          t,
          args,
          {
            signal: ctx.signal,
            notify:
              token === undefined
                ? undefined
                : (progress, total) =>
                    ctx.sendNotification({
                      method: "notifications/progress",
                      params: { progressToken: token, progress, total },
                    }),
          },
          s,
        );
      },
    );
  }
  return server;
}
type Session = {
  transport: StreamableHTTPServerTransport | SSEServerTransport;
  principal: string;
  used: number;
};
const key = (p: Principal) => JSON.stringify([p.id, [...p.scopes].sort()]);
export function protocol(app: Express, c: Config, s: Services) {
  const sessions = new Map<string, Session>();
  const current = new Set<ReturnType<typeof createMcpHandler>>();
  const timer = setInterval(() => {
    for (const [id, state] of sessions)
      if (Date.now() - state.used > c.SESSION_IDLE_MINUTES * 60000) {
        sessions.delete(id);
        void state.transport.close().catch(() => {});
      }
  }, 30000);
  timer.unref();
  function reject(res: Response, status: number) {
    res.status(status).json({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32000,
        message:
          status === 404
            ? "Session not found"
            : status === 429
              ? "Session limit reached"
              : "Missing session ID",
      },
    });
  }
  function resume(id: unknown, res: Response) {
    const found = typeof id === "string" ? sessions.get(id) : undefined;
    if (!found || found.principal !== key(res.locals.user)) return;
    found.used = Date.now();
    return found.transport;
  }
  app.all("/mcp", async (req: Request, res) => {
    const user: Principal = res.locals.user;
    const sid = req.get("mcp-session-id");
    if (sid) {
      const transport = resume(sid, res);
      if (!(transport instanceof StreamableHTTPServerTransport))
        return reject(res, 404);
      await transport.handleRequest(req, res, req.body);
      return;
    }
    if (req.method === "POST" && isInitializeRequest(req.body)) {
      if (sessions.size >= c.MAX_SESSIONS) return reject(res, 429);
      const id = randomUUID(),
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => id,
          onsessioninitialized: () => {
            sessions.set(id, {
              transport,
              principal: key(user),
              used: Date.now(),
            });
          },
        });
      transport.onclose = () => {
        sessions.delete(id);
      };
      await legacy(s, user).connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    }
    if (
      req.method === "POST" &&
      req.get("mcp-protocol-version")?.startsWith("2025-")
    )
      return reject(res, 400);
    if (current.size >= c.MAX_SESSIONS) return reject(res, 429);
    const server = createMcpHandler(() => modern(s, user), {
      legacy: "reject",
      maxRequestBodySize: 65536,
    });
    current.add(server);
    res.on("close", () => {
      current.delete(server);
      void server.close().catch(() => {});
    });
    await toNodeHandler(server, { maxRequestBodySize: 65536 })(
      req,
      res,
      req.body,
    );
  });
  if (c.LEGACY_SSE === "true") {
    app.get("/sse", async (_req, res) => {
      if (sessions.size >= c.MAX_SESSIONS) return reject(res, 429);
      const transport = new SSEServerTransport("/messages", res);
      const id = transport.sessionId;
      sessions.set(id, {
        transport,
        principal: key(res.locals.user),
        used: Date.now(),
      });
      transport.onclose = () => {
        sessions.delete(id);
      };
      await legacy(s, res.locals.user).connect(transport);
    });
    app.post("/messages", async (req, res) => {
      const t = resume(req.query.sessionId, res);
      if (!(t instanceof SSEServerTransport)) return reject(res, 404);
      await t.handlePostMessage(req, res, req.body);
    });
  }
  return async () => {
    clearInterval(timer);
    await Promise.allSettled(
      [...sessions.values()]
        .map(({ transport }) => transport.close())
        .concat([...current].map((s) => s.close())),
    );
    sessions.clear();
  };
}
