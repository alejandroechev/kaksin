/** Renamed from PairPilot: what users already have keeps working. */
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aliasLegacyEnv, migrateLegacyConfig } from "../src/server/legacy";

const ROOT = path.resolve(".test-workspaces", `legacy-${process.pid}`);
afterEach(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});

describe("aliasLegacyEnv: PAIRPILOT_* still works", () => {
  it("copies each PAIRPILOT_X to PAIRSPECTIVE_X unless that's set", () => {
    const env: Record<string, string | undefined> = { PAIRPILOT_TOKEN: "old", PAIRPILOT_PORT: "1", PAIRSPECTIVE_PORT: "2", OTHER: "x" };
    aliasLegacyEnv(env);
    expect(env.PAIRSPECTIVE_TOKEN).toBe("old");
    expect(env.PAIRSPECTIVE_PORT).toBe("2");
    expect(env.OTHER).toBe("x");
  });
});

describe("migrateLegacyConfig: ~/.pairpilot → ~/.pairspective", () => {
  const oldDir = () => path.join(ROOT, ".pairpilot");
  const newDir = () => path.join(ROOT, ".pairspective");
  const mode = async (p: string) => (await fs.stat(p)).mode & 0o777;

  it("copies settings.json, config.json and the stored sessions (0600, folders 0700) when the new ones don't exist", async () => {
    await fs.mkdir(path.join(oldDir(), "sessions"), { recursive: true });
    await fs.writeFile(path.join(oldDir(), "settings.json"), '{"muted":true}');
    await fs.writeFile(path.join(oldDir(), "config.json"), '{"agent":"copilot"}');
    await fs.writeFile(path.join(oldDir(), "sessions", "a.json"), "{}");
    await migrateLegacyConfig(newDir(), oldDir());
    expect(await fs.readFile(path.join(newDir(), "settings.json"), "utf8")).toBe('{"muted":true}');
    expect(await fs.readFile(path.join(newDir(), "config.json"), "utf8")).toBe('{"agent":"copilot"}');
    expect(await fs.readFile(path.join(newDir(), "sessions", "a.json"), "utf8")).toBe("{}");
    expect(await mode(path.join(newDir(), "settings.json"))).toBe(0o600);
    expect(await mode(path.join(newDir(), "config.json"))).toBe(0o600);
    expect(await mode(path.join(newDir(), "sessions", "a.json"))).toBe(0o600);
    expect(await mode(newDir())).toBe(0o700);
    expect(await mode(path.join(newDir(), "sessions"))).toBe(0o700);
    // The old ones are left as they were.
    expect(await fs.readFile(path.join(oldDir(), "settings.json"), "utf8")).toBe('{"muted":true}');
  });

  it("never overwrites what the new folder has; nothing to do without an old folder", async () => {
    await fs.mkdir(oldDir(), { recursive: true });
    await fs.mkdir(newDir(), { recursive: true });
    await fs.writeFile(path.join(oldDir(), "settings.json"), '{"muted":true}');
    await fs.writeFile(path.join(newDir(), "settings.json"), '{"muted":false}');
    await migrateLegacyConfig(newDir(), oldDir());
    expect(await fs.readFile(path.join(newDir(), "settings.json"), "utf8")).toBe('{"muted":false}');
    await migrateLegacyConfig(path.join(ROOT, "fresh"), path.join(ROOT, "missing"));
    await expect(fs.stat(path.join(ROOT, "fresh"))).rejects.toThrow();
  });
});
