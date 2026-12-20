import { randomBytes, timingSafeEqual } from "node:crypto";
import http, { type Server } from "node:http";
import net from "node:net";

export function generateAuthToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

export function findFreePort(host = "127.0.0.1"): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Failed to resolve free port"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function constantTimeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export interface AuthProxyHandle {
  port: number;
  targetPort: number;
  token: string;
  server: Server;
  close: () => Promise<void>;
}

/**
 * Starts a lightweight local HTTP reverse proxy that requires
 * `Authorization: Bearer <token>` on every request before forwarding
 * (including streaming / SSE / Streamable HTTP responses) to `targetPort`.
 */
export async function startAuthProxy(
  targetPort: number,
  token: string,
  listenPort?: number
): Promise<AuthProxyHandle> {
  const expected = `Bearer ${token}`;

  const server = http.createServer((req, res) => {
    const authHeader = req.headers["authorization"] ?? "";
    if (typeof authHeader !== "string" || !constantTimeMatch(authHeader, expected)) {
      res.writeHead(401, {
        "Content-Type": "application/json",
        "WWW-Authenticate": "Bearer realm=\"cfpipe\"",
      });
      res.end(JSON.stringify({ error: "Unauthorized: invalid or missing Bearer token" }));
      return;
    }

    const proxyReq = http.request(
      {
        hostname: "127.0.0.1",
        port: targetPort,
        path: req.url,
        method: req.method,
        headers: {
          ...req.headers,
          host: `127.0.0.1:${targetPort}`,
        },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
      }
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ error: `Upstream unreachable: ${err.message}` }));
    });

    req.pipe(proxyReq, { end: true });
  });

  const port = listenPort ?? (await findFreePort());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  return {
    port,
    targetPort,
    token,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
