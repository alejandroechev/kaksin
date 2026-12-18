import { workspaceFiles } from "./workspaceFiles";

/** List workspace files (relative, forward slashes): no build output or vendored folders, nothing .gitignore ignores. */
export async function listFiles(root: string, limit = 500, maxDepth = 6): Promise<string[]> {
  return workspaceFiles(root, { limit, maxDepth });
}
