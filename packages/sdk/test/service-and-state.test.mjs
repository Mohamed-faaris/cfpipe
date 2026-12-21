import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireLock,
  CloudflaredNotAuthenticatedError,
  CloudflaredNotInstalledError,
  formatMcpClientConfig,
  generateServiceDefinition,
  getInstallHint,
  readState,
  releaseLock,
} from "../dist/index.js";

describe("cfpipe-sdk service definitions, locks, and explicit errors", () => {
  it("generates Linux systemd user service definition", () => {
    const def = generateServiceDefinition(
      {
        prefix: "laptop",
        cmd: "npx -y @modelcontextprotocol/server-filesystem /workspace",
        token: "secret123",
      },
      "linux",
      "/home/testuser"
    );
    assert.equal(def.platform, "linux");
    assert.equal(def.serviceName, "cfpipe-laptop.service");
    assert.equal(
      def.filePath,
      "/home/testuser/.config/systemd/user/cfpipe-laptop.service"
    );
    assert.match(def.content, /ExecStart=cfpipe --prefix laptop --cmd "npx -y @modelcontextprotocol\/server-filesystem \/workspace" --token secret123/);
    assert.match(def.content, /Restart=always/);
  });

  it("generates macOS launchd plist definition", () => {
    const def = generateServiceDefinition(
      { prefix: "macbook", port: 3000 },
      "darwin",
      "/Users/testuser"
    );
    assert.equal(def.platform, "darwin");
    assert.equal(def.serviceName, "com.cfpipe.macbook.plist");
    assert.match(def.content, /<string>com\.cfpipe\.macbook<\/string>/);
    assert.match(def.content, /<string>3000<\/string>/);
    assert.match(def.content, /<key>KeepAlive<\/key>/);
  });

  it("enforces same-device PID lock and releases cleanly", () => {
    const dir = mkdtempSync(join(tmpdir(), "cfpipe-state-"));
    const stateFile = join(dir, "state.json");
    try {
      acquireLock(
        {
          prefix: "laptop",
          tunnelName: "cfpipe-laptop",
          hostname: "laptop-mcp.faaris.tech",
          publicUrl: "https://laptop-mcp.faaris.tech",
          port: 8001,
          pid: process.pid,
          startedAt: new Date().toISOString(),
        },
        stateFile
      );

      assert.equal(readState(stateFile)["cfpipe-laptop"].pid, process.pid);

      // Different alive PID (PID 1 is always alive on POSIX) should fail if tried by another PID
      assert.throws(() => {
        acquireLock(
          {
            prefix: "laptop",
            tunnelName: "cfpipe-laptop",
            hostname: "laptop-mcp.faaris.tech",
            publicUrl: "https://laptop-mcp.faaris.tech",
            port: 8001,
            pid: process.pid + 1,
            startedAt: new Date().toISOString(),
          },
          stateFile
        );
      }, /already running on this device/);

      releaseLock("cfpipe-laptop", process.pid, stateFile);
      assert.equal(readState(stateFile)["cfpipe-laptop"], undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("formats explicit cloudflared errors and MCP client JSON snippet", () => {
    const installErr = new CloudflaredNotInstalledError(getInstallHint("darwin"));
    assert.match(installErr.message, /cloudflared is not installed/);
    assert.match(installErr.message, /brew install cloudflared/);

    const authErr = new CloudflaredNotAuthenticatedError("/home/u/.cloudflared/cert.pem");
    assert.match(authErr.message, /cloudflared tunnel login/);

    const cfg = JSON.parse(
      formatMcpClientConfig("laptop", "https://laptop-mcp.faaris.tech/mcp", "tok")
    );
    assert.equal(cfg.mcpServers.laptop.url, "https://laptop-mcp.faaris.tech/mcp");
    assert.equal(cfg.mcpServers.laptop.headers.Authorization, "Bearer tok");
  });
});
