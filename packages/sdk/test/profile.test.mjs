import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_SUFFIX,
  listProfiles,
  loadProfile,
  parseProfileYaml,
  saveProfile,
  serializeProfileYaml,
} from "../dist/index.js";

describe("profile config.yaml", () => {
  it("defaults DEFAULT_SUFFIX to empty string", () => {
    assert.equal(DEFAULT_SUFFIX, "");
  });

  it("serializes and parses YAML omitting empty suffix and token", () => {
    const yaml = serializeProfileYaml({
      profile: "work",
      mode: "port",
      prefix: "api",
      domain: "faaris.tech",
      suffix: "",
      port: 3000,
      token: "",
    });
    assert.ok(!yaml.includes("suffix:"));
    assert.ok(!yaml.includes("token:"));

    const parsed = parseProfileYaml(yaml);
    assert.equal(parsed.profile, "work");
    assert.equal(parsed.prefix, "api");
    assert.equal(parsed.port, 3000);
    assert.equal(parsed.suffix, undefined);
    assert.equal(parsed.token, undefined);
  });

  it("saves, lists, and loads named profiles and explicit config.yaml paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfpipe-profiles-"));
    try {
      saveProfile(
        "work",
        { prefix: "api", domain: "faaris.tech", port: 3000 },
        { profilesDir: dir }
      );
      assert.deepEqual(listProfiles({ profilesDir: dir }), ["work"]);

      const loadedByName = loadProfile("work", { profilesDir: dir });
      assert.equal(loadedByName.prefix, "api");
      assert.equal(loadedByName.port, 3000);

      const customFile = join(dir, "config.yaml");
      saveProfile(
        "mcp-demo",
        {
          mode: "mcp",
          prefix: "laptop",
          cmd: "npx -y @modelcontextprotocol/server-filesystem /workspace",
          token: "secret123",
        },
        { outPath: customFile }
      );
      const loadedByPath = loadProfile(customFile);
      assert.equal(loadedByPath.prefix, "laptop");
      assert.equal(loadedByPath.cmd, "npx -y @modelcontextprotocol/server-filesystem /workspace");
      assert.equal(loadedByPath.token, "secret123");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
