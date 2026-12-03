import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.CHAT_MCP_HOME = mkdtempSync(
  join(tmpdir(), "chat-mcp-auth-gh-cli-home-"),
);

const ROOT = new URL("../..", import.meta.url).pathname;

/**
 * 🛑 THE OPERATOR'S ACTUAL COMMAND, RUN AS A SUBPROCESS. `src/index.ts` runs
 * the CLI on import, so no in-process test can reach this path — and
 * `per-vendor-auth.test.ts` already covers `auth set-token` this way while
 * `set-gh-token` and `clear-gh-token` had none (#485).
 */
test("🛑 `auth set-gh-token` stores under GH_TOKEN from stdin", () => {
  const home = mkdtempSync(join(tmpdir(), "chat-mcp-auth-gh-set-"));

  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/index.ts", "auth", "set-gh-token"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHAT_MCP_HOME: home,
        NODE_TEST_CONTEXT: undefined,
      },
      input: "ghp_FROM-THE-CLI\n",
      encoding: "utf8",
    },
  );

  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /gh token stored/);

  const stored = readFileSync(join(home, "secrets.env"), "utf8");

  assert.match(stored, /^GH_TOKEN=ghp_FROM-THE-CLI$/m);
});

/**
 * 🛑 ARGV IS REFUSED ON THE LIVE COMMAND, NOT ONLY IN THE UNIT SEAM. A
 * regression that wired `authSecretStdinRefusal` into nothing would keep the
 * unit suite green while `ps` again saw the token.
 */
test("🛑 `auth set-gh-token` with a token on argv refuses, naming ps", () => {
  const home = mkdtempSync(join(tmpdir(), "chat-mcp-auth-gh-argv-"));

  const run = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/index.ts",
      "auth",
      "set-gh-token",
      "ghp_MUST-NOT-STORE",
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHAT_MCP_HOME: home,
        NODE_TEST_CONTEXT: undefined,
      },
      encoding: "utf8",
    },
  );

  assert.notEqual(run.status, 0);
  assert.match(`${run.stdout}${run.stderr}`, /readable via `ps`/);
  assert.equal(existsSync(join(home, "secrets.env")), false);
});

test("🛑 `auth clear-gh-token` removes GH_TOKEN and leaves the Claude token", () => {
  const home = mkdtempSync(join(tmpdir(), "chat-mcp-auth-gh-clear-"));

  const setClaude = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/index.ts", "auth", "set-token"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHAT_MCP_HOME: home,
        NODE_TEST_CONTEXT: undefined,
      },
      input: "sk-ant-oat-KEEPME\n",
      encoding: "utf8",
    },
  );

  assert.equal(setClaude.status, 0, `${setClaude.stdout}\n${setClaude.stderr}`);

  const setGh = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/index.ts", "auth", "set-gh-token"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHAT_MCP_HOME: home,
        NODE_TEST_CONTEXT: undefined,
      },
      input: "ghp_TO-CLEAR\n",
      encoding: "utf8",
    },
  );

  assert.equal(setGh.status, 0, `${setGh.stdout}\n${setGh.stderr}`);

  const clear = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/index.ts", "auth", "clear-gh-token"],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        CHAT_MCP_HOME: home,
        NODE_TEST_CONTEXT: undefined,
      },
      encoding: "utf8",
    },
  );

  assert.equal(clear.status, 0, `${clear.stdout}\n${clear.stderr}`);
  assert.match(clear.stdout, /gh token cleared/);
  assert.match(clear.stdout, /Claude token is untouched/);

  const stored = readFileSync(join(home, "secrets.env"), "utf8");

  assert.match(stored, /^CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat-KEEPME$/m);
  assert.doesNotMatch(stored, /GH_TOKEN/);
});
