import fs from 'fs';
import path from 'path';
import { loadConfig, saveConfig } from '../../config/loader.js';

/**
 * Resolve a path to its canonical real path by resolving the deepest existing
 * ancestor via fs.realpathSync and rejoining any not-yet-created suffix.
 * This prevents symlink escape attacks for both existing files and newly created files.
 */
export function resolveCanonicalPath(inputPath: string): string {
  const absPath = path.resolve(inputPath);
  const trailingSegments: string[] = [];
  let current = absPath;

  while (true) {
    try {
      const real = fs.realpathSync(current);
      if (trailingSegments.length === 0) {
        return real;
      }
      return path.join(real, ...trailingSegments.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        // Reached filesystem root without finding an existing path
        return absPath;
      }
      trailingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Checks if a given directory is trusted based on the trusted workspaces list.
 * A directory is considered trusted if it matches a trusted path exactly
 * or is a subfolder of an already trusted workspace.
 */
export function isWorkspaceTrusted(dir: string, trustedWorkspaces?: string[]): boolean {
  if (!dir) return false;
  const list = trustedWorkspaces || loadConfig().trustedWorkspaces || [];
  if (list.length === 0) return false;

  const targetDir = resolveCanonicalPath(dir);

  for (const trusted of list) {
    const trustedAbs = resolveCanonicalPath(trusted);
    if (targetDir === trustedAbs) {
      return true;
    }
    const rel = path.relative(trustedAbs, targetDir);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return true;
    }
  }

  return false;
}

/**
 * Adds a workspace directory to the persistent trusted workspaces list in config.json.
 */
export function addTrustedWorkspace(dir: string): void {
  const absDir = resolveCanonicalPath(dir);
  const config = loadConfig();
  const currentList = config.trustedWorkspaces || [];

  if (!currentList.some((p) => resolveCanonicalPath(p) === absDir)) {
    const updated = [...currentList, absDir];
    saveConfig({ trustedWorkspaces: updated });
  }
}

/**
 * Removes a workspace directory from the persistent trusted workspaces list.
 */
export function removeTrustedWorkspace(dir: string): void {
  const absDir = resolveCanonicalPath(dir);
  const config = loadConfig();
  const currentList = config.trustedWorkspaces || [];

  const updated = currentList.filter((p) => resolveCanonicalPath(p) !== absDir);
  saveConfig({ trustedWorkspaces: updated });
}

/**
 * Validates whether a target file/directory path is strictly contained within
 * the workspace root directory, preventing both directory traversal and symlink escape attacks.
 */
export function isPathContained(targetPath: string, workspaceRoot: string): boolean {
  if (!targetPath || !workspaceRoot) return false;

  const absRoot = resolveCanonicalPath(workspaceRoot);
  const rawTarget = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(absRoot, targetPath);
  const absTarget = resolveCanonicalPath(rawTarget);

  if (absTarget === absRoot) return true;

  const rel = path.relative(absRoot, absTarget);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}
