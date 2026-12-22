import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  sanitizePrefix,
  buildHostname,
  buildRetryStages,
  pickAvailablePrefix,
} from "../dist/index.js";

describe("cfpipe-sdk tunnel helpers", () => {
  it("sanitizes prefixes into DNS-safe labels", () => {
    assert.equal(sanitizePrefix("  My Laptop!! "), "my-laptop");
    assert.equal(sanitizePrefix("api_v2"), "api-v2");
    assert.throws(() => sanitizePrefix("!!!"));
  });

  it("builds hostnames with default and custom suffixes", () => {
    assert.equal(
      buildHostname("laptop", "example.com", "-dev"),
      "laptop-dev.example.com"
    );
    assert.equal(
      buildHostname("demo", "example.com", ""),
      "demo.example.com"
    );
  });

  it("throws when no domain is configured", () => {
    assert.throws(
      () =>
        pickAvailablePrefix("demo", {
          domain: "",
          checker: (c) => ({ status: "free", tunnelName: `cfpipe-${c}`, id: null, info: null }),
        }),
      /No domain configured/
    );
  });

  it("returns exact prefix immediately when free or mine", () => {
    const freeRes = pickAvailablePrefix("laptop", {
      domain: "example.com",
      suffix: "",
      checker: (c) => ({ status: "free", tunnelName: `cfpipe-${c}`, id: null, info: null }),
    });
    assert.equal(freeRes.prefix, "laptop");
    assert.equal(freeRes.hostname, "laptop.example.com");
    assert.equal(freeRes.status, "free");

    const mineRes = pickAvailablePrefix("laptop", {
      domain: "example.com",
      suffix: "-dev",
      checker: (c) => ({ status: "mine", tunnelName: `cfpipe-${c}`, id: "11111111-1111-1111-1111-111111111111", info: "ok" }),
    });
    assert.equal(mineRes.prefix, "laptop");
    assert.equal(mineRes.hostname, "laptop-dev.example.com");
    assert.equal(mineRes.status, "mine");
  });

  it("retries up to configured collisionRetries without repeating suffixes", () => {
    const seen = [];
    const warnings = [];
    let call = 0;

    const res = pickAvailablePrefix("app", {
      domain: "example.com",
      suffix: "",
      collisionRetries: 10,
      onWarn: (m) => warnings.push(m),
      checker: (candidate) => {
        seen.push(candidate);
        call += 1;
        if (call <= 9) {
          return {
            status: "taken",
            tunnelName: `cfpipe-${candidate}`,
            id: `00000000-0000-0000-0000-${String(call).padStart(12, "0")}`,
            info: "active",
          };
        }
        return { status: "free", tunnelName: `cfpipe-${candidate}`, id: null, info: null };
      },
    });

    assert.equal(seen.length, 10);
    assert.equal(new Set(seen).size, 10);
    assert.match(res.prefix, /^app-\d{3}$/);
    assert.equal(res.hostname, `${res.prefix}.example.com`);
    assert.ok(warnings.some((w) => w.includes("already in use")));
    assert.ok(warnings.some((w) => w.includes("Using fallback")));
  });

  it("fails after exhausting configured collisionRetries", () => {
    let calls = 0;
    const maxRetries = 5;
    const expectedTotal = 1 + buildRetryStages(maxRetries).reduce((acc, s) => acc + s.tries, 0);

    assert.throws(
      () =>
        pickAvailablePrefix("busy", {
          domain: "example.com",
          collisionRetries: maxRetries,
          onWarn: () => {},
          checker: (candidate) => {
            calls += 1;
            return {
              status: "taken",
              tunnelName: `cfpipe-${candidate}`,
              id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
              info: "active",
            };
          },
        }),
      /Failed to allocate a free prefix/
    );
    assert.equal(calls, expectedTotal);
  });

  it("allows takeover when force=true", () => {
    const res = pickAvailablePrefix("laptop", {
      domain: "example.com",
      force: true,
      checker: (c) => ({
        status: "taken",
        tunnelName: `cfpipe-${c}`,
        id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        info: "active",
      }),
    });
    assert.equal(res.prefix, "laptop");
    assert.equal(res.hostname, "laptop.example.com");
  });
});
