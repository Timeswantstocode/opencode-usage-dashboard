/**
 * Pure folder-name rules for project attribution. A folder under
 * Documents/GitHub is a project only when it passes these checks; the session
 * workspace directory is the strongest signal when it names one.
 */

/**
 * Common folder names inside a repository. A path like
 * `Documents/GitHub/foo/src/...` is still the `foo` project, and a session that
 * only ever mentions one of these has no project of its own (`root`).
 */
export const NON_PROJECT_FOLDERS = new Set([
  'src',
  'node_modules',
  'dist',
  'build',
  '.next',
  'public',
  'assets',
  'components',
  'lib',
  'app',
  'test',
  'tests',
  'docs',
  'coverage',
  'bin',
  'tmp',
  'temp',
  '__pycache__',
  'nul',
  'users',
  // A hallucinated path that is not a repository of its own.
  'opencode-src',
]);

/** Normalized folder name, or null when the segment is not a project folder. */
export function validProjectFolder(raw: string): string | null {
  if (!raw) return null;
  let name = raw;
  if (name.startsWith('.')) return null;
  if (/\.[a-z0-9]{1,5}$/i.test(name)) return null;
  name = name.replace(/\.+$/, '');
  if (!name) return null;
  // CLI flags (--version, -p), single letters and fragments with spaces are
  // not folders, and a `…-src` folder is a source snapshot rather than a project.
  if (name.startsWith('-') || /\s/.test(name)) return null;
  if (name.length < 2) return null;
  if (/-src$/i.test(name)) return null;
  if (NON_PROJECT_FOLDERS.has(name.toLowerCase())) return null;
  return name;
}

/** Project folder named by a session directory under Documents/GitHub, if any. */
export function projectFromDirectory(directory: string | null | undefined): string | null {
  if (!directory) return null;
  const match = /Documents[\\/]+GitHub(?:[\\/]+([^\\/]+))?/i.exec(directory);
  if (!match || !match[1]) return null;
  return validProjectFolder(match[1]);
}
