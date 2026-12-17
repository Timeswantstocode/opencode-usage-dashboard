#!/usr/bin/env node
/**
 * Self-check for the Common model grouping rules in src/lib/commonModel.ts.
 *
 *   node scripts/check-common-models.mjs
 *
 * Node 24 strips the TypeScript annotations on import, so this exercises the
 * real normalizer the Models tab and /api/model use.
 */
import assert from 'node:assert/strict';
import { commonModelKey, commonModelLabel, commonModelName } from '../src/lib/commonModel.ts';

let checks = 0;

/** Every id normalizes to the same grouping key. */
function merges(expectedKey, ids) {
  for (const id of ids) {
    assert.equal(commonModelKey(id), expectedKey, `key of ${id}`);
  }
  checks += 1;
}

/** Every id stays in its own group. */
function distinct(ids) {
  const keys = ids.map((id) => commonModelKey(id));
  assert.equal(
    new Set(keys).size,
    ids.length,
    `expected distinct keys for ${JSON.stringify(ids)}: got ${JSON.stringify(keys)}`,
  );
  checks += 1;
}

function name(id, expected) {
  assert.equal(commonModelName(id), expected, `name of ${id}`);
  checks += 1;
}

// Real-world spellings seen in usage: vendor prefixes, case, :free, -free,
// snapshot stamps and dot-vs-dash all collapse into one group.
merges('deepseek-v4-1-flash', [
  'deepseek-ai/DeepSeek-V4.1-Flash-1017',
  'deepseek-v4.1-flash-free',
  'deepseek/deepseek-v4.1-flash:free',
]);
name('deepseek-ai/DeepSeek-V4.1-Flash-1017', 'deepseek-v4.1-flash');
merges('claude-fable-5-2', ['claude-fable-5.2', 'claude-fable-5-2']);
merges('glm-5-3-flash', ['glm-5.3-flash-free', 'glm-5-3-flash']);
merges('kimi-k3-1-pro', ['moonshotai/kimi-k3.1-pro', 'moonshotai/kimi-k3.1-pro:free']);
merges('deepseek-v4-1-flash-uncensored', [
  'dealignai/deepseek-v4.1-flash-uncensored-fp8',
  'dealignai/deepseek-v4.1-flash-uncensored-fp8:free',
  'lebrel/deepseek-v4.1-flash-uncensored',
]);
merges('ergo-1-0', ['amazon/ergo-1.0:free']);
merges('laguna-xs-2-1', ['poolside/laguna-xs-2.1']);
merges('glm-5-2', ['z-ai/glm-5.2', 'Z-AI/GLM-5.2', 'GLM-5-2']);
name('z-ai/glm-5.2', 'glm-5.2');
merges('kimi-k3-abliterated-v1', ['uniboshi/kimi-k3-abliterated-v1']);

// Quantization / runtime tags.
merges('foo-7b', [
  'foo-7b-fp8',
  'foo-7b-fp16',
  'foo-7b-bf16',
  'foo-7b-fp4',
  'foo-7b-int4',
  'foo-7b-int8',
  'foo-7b-gguf',
  'foo-7b-awq',
  'foo-7b-gptq',
  'foo-7b-mlx',
]);

// Snapshot / date stamps.
merges('foo-7b', ['foo-7b-1017', 'foo-7b-20260806', 'foo-7b-2026-08-06']);

// Routing aliases.
merges('foo-7b', [
  'foo-7b:free',
  'foo-7b:exacto',
  'foo-7b:nitro',
  'foo-7b:floor',
  'foo-7b:online',
  'foo-7b:extended',
  'foo-7b:beta',
  'foo-7b:latest',
  'foo-7b-free',
]);

// Stacked suffixes unwrap in any order.
merges('kimi-k3-1-pro', ['moonshotai/kimi-k3.1-pro-fp8:free', 'kimi-k3.1-pro-free-fp8']);

// Distinct families / versions must not collide.
distinct(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra']);
distinct(['gpt-6-astra', 'gpt-6.2-astra']);
distinct(['deepseek-v4-flash', 'deepseek-v4.1-flash']);
distinct(['minimax-m3', 'minimax-m3.1-flash']);
distinct(['hy3-free', 'hy4-flash-free']);
distinct(['ling-3.0-flash-free', 'ling-3.0-flash-fin-free']);
distinct(['laguna-xs-2.1', 'laguna-s-2.1']);
distinct(['abliterated-model-large-v2', 'abliterated-model-large-v2-flash']);
distinct(['deepseek-v4.1-flash-abliterated-free', 'deepseek-v4.1-flash-free']);
distinct(['moonshotai/kimi-k3.1-pro', 'uniboshi/kimi-k3-abliterated-v1']);
distinct(['muse-spark-1.2-contributor-free', 'muse-spark-1.3-contributor-free']);
distinct(['z-ai/glm-5.1', 'z-ai/glm-5.2', 'glm-5.3-flash']);
// Arbitrary colon tags are not aliases and must stay apart.
distinct(['qwen3:8b', 'qwen3:14b']);

// Display label is the token-weighted name, lexicographic on ties.
assert.equal(
  commonModelLabel([
    ['claude-fable-5-2', 4_100_893],
    ['claude-fable-5.2', 334_731_299],
  ]),
  'claude-fable-5.2',
);
checks += 1;
assert.equal(commonModelLabel([['b-1', 5], ['a-1', 5]]), 'a-1');
checks += 1;
assert.equal(commonModelName(''), '');
assert.equal(commonModelKey('  '), '');
checks += 1;

console.log(`common-model: ${checks} checks passed`);
