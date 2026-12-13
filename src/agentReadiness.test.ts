import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { evaluateAgentReadiness } from './agent.js';
import { IssueFields, renderIssueBody } from './issueContract.js';
import { builderReady } from './fixtures/builderReady.js';

function fixture() {
  return IssueFields.parse({
    title: 'Reject invalid widget identifiers before persistence',
    issueType: 'Task',
    points: 2,
    problem: 'The Project Todo column tracks work; TODO/TBD are literal documentation.',
    outcome: 'Reject malformed widget identifiers.',
    acceptanceCriteria: [
      {
        behavior: 'An invalid widget identifier returns an error without a write.',
        verifiedBy: 'A synthetic mock asserts no write.',
      },
    ],
    outOfScope: ['Changing storage.'],
    context: { files: ['src/absent.ts'], components: [], evidence: [] },
  });
}
function evaluate(overrides: Partial<Parameters<typeof evaluateAgentReadiness>[0]> = {}) {
  const issue = fixture();
  return evaluateAgentReadiness({
    title: issue.title,
    body: renderIssueBody(issue),
    points: 2,
    priority: 'High',
    issueType: 'Task',
    repoRoot: undefined,
    ...overrides,
  });
}

test('readiness from a non-git directory accepts Todo prose, absent paths and portable non-command verification', () => {
  const prior = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'typed-readiness-'));
  try {
    process.chdir(root);
    const result = evaluate();
    assert.equal(result.ready, true);
    assert.deepEqual(result.failures, []);
  } finally {
    process.chdir(prior);
    rmSync(root, { recursive: true, force: true });
  }
});
test('one or eight observable criteria are valid; count warns above seven', () => {
  for (const count of [1, 8]) {
    const issue = fixture();
    issue.acceptanceCriteria = Array.from({ length: count }, () => ({ ...issue.acceptanceCriteria[0]! }));
    const result = evaluate({ body: renderIssueBody(issue) });
    assert.equal(result.ready, true);
    assert.equal(
      result.warnings.some((w) => w.code === 'many-criteria'),
      count === 8,
    );
  }
});
for (const [name, override, code] of [
  ['missing live Points', { points: undefined }, 'points'],
  ['missing live Priority', { priority: undefined }, 'priority'],
  ['missing live issue type', { issueType: undefined }, 'issue-type'],
  ['open native blocker', { blockedBy: [17] }, 'blocked'],
  ['tracking parent', { trackingParent: true }, 'tracking-parent'],
] as const)
  test(name + ' blocks independently of a valid body', () => {
    const result = evaluate(override);
    assert.equal(result.ready, false);
    assert.ok(result.failures.some((f) => f.code === code));
  });
test('draft and structured open questions block even without TODO markers', () => {
  for (const changed of [{ draft: true }, { openQuestions: ['Select the persistence contract.'] }]) {
    const issue = { ...fixture(), ...changed };
    assert.equal(evaluate({ body: renderIssueBody(issue) }).ready, false);
  }
});
test('native Points drift and visible/payload divergence cannot pass canonical readiness', () => {
  assert.ok(evaluate({ points: 3 }).failures.some((f) => f.code === 'points.sync'));
  assert.ok(
    evaluate({ body: renderIssueBody(fixture()).replace('## Status', '## Changed status') }).failures.some(
      (f) => f.code === 'body.canonical',
    ),
  );
});

test('a legacy Ready issue without builder is ready and warns builder.unset; a builder-ready one does not', () => {
  const legacy = evaluate();
  assert.equal(legacy.ready, true);
  assert.ok(legacy.warnings.some((w) => w.code === 'builder.unset'));
  const built = builderReady();
  const result = evaluate({ title: built.title, body: renderIssueBody(built) });
  assert.equal(result.ready, true);
  assert.deepEqual(result.warnings, []);
});

test('a moneyPath issue with no Owner OK is ready and carries the ownerOk warning', () => {
  const issue = IssueFields.parse({ ...builderReady(), moneyPath: true });
  const result = evaluate({ title: issue.title, body: renderIssueBody(issue) });
  assert.equal(result.ready, true);
  assert.deepEqual(result.failures, []);
  assert.ok(result.warnings.some((w) => w.code === 'ownerOk'));
});

test('an already-Ready issue with a local path, no Prior work and a long contract is ready and warns', () => {
  const issue = {
    ...builderReady(),
    priorWork: undefined,
    outcome: Array.from({ length: 800 }, () => 'w').join(' '),
    proof: ['.local/operator/run.sh'],
  };
  const result = evaluate({ title: issue.title, body: renderIssueBody(issue) });
  assert.equal(result.ready, true);
  const codes = result.warnings.map((w) => w.code);
  for (const code of ['priorWork', 'local-path', 'contract-words']) assert.ok(codes.includes(code), code);
});

test('a start-order fence warns fences.start-order and does not block readiness', () => {
  const issue = { ...fixture(), fences: ['Start after ai#6481 merges (same files)'] };
  const result = evaluate({ body: renderIssueBody(issue) });
  assert.equal(result.ready, true);
  assert.equal(result.warnings.filter((w) => w.code === 'fences.start-order').length, 1);
});
test('the blocked failure names each open native blocker', () => {
  const message = (blockedBy: number[]) => evaluate({ blockedBy }).failures.find((f) => f.code === 'blocked')?.message;
  assert.match(message([17]) ?? '', /#17/u);
  assert.match(message([17, 18]) ?? '', /#17, #18/u);
  assert.equal(message([]), undefined);
});

test('a Draft reports every write-gate failure beside draft, and a clean Draft only draft', () => {
  const draftEvaluate = (issue: ReturnType<typeof builderReady>) =>
    evaluate({ title: issue.title, body: renderIssueBody(issue) });
  const codes = (result: ReturnType<typeof draftEvaluate>) => result.failures.map((f) => `${f.code}:${f.field}`);
  const base = { ...builderReady(), draft: true };

  assert.deepEqual(
    draftEvaluate(base).failures.map((f) => f.code),
    ['draft'],
  );

  const local = draftEvaluate({ ...base, extends: ['.local/operator/run.sh'] });
  assert.equal(local.ready, false);
  assert.deepEqual(codes(local), ['draft:draft', 'local-path:extends.0']);

  const unbuilt = draftEvaluate({ ...base, builder: undefined });
  assert.equal(unbuilt.ready, false);
  assert.ok(codes(unbuilt).includes('draft:draft'));
  assert.ok(codes(unbuilt).includes('builder.missing:builder'));
});

test('a non-draft issue citing a local path warns local-path and does not fail', () => {
  const issue = { ...builderReady(), decisions: ['Run .local/operator/run.sh first.'] };
  const result = evaluate({ title: issue.title, body: renderIssueBody(issue) });
  assert.equal(result.ready, true);
  assert.ok(result.warnings.some((w) => w.code === 'local-path' && w.field === 'decisions.0'));
  assert.ok(!result.failures.some((f) => f.code === 'local-path'));
});
