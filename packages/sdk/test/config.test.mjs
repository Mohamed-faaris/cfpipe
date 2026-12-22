import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  DEFAULT_RETRIES,
  loadConfig,
  maskSecret,
  parseConfigYaml,
  resolveEffectiveConfig,
  saveConfig,
  serializeConfigYaml,
  setConfigKey,
  unsetConfigKey,
} from "../dist/index.js";

describe("flat config.yaml", () => {
  it("serializes and parses domain, suffix, retries, constant token, and extras", () => {
    const input = {
      domain: "example.com",
      suffix: "-dev",
      retries: { collision: 7, startup: 2, delayMs: 500 },
      token: "my-constant-token",
      autoAuth: false,
      localHost: "127.0.0.1",
      protocol: "http2",
      readyTimeoutMs: 20000,
      overwriteDns: true,
      cloudflaredBin: "/opt/bin/cloudflared",
    };

    const yaml = serializeConfigYaml(input);
    const parsed = parseConfigYaml(yaml);
    assert.deepEqual(parsed, input);
  });

  it("saves, loads, updates, and unsets keys without profiles", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfpipe-cfg-"));
    try {
      const cfgPath = join(dir, "config.yaml");
      saveConfig({ domain: "example.com" }, { path: cfgPath });
      const loaded = loadConfig(cfgPath);
      assert.equal(loaded.domain, "example.com");
      assert.equal(loaded.suffix, "");
      assert.equal(loaded.token, "");
      assert.deepEqual(loaded.retries, DEFAULT_RETRIES);

      let next = setConfigKey(loaded, "token", "secret-123");
      next = setConfigKey(next, "retries.collision", "9");
      assert.equal(next.token, "secret-123");
      assert.equal(next.retries.collision, 9);

      next = unsetConfigKey(next, "token");
      assert.equal(next.token, "");
      assert.equal(maskSecret("secret-123"), "sec***23");
      assert.equal(maskSecret(""), "(none)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves overrides over config.yaml with empty defaults", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfpipe-res-"));
    try {
      const cfgPath = join(dir, "config.yaml");
      saveConfig(
        {
          domain: "from-file.example",
          suffix: "-f",
          token: "const-tok",
          retries: { collision: 4, startup: 2, delayMs: 250 },
        },
        { path: cfgPath }
      );
      const eff = resolveEffectiveConfig({ domain: "override.example" }, cfgPath);
      assert.equal(eff.domain, "override.example");
      assert.equal(eff.suffix, "-f");
      assert.equal(eff.token, "const-tok");
      assert.equal(eff.retries.collision, 4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
