import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { test } from "node:test";
import {
  normalizeRoutePath,
  parseConfigYaml,
  parseRouteSpec,
  resolveRoutes,
  serializeConfigYaml,
  writeTunnelConfig,
} from "../dist/index.js";

test("parseRouteSpec parses ports and host:port targets", () => {
  assert.deepEqual(parseRouteSpec("/api=8000"), { path: "/api", port: 8000 });
  assert.deepEqual(parseRouteSpec("/api/*=http://127.0.0.1:8080"), {
    path: "/api/*",
    port: 8080,
    localHost: "127.0.0.1",
  });
  assert.throws(() => parseRouteSpec("api=8000"), /must start with/);
  assert.throws(() => parseRouteSpec("/api:8000"), /Invalid route/);
  assert.throws(() => parseRouteSpec("/api=99999"), /Invalid route port/);
});

test("normalizeRoutePath handles wildcards and catch-all", () => {
  assert.deepEqual(normalizeRoutePath("/*"), {
    prefix: "/",
    isCatchAll: true,
    regex: null,
  });
  assert.deepEqual(normalizeRoutePath("/"), {
    prefix: "/",
    isCatchAll: true,
    regex: null,
  });
  assert.deepEqual(normalizeRoutePath("/api/*"), {
    prefix: "/api",
    isCatchAll: false,
    regex: "^/api(/.*)?$",
  });
  assert.deepEqual(normalizeRoutePath("/api/v2/"), {
    prefix: "/api/v2",
    isCatchAll: false,
    regex: "^/api/v2(/.*)?$",
  });
});

test("resolveRoutes sorts most-specific first and rejects duplicates", () => {
  const routes = resolveRoutes(
    [
      { path: "/*", port: 5173 },
      { path: "/api/*", port: 8000 },
      { path: "/api/v2", port: 9000 },
    ],
    undefined,
    "127.0.0.1"
  );

  assert.deepEqual(
    routes.map((r) => [r.prefix, r.port]),
    [
      ["/api/v2", 9000],
      ["/api", 8000],
      ["/", 5173],
    ]
  );

  // Duplicate normalized paths throw
  assert.throws(
    () =>
      resolveRoutes(
        [
          { path: "/api", port: 8000 },
          { path: "/api/*", port: 8001 },
        ],
        undefined
      ),
    /Duplicate route path/
  );
});

test("parseConfigYaml and serializeConfigYaml round-trip routes", () => {
  const yaml = serializeConfigYaml({
    domain: "example.com",
    routes: [
      { path: "/api/*", port: 8000 },
      { path: "/*", port: 5173 },
    ],
  });
  const parsed = parseConfigYaml(yaml);
  assert.equal(parsed.domain, "example.com");
  assert.deepEqual(parsed.routes, [
    { path: "/api/*", port: 8000 },
    { path: "/*", port: 5173 },
  ]);
});

test("writeTunnelConfig emits multi-route ingress rules in order", () => {
  const routes = resolveRoutes(
    [{ path: "/api/*", port: 8000 }],
    5173,
    "127.0.0.1"
  );
  const cfgPath = writeTunnelConfig(
    "cfpipe-test-routes-unit",
    "00000000-0000-0000-0000-000000000000",
    "app.example.com",
    5173,
    "127.0.0.1",
    routes
  );
  try {
    const content = readFileSync(cfgPath, "utf8");
    const apiIdx = content.indexOf("path: ^/api(/.*)?$");
    const apiSvcIdx = content.indexOf("service: http://127.0.0.1:8000");
    const webSvcIdx = content.indexOf("service: http://127.0.0.1:5173");
    const fallbackIdx = content.indexOf("service: http_status:404");
    assert.ok(apiIdx !== -1 && apiSvcIdx > apiIdx);
    assert.ok(webSvcIdx > apiSvcIdx);
    assert.ok(fallbackIdx > webSvcIdx);
  } finally {
    if (existsSync(cfgPath)) unlinkSync(cfgPath);
  }
});
