/**
 * Shared normalization for the Models tab "Common" grouping and the
 * `/api/model?common=` drill-down. Pure ESM with erasable types only, so
 * Node's type stripping can import it from scripts/check-common-models.mjs.
 */

/** Trailing OpenRouter-style routing aliases that never change the model. */
const ALIAS_TAGS = new Set([
  'free',
  'exacto',
  'nitro',
  'floor',
  'online',
  'extended',
  'beta',
  'latest',
]);

/** Trailing precision, quantization or runtime tags that keep the model. */
const QUANT_TAGS = new Set([
  'fp8',
  'fp16',
  'bf16',
  'fp4',
  'int4',
  'int8',
  'gguf',
  'awq',
  'gptq',
  'mlx',
]);

/** Snapshot stamps: `-1017`, `-20260806`, `-2024-08-06`. */
const DATE_SUFFIX = /-(?:\d{4}-\d{2}-\d{2}|\d{8}|\d{4})$/;

/** Leading/trailing separators trimmed after every strip step. */
const EDGE_SEPARATORS = /^[-\s_]+|[-\s_]+$/g;

function trimEdges(value: string): string {
  return value.replace(EDGE_SEPARATORS, '');
}

/** Strip known trailing tags in any order until nothing more applies. */
function stripSuffixes(value: string): string {
  let current = trimEdges(value);
  for (let guard = 0; guard < 16; guard += 1) {
    const previous = current;

    const colon = current.lastIndexOf(':');
    if (colon > 0 && ALIAS_TAGS.has(current.slice(colon + 1))) {
      const next = trimEdges(current.slice(0, colon));
      if (next) {
        current = next;
        continue;
      }
    }

    if (current.endsWith('-free')) {
      const next = trimEdges(current.slice(0, -'-free'.length));
      if (next) {
        current = next;
        continue;
      }
    }

    const dash = current.lastIndexOf('-');
    if (dash > 0 && QUANT_TAGS.has(current.slice(dash + 1))) {
      const next = trimEdges(current.slice(0, dash));
      if (next) {
        current = next;
        continue;
      }
    }

    const dated = DATE_SUFFIX.exec(current);
    if (dated && dated.index > 0) {
      const next = trimEdges(current.slice(0, dated.index));
      if (next) {
        current = next;
        continue;
      }
    }

    if (current === previous) break;
  }
  return current;
}

/** Display spelling: lowercase, vendor prefix and known suffixes removed. */
export function commonModelName(model: string): string {
  const raw = (model ?? '').toLowerCase().trim();
  if (!raw) return '';
  const slash = raw.lastIndexOf('/');
  const base = slash >= 0 ? raw.slice(slash + 1) : raw;
  return stripSuffixes(base) || raw;
}

/** Grouping key: the display name with `.`, `_` and spaces folded to `-`. */
export function commonModelKey(model: string): string {
  return commonModelName(model)
    .replace(/[._\s]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Token-weighted most frequent normalized name among raw ids; the
 * lexicographically smallest name wins a tie, so client and API agree.
 */
export function commonModelLabel(entries: Iterable<readonly [string, number]>): string {
  const weights = new Map<string, number>();
  for (const [raw, tokens] of entries) {
    const name = commonModelName(raw);
    weights.set(name, (weights.get(name) ?? 0) + tokens);
  }
  let label = '';
  let best = -1;
  for (const [name, tokens] of weights) {
    if (tokens > best || (tokens === best && name < label)) {
      label = name;
      best = tokens;
    }
  }
  return label;
}
