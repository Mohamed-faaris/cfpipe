import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  sanitizePrefix,
  buildHostname,
  pickAvailablePrefix,
  DEFAULT_RETRY_STAGES,
} from "../dist/index.js";

describe("cfpipe-sdk tunnel helpers", () => {
  it("sanitizes prefixes into DNS-safe labels", () => {
    assert.equal(sanitizePrefix("  My Laptop!! "), "my-laptop");
    assert.equal(sanitizePrefix("api_v2"), "api-v2");
    assert.throws(() => sanitizePrefix("!!!"));
  });

  it("builds hostnames with default and custom suffixes", () => {
    assert.equal(
      buildHostname("laptop", "faaris.tech", "-mcp"),
      "laptop-mcp.faaris.tech"
    );
    assert.equal(
      buildHostname("demo", "faaris.tech", ""),
      "demo.faaris.tech"
    );
  });

  it("returns exact prefix immediately when free or mine", () => {
    const freeRes = pickAvailablePrefix("laptop", {
      domain: "faaris.tech",
      suffix: "-mcp",
      checker: (c) => ({ status: "free", tunnelName: `cfpipe-${c}`, id: null, info: null }),
    });
    assert.equal(freeRes.prefix, "laptop");
    assert.equal(freeRes.hostname, "laptop-mcp.faaris.tech");
    assert.equal(freeRes.status, "free");

    const mineRes = pickAvailablePrefix("laptop", {
      domain: "faaris.tech",
      suffix: "-mcp",
      checker: (c) => ({ status: "mine", tunnelName: `cfpipe-${c}`, id: "11111111-1111-1111-1111-111111111111", info: "ok" }),
    });
    assert.equal(mineRes.prefix, "laptop");
    assert.equal(mineRes.status, "mine");
  });

  it("retries 1-digit (3x), 2-digit (5x), 3-digit (10x) without repeating suffixes", () => {
    const seen = [];
    const warnings = [];
    let call = 0;

    const res = pickAvailablePrefix("app", {
      domain: "faaris.tech",
      suffix: "-mcp",
      onWarn: (m) => warnings.push(m),
      checker: (candidate) => {
        seen.push(candidate);
        call += 1;
        // Fail base + 1-digit (3) + 2-digit (5) = 9 calls; succeed on 10th call (first 3-digit)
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
    assert.equal(res.hostname, `${res.prefix}-mcp.faaris.tech`);
    assert.ok(warnings.some((w) => w.includes("already in use")));
    assert.ok(warnings.some((w) => w.includes("Using fallback")));
  });

  it("fails after exhausting 1-digit (3), 2-digit (5), and 3-digit (10) attempts", () => {
    let calls = 0;
    const expectedTotal =
      1 + DEFAULT_RETRY_STAGES.reduce((acc, s) => acc + s.tries, 0);

    assert.throws(
      () =>
        pickAvailablePrefix("busy", {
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
    assert.equal(calls, expectedTotal); // 1 + 3 + 5 + 10 = 19
  });

  it("allows takeover when force=true", () => {
    const res = pickAvailablePrefix("laptop", {
      force: true,
      checker: (c) => ({
        status: "taken",
        tunnelName: `cfpipe-${c}`,
        id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        info: "active",
      }),
    });
    assert.equal(res.prefix, "laptop");
    assert.equal(res.hostname, "laptop-mcp.faaris.tech");
  });
});
