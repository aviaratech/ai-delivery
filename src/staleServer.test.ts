import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, test, vi } from 'vitest';
import * as dispatch from './dispatch.js';
import * as issues from './issue.js';
import { createAiDeliveryMcpServer } from './mcp/index.js';
import { IssueFields, renderIssueBody } from './issueContract.js';
import { builderReady } from './fixtures/builderReady.js';
import { PACKAGE_VERSION } from './version.js';

const OWNER = '@aviaratech/ai-delivery.plugin@1';
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stale-server-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/** A managed install layout: <root>/marketplace/versions/<running>/plugins/ai-delivery/runtime/dist/cli.js. */
function layout(state: string | undefined): { entry: string; plugin: string } {
  const plugin = join(root, 'marketplace', 'versions', PACKAGE_VERSION, 'plugins', 'ai-delivery');
  mkdirSync(join(plugin, 'runtime', 'dist'), { recursive: true });
  if (state !== undefined) writeFileSync(join(root, 'state.json'), state);
  return { entry: join(plugin, 'runtime', 'dist', 'cli.js'), plugin };
}
const state = (extra: Record<string, unknown> = {}, currentVersion = '9.9.9') =>
  JSON.stringify({ owner: OWNER, currentVersion, ...extra });

async function call(
  runtimeEntryPath: string | undefined,
  name: string,
  args: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<{ isError?: boolean; content: { type: string; text: string }[] }> {
  const server = createAiDeliveryMcpServer({
    repoRoot: '/unrelated',
    repo: 'example/widget',
    ...extra,
    ...(runtimeEntryPath === undefined ? {} : { runtimeEntryPath }),
  });
  const client = new Client({ name: 'stale-server', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return (await client.callTool({ name, arguments: args })) as Awaited<ReturnType<typeof call>>;
  } finally {
    await client.close();
    await server.close();
  }
}
const NOTICE = `This session's ai-delivery MCP server is ${PACKAGE_VERSION} but 9.9.9 is installed, so its rules may differ. Start a new session to load 9.9.9; /clear and /reload-plugins keep this server.`;

test('a stale managed server appends the notice to invalid-argument and thrown-error replies', async () => {
  const { entry } = layout(state());
  // issue_comment's registered schema is loose, so its refusal comes from the handler; the SDK rejects other bad arguments before the handler runs.
  const invalid = await call(entry, 'issue_comment', { issueNumber: 1 });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.content.at(-1)?.text, NOTICE);

  vi.spyOn(dispatch, 'executeTool').mockRejectedValue(new Error('boom'));
  const thrown = await call(entry, 'issue_info', { issueNumber: 1 });
  assert.equal(thrown.isError, true);
  assert.deepEqual(
    thrown.content.map(({ text }) => text),
    ['boom', NOTICE],
  );
});

test('a stale managed server appends the notice after an unchanged success result', async () => {
  const { entry } = layout(state());
  vi.spyOn(dispatch, 'executeTool').mockResolvedValue({ ok: true });
  const reply = await call(entry, 'issue_info', { issueNumber: 1 });
  assert.notEqual(reply.isError, true);
  assert.equal(reply.content.length, 2);
  assert.deepEqual(JSON.parse(reply.content[0]!.text), { ok: true });
  assert.equal(reply.content[1]?.text, NOTICE);
});

test('a matching, pending, unmanaged or unreadable install leaves replies unchanged', async () => {
  const plain = async (entry: string | undefined) => {
    const reply = await call(entry, 'issue_comment', { issueNumber: 1 });
    assert.equal(reply.isError, true);
    assert.equal(reply.content.length, 1);
  };
  await plain(layout(state({}, PACKAGE_VERSION)).entry);
  await plain(layout(state({ pending: {} })).entry);
  await plain(layout(JSON.stringify({ owner: 'someone-else', currentVersion: '9.9.9' })).entry);
  await plain(layout('{').entry);
  await plain(undefined);
  await plain('/unrelated/dist/cli.js');
  rmSync(join(root, 'state.json'));
  await plain(layout(undefined).entry);
});

test('the built plugin reports a stale install end to end', async () => {
  const { plugin } = layout(state());
  cpSync(fileURLToPath(new URL('../plugins/ai-delivery', import.meta.url)), plugin, { recursive: true });
  const client = new Client({ name: 'stale-server', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(plugin, 'dist', 'mcp-launcher.js')],
  });
  try {
    await client.connect(transport);
    const reply = (await client.callTool({ name: 'issue_comment', arguments: { issueNumber: 1 } })) as Awaited<
      ReturnType<typeof call>
    >;
    assert.equal(reply.isError, true);
    assert.equal(reply.content.at(-1)?.text, NOTICE);
  } finally {
    await client.close();
  }
}, 30_000);

test('an unreadable state.json never refuses a call that would succeed', async () => {
  vi.spyOn(dispatch, 'executeTool').mockResolvedValue({ ok: true });
  const reply = await call(layout('{').entry, 'issue_info', { issueNumber: 1 });
  assert.notEqual(reply.isError, true);
  assert.deepEqual(
    reply.content.map(({ text }) => JSON.parse(text) as unknown),
    [{ ok: true }],
  );
});

test('a stale managed server refuses a ready PR on a moneyPath issue and tells the caller why', async () => {
  const issue = IssueFields.parse({ ...builderReady(), moneyPath: true, ownerOk: ['https://example.com/ok'] });
  const touched: string[] = [];
  const trap = (name: string) => () => {
    touched.push(name);
    throw new Error(`${name} must not be called`);
  };
  const context = {
    repo: { owner: 'example', repo: 'widget' },
    config: { repository: 'example/widget' },
    clients: {
      rest: {
        issues: {
          get: async () => ({
            data: { number: 17, state: 'open', node_id: 'ISSUE', title: issue.title, body: renderIssueBody(issue) },
          }),
        },
        repos: { get: trap('repos.get') },
        pulls: { create: trap('pulls.create'), get: trap('pulls.get'), list: trap('pulls.list') },
      },
      graphql: trap('graphql'),
    },
  };
  vi.spyOn(issues, 'loadDeliveryContext').mockResolvedValue(context as unknown as issues.DeliveryContext);
  const settings = { roles: { author: { identity: 'author' } } };
  const args = { issueNumber: 17, draft: false };
  const run = (entry: string | undefined, input: Record<string, unknown>) =>
    call(entry, 'issue_pr_create', input, { settings });

  const refused = await run(layout(state()).entry, args);
  assert.equal(refused.isError, true);
  assert.equal(refused.content[0]?.text.includes('stale-server'), true);
  assert.equal(refused.content[0]?.text.includes(`${PACKAGE_VERSION} but 9.9.9 is installed`), true);
  assert.equal(refused.content.at(-1)?.text, NOTICE);
  assert.deepEqual(touched, []);

  // A draft call gets past the stale check (it reaches the traps) and a current server does too.
  const draft = await run(layout(state()).entry, { issueNumber: 17 });
  assert.equal(draft.content[0]?.text.includes('stale-server'), false);
  const current = await run(layout(state({}, PACKAGE_VERSION)).entry, args);
  assert.equal(current.content[0]?.text.includes('stale-server'), false);
});
