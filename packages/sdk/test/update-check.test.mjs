import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  checkForUpdate,
  compareSemver,
  formatUpdateNotice,
} from "../dist/index.js";

test("compareSemver compares major, minor, patch correctly", () => {
  assert.ok(compareSemver("0.3.1", "0.3.0") > 0);
  assert.ok(compareSemver("0.4.0", "0.3.9") > 0);
  assert.ok(compareSemver("1.0.0", "0.99.99") > 0);
  assert.equal(compareSemver("0.3.0", "0.3.0"), 0);
  assert.equal(compareSemver("v0.3.0", "0.3.0"), 0);
  assert.ok(compareSemver("0.2.9", "0.3.0") < 0);
  assert.equal(compareSemver("invalid", "0.3.0"), 0);
});

test("formatUpdateNotice formats concise upgrade message", () => {
  const msg = formatUpdateNotice("cfpipe-cli", "0.3.0", "0.3.1");
  assert.match(msg, /cfpipe-cli 0\.3\.0 -> 0\.3\.1/);
  assert.match(msg, /npm i -g cfpipe-cli@latest/);
});

test("checkForUpdate fetches, caches, and respects TTL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cfpipe-update-test-"));
  const cachePath = join(dir, "update-check.json");
  const prevNoUpdate = process.env.CFPIPE_NO_UPDATE_NOTIFIER;
  const prevCi = process.env.CI;
  delete process.env.CFPIPE_NO_UPDATE_NOTIFIER;
  delete process.env.CI;

  try {
    let calls = 0;
    const fakeFetch = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({ version: "0.4.0" }),
      };
    };

    const first = await checkForUpdate({
      packageName: "cfpipe-cli",
      currentVersion: "0.3.0",
      cachePath,
      now: 1000,
      ttlMs: 10_000,
      fetchFn: fakeFetch,
    });
    assert.equal(calls, 1);
    assert.equal(first?.updateAvailable, true);
    assert.equal(first?.latestVersion, "0.4.0");
    assert.equal(first?.fromCache, false);

    const saved = JSON.parse(readFileSync(cachePath, "utf8"));
    assert.equal(saved.latestVersion, "0.4.0");

    // Second call within TTL uses cache without calling fetch
    const second = await checkForUpdate({
      packageName: "cfpipe-cli",
      currentVersion: "0.3.0",
      cachePath,
      now: 5000,
      ttlMs: 10_000,
      fetchFn: fakeFetch,
    });
    assert.equal(calls, 1);
    assert.equal(second?.fromCache, true);
    assert.equal(second?.updateAvailable, true);

    // Expired cache re-fetches
    const third = await checkForUpdate({
      packageName: "cfpipe-cli",
      currentVersion: "0.4.0",
      cachePath,
      now: 20_000,
      ttlMs: 10_000,
      fetchFn: fakeFetch,
    });
    assert.equal(calls, 2);
    assert.equal(third?.fromCache, false);
    assert.equal(third?.updateAvailable, false);
  } finally {
    if (prevNoUpdate !== undefined) process.env.CFPIPE_NO_UPDATE_NOTIFIER = prevNoUpdate;
    if (prevCi !== undefined) process.env.CI = prevCi;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("checkForUpdate respects CFPIPE_NO_UPDATE_NOTIFIER and handles errors silently", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cfpipe-update-err-"));
  const cachePath = join(dir, "update-check.json");
  const prevNoUpdate = process.env.CFPIPE_NO_UPDATE_NOTIFIER;
  const prevCi = process.env.CI;
  delete process.env.CI;

  try {
    process.env.CFPIPE_NO_UPDATE_NOTIFIER = "1";
    const disabled = await checkForUpdate({
      packageName: "cfpipe-cli",
      currentVersion: "0.3.0",
      cachePath,
      fetchFn: async () => {
        throw new Error("should not be called");
      },
    });
    assert.equal(disabled, null);

    delete process.env.CFPIPE_NO_UPDATE_NOTIFIER;
    const failed = await checkForUpdate({
      packageName: "cfpipe-cli",
      currentVersion: "0.3.0",
      cachePath,
      fetchFn: async () => {
        throw new Error("network down");
      },
    });
    assert.equal(failed, null);
  } finally {
    if (prevNoUpdate !== undefined) process.env.CFPIPE_NO_UPDATE_NOTIFIER = prevNoUpdate;
    if (prevCi !== undefined) process.env.CI = prevCi;
    rmSync(dir, { recursive: true, force: true });
  }
});
