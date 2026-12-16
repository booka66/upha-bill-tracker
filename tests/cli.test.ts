import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const cli = (...args: string[]) =>
  spawnSync(join(root, "node_modules", ".bin", "tsx"), [join(root, "src", "cli.ts"), ...args], {
    cwd: root,
    env: { PATH: process.env.PATH ?? "" },
    encoding: "utf8",
  });

describe("CLI", () => {
  it("verify-schema explains what to do when no token is set", () => {
    const r = cli("verify-schema");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/UTAH_LEG_TOKEN is not set/);
  });

  it("a live run without a token stops with a clear message", () => {
    const r = cli("run");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/UTAH_LEG_TOKEN is not set/);
  });
});
