import type { WorkFiles } from "../shared/protocol";

/** Files on disk plus the virtual ones the driver is working on (maybe not saved yet), sorted. */
export function listedFiles(files: string[], work: WorkFiles): string[] {
  const all = new Set(files);
  if (work.editing) all.add(work.editing);
  for (const f of work.unfinished) all.add(f);
  return [...all].sort((a, b) => a.localeCompare(b));
}
