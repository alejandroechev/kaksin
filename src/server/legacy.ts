/**
 * Pairspective was called PairPilot: what users already have keeps working — the old
 * PAIRPILOT_* environment variables, and ~/.pairpilot (settings, config, stored sessions).
 */
import fs from "node:fs/promises";
import path from "node:path";

const OLD_PREFIX = "PAIRPILOT_";
const NEW_PREFIX = "PAIRSPECTIVE_";

/** Each PAIRPILOT_X becomes PAIRSPECTIVE_X too, unless that is set. */
export function aliasLegacyEnv(env: Record<string, string | undefined> = process.env): void {
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(OLD_PREFIX) || value === undefined) continue;
    const renamed = NEW_PREFIX + key.slice(OLD_PREFIX.length);
    if (env[renamed] === undefined) env[renamed] = value;
  }
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

async function copyIfMissing(from: string, to: string): Promise<void> {
  if (await exists(to)) return;
  const data = await fs.readFile(from).catch(() => null);
  if (data === null) return;
  await fs.writeFile(to, data, { mode: 0o600, flag: "wx" }).catch(() => undefined);
  await fs.chmod(to, 0o600).catch(() => undefined);
}

/**
 * The first start after the rename: settings.json, config.json and the stored sessions
 * are copied from the old folder (files 0600, folders 0700). What the new folder already
 * has is never overwritten; the old folder is left as it was.
 */
export async function migrateLegacyConfig(newDir: string, oldDir: string): Promise<void> {
  if (!(await exists(oldDir))) return;
  await fs.mkdir(newDir, { recursive: true, mode: 0o700 });
  await fs.chmod(newDir, 0o700).catch(() => undefined);
  for (const name of ["settings.json", "config.json"]) await copyIfMissing(path.join(oldDir, name), path.join(newDir, name));
  const sessions = await fs.readdir(path.join(oldDir, "sessions")).catch(() => null);
  if (!sessions) return;
  await fs.mkdir(path.join(newDir, "sessions"), { recursive: true, mode: 0o700 });
  await fs.chmod(path.join(newDir, "sessions"), 0o700).catch(() => undefined);
  for (const name of sessions) if (name.endsWith(".json")) await copyIfMissing(path.join(oldDir, "sessions", name), path.join(newDir, "sessions", name));
}
