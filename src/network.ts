import { lookup } from "node:dns/promises";
import { createServer, request as http } from "node:http";
import { request as https } from "node:https";
import { connect } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import ipaddr from "ipaddr.js";
import { Fault, ensure } from "./errors.ts";

export function publicAddress(address: string) {
  const ip = ipaddr.process(address);
  return (
    ip.range() === "unicast" &&
    (ip.kind() === "ipv4" || ip.match(ipaddr.parseCIDR("2000::/3")))
  );
}
export function target(s: string, hosts: string[] = []) {
  ensure(
    !/[\x00-\x20\x7f\\]/.test(s),
    "INVALID_URL",
    "Encode spaces and remove control characters.",
  );
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Fault("INVALID_URL", "Invalid media URL.");
  }
  ensure(
    ["https:", "http:"].includes(u.protocol) &&
      !u.port &&
      !u.username &&
      !u.password &&
      (!hosts.length || hosts.includes(u.hostname)),
    "URL_BLOCKED",
    "Media host, credentials, port or protocol not allowed.",
  );
  return u;
}
export async function pin(u: URL, resolver = lookup) {
  const records = await resolver(u.hostname.replace(/^\[|\]$/g, ""), {
    all: true,
    verbatim: true,
  }).catch(() => {
    throw new Fault("DNS_ERROR", "Cannot resolve media host.", true);
  });
  ensure(
    records.length && records.every((r) => publicAddress(r.address)),
    "URL_BLOCKED",
    "Destination is not public.",
  );
  return records.find((r) => r.family === 4) ?? records[0];
}
// Revalidate each HTTP redirect and pin the address used for this connection.
async function resource(
  s: string,
  signal: AbortSignal,
  hosts: string[],
  image: boolean,
  redirects = 0,
): Promise<{ body: Buffer; type: string }> {
  ensure(redirects <= 3, "SUBTITLE_HTTP", "Too many redirects.");
  const u = target(s, hosts),
    ip = await pin(u);
  if (image)
    ensure(u.protocol === "https:", "URL_BLOCKED", "Use HTTPS for thumbnails.");
  const stream = await new Promise<import("node:http").IncomingMessage>(
    (ok, fail) => {
      const req = (u.protocol === "https:" ? https : http)(
        u,
        {
          agent: false,
          signal,
          family: ip.family,
          lookup: (_h, _o, cb) => cb(null, ip.address, ip.family),
          headers: { "accept-encoding": "identity" },
        },
        ok,
      );
      req.on("error", fail);
      req.end();
    },
  );
  const status = stream.statusCode ?? 0;
  if (status >= 300 && status < 400 && stream.headers.location) {
    stream.destroy();
    return resource(
      new URL(stream.headers.location, u).href,
      signal,
      hosts,
      image,
      redirects + 1,
    );
  }
  const type = (stream.headers["content-type"] ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (
    status !== 200 ||
    (image ? !/^image\/(jpeg|png|webp)$/.test(type) : /html/i.test(type))
  ) {
    stream.destroy();
    throw new Fault(
      "SUBTITLE_HTTP",
      "Caption source did not return subtitles.",
      status >= 500,
    );
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    ensure(
      size <= (image ? 512 * 1024 : 4 * 1024 * 1024),
      "OUTPUT_LIMIT",
      "Resource too large.",
    );
    chunks.push(chunk);
  }
  return { body: Buffer.concat(chunks), type };
}
export async function subtitleBody(
  s: string,
  signal: AbortSignal,
  hosts: string[] = [],
) {
  return (await resource(s, signal, hosts, false)).body.toString("utf8");
}
export async function thumbnail(
  s: string,
  signal: AbortSignal,
  hosts: string[],
) {
  const { body, type } = await resource(
    s,
    AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    hosts,
    true,
  );
  return { type, bytes: body.toString("base64") };
}
// yt-dlp uses this private proxy for subsequent extractor, redirect and CDN requests.
// Keep network isolation at the container/firewall layer for non-HTTP subprocesses.
export async function startProxy(hosts: string[]) {
  const secret = randomBytes(24).toString("hex");
  const auth = "Basic " + Buffer.from("worker:" + secret).toString("base64");
  const sockets = new Set<import("node:net").Socket>();
  const proxy = createServer(async (req, res) => {
    try {
      ensure(
        req.headers["proxy-authorization"] === auth &&
          ["GET", "HEAD", "POST", "OPTIONS"].includes(req.method ?? ""),
        "FORBIDDEN",
        "Worker only.",
      );
      const u = target(req.url ?? "", hosts);
      ensure(u.protocol === "http:", "URL_BLOCKED", "Use CONNECT for HTTPS.");
      const ip = await pin(u);
      const headers: import("node:http").OutgoingHttpHeaders = {
        ...req.headers,
        host: u.host,
      };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      delete headers.upgrade;
      headers.connection = "close";
      const out = http(
        {
          method: req.method,
          hostname: ip.address,
          port: 80,
          path: u.pathname + u.search,
          headers,
          agent: false,
        },
        (up) => {
          res.writeHead(up.statusCode ?? 502, up.headers);
          up.on("error", () => res.destroy());
          up.pipe(res);
        },
      );
      out.setTimeout(30000, () => out.destroy());
      out.on("error", () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      res.on("close", () => out.destroy());
      req.pipe(out);
    } catch {
      res.writeHead(403).end();
    }
  });
  proxy.maxConnections = 128;
  proxy.headersTimeout = 15000;
  proxy.requestTimeout = 60000;
  proxy.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  proxy.on("connect", async (req, s, head) => {
    s.on("error", () => s.destroy());
    try {
      ensure(
        req.headers["proxy-authorization"] === auth &&
          req.url &&
          /^(?:[a-z0-9.-]+|\[[a-f0-9:]+\]):443$/i.test(req.url),
        "FORBIDDEN",
        "Worker only.",
      );
      const u = target("https://" + req.url, hosts);
      const ip = await pin(u);
      if (s.destroyed) return;
      const upstream = connect(443, ip.address, () => {
        s.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        s.pipe(upstream);
        upstream.pipe(s);
      });
      upstream.setTimeout(45000, () => upstream.destroy());
      upstream.on("error", () => s.destroy());
      upstream.on("close", () => s.destroy());
      s.on("close", () => upstream.destroy());
    } catch {
      s.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const addr = proxy.address();
  ensure(addr && typeof addr === "object", "PROXY_ERROR", "No worker proxy.");
  return {
    url: "http://worker:" + secret + "@127.0.0.1:" + addr.port,
    close() {
      for (const s of sockets) s.destroy();
      proxy.close();
    },
  };
}
