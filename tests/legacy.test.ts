/** Renamed from PairPilot, then Pairspective: what users already have keeps working. */
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aliasLegacyEnv, migrateLegacyConfig, migrateLegacyConfigs } from "../src/server/legacy";

const ROOT = path.resolve(".test-workspaces", `legacy-${process.pid}`);
afterEach(async () => {
  await fs.rm(ROOT, { recursive: true, force: true });
});

describe("aliasLegacyEnv: PAIRSPECTIVE_* and PAIRPILOT_* still work", () => {
  it("copies each PAIRSPECTIVE_X (else PAIRPILOT_X) to KAKSIN_X unless that's set", () => {
    const env: Record<string, string | undefined> = { PAIRPILOT_TOKEN: "oldest", PAIRPILOT_PORT: "1", KAKSIN_PORT: "2", PAIRPILOT_MODEL: "m1", PAIRSPECTIVE_MODEL: "m2", PAIRSPECTIVE_AGENT: "fake", OTHER: "x" };
    aliasLegacyEnv(env);
    expect(env.KAKSIN_TOKEN).toBe("oldest");
    expect(env.KAKSIN_PORT).toBe("2");
    expect(env.KAKSIN_MODEL).toBe("m2");
    expect(env.KAKSIN_AGENT).toBe("fake");
    expect(env.OTHER).toBe("x");
  });
});

describe("migrateLegacyConfigs: the newest old folder wins (~/.pairspective, then ~/.pairpilot)", () => {
  it("copies from ~/.pairspective first, then fills in from ~/.pairpilot", async () => {
    await fs.mkdir(path.join(ROOT, ".pairspective"), { recursive: true });
    await fs.mkdir(path.join(ROOT, ".pairpilot"), { recursive: true });
    await fs.writeFile(path.join(ROOT, ".pairspective", "settings.json"), '{"newer":true}');
    await fs.writeFile(path.join(ROOT, ".pairpilot", "settings.json"), '{"older":true}');
    await fs.writeFile(path.join(ROOT, ".pairpilot", "config.json"), '{"agent":"copilot"}');
    await migrateLegacyConfigs(path.join(ROOT, ".kaksin"), [path.join(ROOT, ".pairspective"), path.join(ROOT, ".pairpilot")]);
    expect(await fs.readFile(path.join(ROOT, ".kaksin", "settings.json"), "utf8")).toBe('{"newer":true}');
    expect(await fs.readFile(path.join(ROOT, ".kaksin", "config.json"), "utf8")).toBe('{"agent":"copilot"}');
  });
});

describe("migrateLegacyConfig: ~/.pairpilot → ~/.kaksin", () => {
  const oldDir = () => path.join(ROOT, ".pairpilot");
  const newDir = () => path.join(ROOT, ".kaksin");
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
