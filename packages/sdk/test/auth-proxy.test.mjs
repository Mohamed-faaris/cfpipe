import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  findFreePort,
  generateAuthToken,
  startAuthProxy,
} from "../dist/index.js";

function request(port, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: "/hello", method: "GET", headers },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

describe("cfpipe-sdk auth proxy & free port", () => {
  it("generates distinct URL-safe tokens", () => {
    const a = generateAuthToken();
    const b = generateAuthToken();
    assert.notEqual(a, b);
    assert.ok(a.length >= 24);
  });

  it("finds a free port and enforces Bearer auth before proxying", async () => {
    const upstreamPort = await findFreePort();
    const upstream = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`upstream:${req.url}`);
    });
    await new Promise((r) => upstream.listen(upstreamPort, "127.0.0.1", r));

    const token = generateAuthToken();
    const proxy = await startAuthProxy(upstreamPort, token);

    try {
      const noAuth = await request(proxy.port);
      assert.equal(noAuth.status, 401);

      const wrongAuth = await request(proxy.port, {
        Authorization: "Bearer wrong-token",
      });
      assert.equal(wrongAuth.status, 401);

      const ok = await request(proxy.port, {
        Authorization: `Bearer ${token}`,
      });
      assert.equal(ok.status, 200);
      assert.equal(ok.body, "upstream:/hello");
    } finally {
      await proxy.close();
      await new Promise((r) => upstream.close(r));
    }
  });
});
