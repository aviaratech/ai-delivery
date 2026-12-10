import assert from 'node:assert/strict';
import { test } from 'vitest';
import { renderIssueBody } from './issueContract.js';
import { fixtureFields, inertTarget } from './fixtures/inertTarget.js';

const ROUTES = {
  issue: 'issues.get',
  values: 'GET /repos/{owner}/{repo}/issues/{issue_number}/issue-field-values',
  children: 'issues.listSubIssues',
  catalog: 'GET /orgs/{org}/issue-fields',
  patch: 'issues.update',
} as const;

function counts(calls: { name: string }[]) {
  return Object.fromEntries(
    Object.entries(ROUTES).map(([key, route]) => [key, calls.filter((call) => call.name === route).length]),
  );
}

const bodyUpdate = { issueNumber: 17, body: renderIssueBody({ ...fixtureFields, problem: 'A narrower problem.' }) };

test('a body-only issue_update reads each REST resource once before and once after its write', async () => {
  const f = inertTarget();
  const c = await f.connect();
  const cold = await c.call('issue_update', bodyUpdate);
  assert.equal(cold.response.isError, undefined, cold.text);
  assert.deepEqual(counts(f.calls), { issue: 2, values: 2, children: 2, catalog: 1, patch: 1 });

  f.calls.length = 0;
  const warm = await c.call('issue_update', {
    ...bodyUpdate,
    body: renderIssueBody({ ...fixtureFields, problem: 'A second narrower problem.' }),
  });
  assert.equal(warm.response.isError, undefined, warm.text);
  assert.deepEqual(counts(f.calls), { issue: 2, values: 2, children: 2, catalog: 0, patch: 1 });
});

test('issue_info, issue_update and issue_ready_check share one org issue-fields read', async () => {
  const f = inertTarget();
  const c = await f.connect();
  assert.equal((await c.call('issue_info', { issueNumber: 17 })).response.isError, undefined);
  assert.equal((await c.call('issue_update', bodyUpdate)).response.isError, undefined);
  assert.equal((await c.call('issue_ready_check', { issueNumber: 17 })).response.isError, undefined);
  assert.equal(counts(f.calls).catalog, 1);
});

test('a catalog conflict drops the cached list so the next call reads it fresh', async () => {
  const f = inertTarget();
  const request = f.rest.request;
  let stray = false;
  f.rest.request = (async (route: string, input: Record<string, unknown>) => {
    const response = await request(route, input);
    if (route === ROUTES.values && stray)
      return {
        data: [
          ...(response.data as unknown[]),
          { issue_field_id: 999, issue_field_name: 'Stray', data_type: 'text', value: 'x' },
        ],
      };
    return response;
  }) as typeof f.rest.request;
  const c = await f.connect();
  assert.equal((await c.call('issue_info', { issueNumber: 17 })).response.isError, undefined);
  stray = true;
  const conflict = await c.call('issue_info', { issueNumber: 17 });
  assert.match(conflict.text, /Native issue field readback conflicts with its catalog\./u);
  stray = false;
  f.calls.length = 0;
  assert.equal((await c.call('issue_info', { issueNumber: 17 })).response.isError, undefined);
  assert.equal(counts(f.calls).catalog, 1);
});

test('readback still refuses a foreign issue identity after the write', async () => {
  const f = inertTarget();
  const get = f.rest.issues.get;
  let reads = 0;
  f.rest.issues.get = (async (input: unknown) => {
    const response = await get(input as never);
    reads += 1;
    return reads >= 2 ? { data: { ...response.data, node_id: 'I_foreign' } } : response;
  }) as typeof get;
  const c = await f.connect();
  const result = await c.call('issue_update', bodyUpdate);
  assert.equal(result.response.isError, true);
  assert.equal((JSON.parse(result.text) as { status: string }).status, 'update-incomplete');
});
