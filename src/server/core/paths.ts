import path from "node:path";

export class PathError extends Error {}

/** Resolve a workspace-relative path, rejecting anything that escapes the workspace. */
export function resolveInWorkspace(root: string, rel: string): string {
  if (typeof rel !== "string" || rel.trim() === "") throw new PathError("Path must be a non-empty string.");
  if (rel.includes("\0")) throw new PathError("Path contains a NUL byte.");
  const absRoot = path.resolve(root);
  const target = path.resolve(absRoot, rel);
  const relative = path.relative(absRoot, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new PathError(`Path "${rel}" is outside the workspace.`);
  }
  return target;
}

/** Normalised workspace-relative display path (forward slashes). */
export function toRelative(root: string, abs: string): string {
  return path.relative(path.resolve(root), abs).split(path.sep).join("/");
}
