import type { DatabaseSync } from 'node:sqlite';
import { readMeta, transaction, writeMeta } from './meta';
import { projectFromDirectory, validProjectFolder } from './projectPaths';

/**
 * Project attribution.
 *
 * A session launched inside Documents/GitHub/<folder> belongs to that folder.
 * Workspace-root sessions vote over valid Documents/GitHub/<folder> paths in
 * their tool calls instead. The most frequent original casing becomes the
 * display name. Folders that are really paths inside a repo (`src`,
 * `node_modules`, `dist`, .) never vote. Sessions with no usable match are
 * `root` (the workspace root).
 *
 * Older sessions keep their tool calls in `part`; newer ones embed the same
 * payload in `session_message.data`. Both are scanned, part first, because a
 * part match is always the better signal.
 */

/**
 * Bump when the attribution rules change. A stored value older than this makes
 * attributeProjects re-check every session once, keeping existing assignments
 * when the pruned source history no longer holds evidence.
 */
export const PROJECT_ALGO_VERSION = 5;
const PROJECT_ALGO_KEY = 'project_algo_version';

const PATH_RE = /Documents[\\/]+GitHub([\\/]+)([A-Za-z0-9._@+-]+)/g;

type FolderCounts = Map<string, { total: number; casings: Map<string, number> }>;

type PayloadRow = { data: string };

function tallyFolder(counts: FolderCounts, name: string, key: string): void {
  const entry = counts.get(key) ?? { total: 0, casings: new Map<string, number>() };
  entry.total += 1;
  entry.casings.set(name, (entry.casings.get(name) ?? 0) + 1);
  counts.set(key, entry);
}

function collectFolders(data: string, counts: FolderCounts): void {
  PATH_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PATH_RE.exec(data)) !== null) {
    const separator = match[1];
    // Inside JSON text a real Windows separator is `\\`; a lone `\` is an
    // escape sequence, e.g. `GitHub\n` from a trailing newline.
    if (separator === '\\') continue;
    const name = validProjectFolder(match[2]);
    if (name) tallyFolder(counts, name, name.toLowerCase());
  }
}

function bestSlug(counts: FolderCounts): string {
  let slug = 'root';
  let best = 0;
  for (const [key, entry] of counts) {
    if (entry.total > best) {
      best = entry.total;
      slug = key;
    }
  }
  return slug;
}

function bestCasing(entry: Record<string, number>, fallback: string): string {
  let name = fallback;
  let best = -1;
  for (const [casing, count] of Object.entries(entry)) {
    if (count > best) {
      best = count;
      name = casing;
    }
  }
  return name;
}

/** Display name per project slug, persisted in `meta`. */
export function readProjectNames(cache: DatabaseSync): Record<string, string> {
  const raw = readMeta(cache, 'project_names');
  if (!raw) return { root: 'GitHub root' };
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    return { root: 'GitHub root', ...parsed };
  } catch {
    return { root: 'GitHub root' };
  }
}

/**
 * Attribute every session that has messages and is new, dirty (new messages
 * arrived), missing its directory's project, or has an outdated rule version.
 * Returns the ids whose project changed; `applyProjects` copies them to msg.
 *
 * A session directory under Documents/GitHub/<project> wins outright. Sessions
 * launched from the workspace root fall back to a vote over path strings in
 * their tool payloads. Older sessions keep their tool calls in `part`; newer
 * ones embed the same payload in `session_message.data`.
 */
export function attributeProjects(
  source: DatabaseSync,
  cache: DatabaseSync,
  dirty?: ReadonlySet<string>,
): Set<string> {
  const storedVersion = Number(readMeta(cache, PROJECT_ALGO_KEY) ?? 0);
  const stale = !Number.isFinite(storedVersion) || storedVersion < PROJECT_ALGO_VERSION;

  const sessionRows = cache
    .prepare(`
      select s.id, s.directory, s.project from sess s
      where exists (select 1 from msg m where m.session_id = s.id)
    `)
    .all() as { id: string; directory: string | null; project: string | null }[];
  const pendingRows = stale
    ? sessionRows
    : sessionRows.filter((row) => {
        if (row.project === null) return true;
        if (dirty?.has(row.id)) return true;
        const fromDirectory = projectFromDirectory(row.directory);
        return fromDirectory !== null && fromDirectory.toLowerCase() !== row.project;
      });
  if (pendingRows.length === 0) {
    if (stale) writeMeta(cache, PROJECT_ALGO_KEY, String(PROJECT_ALGO_VERSION));
    return new Set();
  }

  const partRows = source.prepare("select data from part where session_id = ? and data like '%GitHub%'");
  const messageRows = source.prepare(
    "select data from session_message where session_id = ? and data like '%GitHub%'",
  );

  let casings: Record<string, Record<string, number>> = {};
  const rawCasings = readMeta(cache, 'project_casings');
  if (rawCasings) {
    try {
      casings = JSON.parse(rawCasings) as Record<string, Record<string, number>>;
    } catch {
      casings = {};
    }
  }
  const knownSlugs = new Set(Object.keys(casings));
  const assignments = new Map<string, string>();
  const changed = new Set<string>();

  for (const row of pendingRows) {
    const counts: FolderCounts = new Map();
    const fromDirectory = projectFromDirectory(row.directory);
    let slug: string;
    if (fromDirectory) {
      slug = fromDirectory.toLowerCase();
      tallyFolder(counts, fromDirectory, slug);
    } else {
      for (const payload of partRows.all(row.id) as PayloadRow[]) collectFolders(payload.data, counts);
      if (counts.size === 0) {
        for (const payload of messageRows.all(row.id) as PayloadRow[]) collectFolders(payload.data, counts);
      }
      // Source history can be pruned or trimmed: no fresh evidence keeps the
      // existing assignment instead of erasing project history to root.
      slug = counts.size > 0 ? bestSlug(counts) : (row.project ?? 'root');
    }
    assignments.set(row.id, slug);
    if (row.project !== slug) changed.add(row.id);
    // Re-attributes keep existing casing totals stable; only new sessions and
    // unseen slugs add to the vote.
    if (row.project === null || !knownSlugs.has(slug)) {
      for (const [folderSlug, entry] of counts) {
        const target = casings[folderSlug] ?? {};
        for (const [casing, count] of entry.casings) {
          target[casing] = (target[casing] ?? 0) + count;
        }
        casings[folderSlug] = target;
        knownSlugs.add(folderSlug);
      }
    }
  }

  const names: Record<string, string> = { root: 'GitHub root' };
  for (const [slug, entry] of Object.entries(casings)) {
    names[slug] = bestCasing(entry, slug);
  }

  transaction(cache, () => {
    const update = cache.prepare('update sess set project = ? where id = ?');
    for (const row of pendingRows) update.run(assignments.get(row.id) ?? 'root', row.id);
    writeMeta(cache, 'project_casings', JSON.stringify(casings));
    writeMeta(cache, 'project_names', JSON.stringify(names));
    writeMeta(cache, PROJECT_ALGO_KEY, String(PROJECT_ALGO_VERSION));
  });

  return changed;
}
