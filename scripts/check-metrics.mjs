#!/usr/bin/env node
/**
 * Self-check for the metric helpers fixed alongside the cross-tab audit:
 * five-hour session blocks, active-interval concurrency and project folders.
 *
 *   node scripts/check-metrics.mjs
 */
import assert from 'node:assert/strict';
import { buildSessionBlocks, blockWindowLabel } from '../src/lib/sessionBlocks.ts';
import { peakConcurrent } from '../src/lib/activeTime.ts';
import { projectFromDirectory, validProjectFolder } from '../src/lib/projectPaths.ts';

let checks = 0;
function check(label, fn) {
  fn();
  checks += 1;
  console.log(`ok ${checks} - ${label}`);
}

check('block windows are disjoint and cover 24 hours', () => {
  const labels = [0, 5, 10, 15, 20].map((start) => blockWindowLabel(start, true));
  assert.deepEqual(labels, ['00:00-05:00', '05:00-10:00', '10:00-15:00', '15:00-20:00', '20:00-24:00']);
  assert.equal(new Set(labels).size, 5);
  assert.equal(blockWindowLabel(20), '20-24');
});

check('blocks include every session and sum to total tokens', () => {
  const at = (hour) => Date.UTC(2026, 11, 26, hour, 30);
  const sessions = [
    { startedAt: at(0), tokens: 10, cost: 1 },
    { startedAt: at(4), tokens: 20, cost: 2 },
    { startedAt: at(23), tokens: 30, cost: 3 },
    { startedAt: at(20), tokens: 40, cost: 4 },
  ];
  const report = buildSessionBlocks(sessions, 0);
  assert.equal(report.totalTokens, 100);
  assert.equal(report.buckets.reduce((sum, bucket) => sum + bucket.tokens, 0), 100);
  assert.deepEqual(
    report.buckets.map((bucket) => [bucket.start, bucket.tokens, bucket.sessions]),
    [[0, 30, 2], [5, 0, 0], [10, 0, 0], [15, 0, 0], [20, 70, 2]],
  );
  assert.equal(report.heaviest?.start, 20);
  assert.equal(report.heaviest?.date, '2026-12-26');
});

check('concurrency counts overlapping active intervals, not touching ones', () => {
  const overlap = peakConcurrent([
    { start: 0, end: 10 },
    { start: 5, end: 10 },
    { start: 10, end: 20 },
  ]);
  assert.equal(overlap.peak, 2);
  assert.equal(overlap.at, 5);
  const sequential = peakConcurrent([
    { start: 0, end: 5 },
    { start: 5, end: 10 },
  ]);
  assert.equal(sequential.peak, 1);
});

check('workspace directory beats tool-call voting and junk folders are rejected', () => {
  assert.equal(projectFromDirectory('C:/work/Documents/GitHub/FAM'), 'FAM');
  assert.equal(projectFromDirectory('C:/work/Documents/GitHub/FAM/src/app'), 'FAM');
  assert.equal(projectFromDirectory('C:/work/Documents/GitHub'), null);
  assert.equal(projectFromDirectory('C:/work/Documents/GitHub/__pycache__'), null);
  assert.equal(validProjectFolder('agents.md'), null);
  assert.equal(validProjectFolder('9'), null);
  assert.equal(validProjectFolder('node_modules'), null);
  assert.equal(validProjectFolder('FAM'), 'FAM');
});

console.log(`${checks} checks passed`);
