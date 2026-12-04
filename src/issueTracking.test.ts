import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import * as issue from './issue.js';
import { getAiDeliveryMcpTool } from './mcp/tools.js';
import { syntheticDiscoveryConfig } from './fixtures/discovery.js';
import type { DeliveryContext } from './issue.js';
import { getNativeBlockerRelationships } from './github/relationships.js';
import * as projectDelivery from './github/projectDelivery.js';
import { issueProjectItemsResponse } from './fixtures/issueProjectItems.js';

function updateFixture() {
  const root = mkdtempSync(join(tmpdir(), 'ai-delivery-history-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const events: string[] = [];
  const live = {
    number: 17,
    id: 117,
    node_id: 'ISSUE17',
    title: '  Prior <title>\r\n',
    body: '\nprior & body\t ',
    state: 'open',
    html_url: 'https://github.com/example/widget/issues/17',
  };
  const controls = {
    corruptComment: false,
    failUpdate: false,
    ignoreClosure: false,
    drift: false,
    targetPr: false,
    reason: null as string | null,
    duplicate: null as number | null,
    archived: false,
    archiveAfterUpdate: false,
    projectUnavailableAfterUpdate: false,
    nativeUnavailableAfterUpdate: false,
    foreignAfterUpdate: false,
    wrongNodeAfterUpdate: false,
    driftAfterUpdate: false,
    projectFailure: '' as '' | 'rate-limit' | 'cancel',
    nativeReadsAfterUpdate: 0,
    failChildReadAfterUpdate: false,
    childReadsAfterUpdate: 0,
    artifacts: [] as { number: number; name: string; type: string; html_url: string }[],
    artifactStatus: 200,
    blocking: [] as { number: number; state: 'OPEN' | 'CLOSED' }[],
    blockingStatus: 200,
  };
  const comments: { id: number; body: string; html_url: string; user: { login: string }; issue_url: string }[] = [];
  const updates: Record<string, unknown>[] = [];
  let projectStatus = 'Active';
  const context = {
    root,
    repo: { owner: 'example', repo: 'widget' },
    config: syntheticDiscoveryConfig,
    projectConfiguration: { ...listingFixture().context.projectConfiguration!, writable: true },
    clients: {
      role: 'author',
      authenticatedAuthor: async () => {
        events.push('author');
        return { actorLogin: 'operator', credentialIdentity: 'user:1' };
      },
      rest: {
        issues: {
          listSubIssues: async () => {
            if (updates.length) controls.childReadsAfterUpdate++;
            if (updates.length && controls.failChildReadAfterUpdate) throw new Error('Child progress unavailable');
            return { data: [] };
          },
          get: async (input: { issue_number: number }) => {
            if (updates.length) controls.nativeReadsAfterUpdate++;
            if (updates.length && controls.nativeUnavailableAfterUpdate) throw new Error('Native unavailable');
            return {
              data:
                input.issue_number === 17
                  ? {
                      ...live,
                      ...(updates.length && controls.wrongNodeAfterUpdate ? { node_id: 'FOREIGN_ISSUE' } : {}),
                      ...(updates.length && controls.foreignAfterUpdate
                        ? { html_url: 'https://github.com/other/widget/issues/17' }
                        : {}),
                      ...(updates.length && controls.driftAfterUpdate ? { body: 'Concurrent later edit' } : {}),
                    }
                  : {
                      number: input.issue_number,
                      id: 118,
                      html_url: `https://github.com/example/widget/issues/${String(input.issue_number)}`,
                      ...(controls.targetPr ? { pull_request: {} } : {}),
                    },
            };
          },
          listComments: async () => ({ data: comments }),
          createComment: async (input: { body: string }) => {
            events.push('comment');
            const id = 91 + comments.length;
            const data = {
              id,
              body: input.body,
              html_url: `https://github.com/example/widget/issues/17#issuecomment-${String(id)}`,
              user: { login: 'operator' },
              issue_url: 'https://api.github.com/repos/example/widget/issues/17',
            };
            comments.push(data);
            return { data };
          },
          getComment: async (input: { comment_id: number }) => {
            events.push('comment-readback');
            if (controls.drift) live.body = 'Concurrent human edit';
            return {
              data: {
                ...comments.find((comment) => comment.id === input.comment_id),
                ...(controls.corruptComment ? { body: 'Wrong body' } : {}),
              },
            };
          },
          update: async (input: Record<string, unknown>) => {
            events.push('update');
            updates.push(input);
            if (controls.failUpdate) throw new Error('Update unavailable');
            if (controls.archiveAfterUpdate) controls.archived = true;
            if (typeof input.title === 'string') live.title = input.title;
            if (typeof input.body === 'string') live.body = input.body;
            if (!controls.ignoreClosure && typeof input.state === 'string') {
              live.state = input.state;
              controls.reason =
                input.state === 'closed'
                  ? (typeof input.state_reason === 'string' ? input.state_reason : 'completed').toUpperCase()
                  : 'REOPENED';
              if (input.duplicate_issue_id !== undefined) controls.duplicate = 18;
            }
            return { data: { ...live } };
          },
        },
        request: async (route: string) => {
          if (!route.endsWith('/artifacts')) return { data: [] };
          if (controls.artifactStatus !== 200)
            throw Object.assign(new Error('Artifacts unavailable'), { status: controls.artifactStatus });
          return { status: 200, data: controls.artifacts };
        },
      },
      graphql: async (query: string, variables: Record<string, unknown>) => {
        if (query.includes('blocking(first:')) {
          if (controls.blockingStatus !== 200)
            throw Object.assign(new Error('Bad gateway'), { status: controls.blockingStatus });
          const nodes = controls.blocking.map((node) => ({
            ...node,
            id: `ISSUE${String(node.number)}`,
            title: 'Dependent',
          }));
          return { repository: { issue: { blocking: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } } } };
        }
        if (query.includes('ProjectDelivery') && updates.length && controls.projectFailure) {
          if (controls.projectFailure === 'cancel') throw new DOMException('Cancelled', 'AbortError');
          throw Object.assign(new Error('PRIVATE_RATE_CONTENT'), {
            status: 429,
            response: { headers: { 'retry-after': '60' } },
          });
        }
        if (query.includes('ProjectDelivery') && updates.length && controls.projectUnavailableAfterUpdate)
          throw new Error('PRIVATE_REMOTE_CONTENT');
        if (query.includes('IssueClosureReadback'))
          return {
            repository: {
              issue: {
                number: 17,
                repository: { nameWithOwner: 'example/widget' },
                state: live.state.toUpperCase(),
                stateReason: controls.reason,
                duplicateOf:
                  controls.duplicate === null
                    ? null
                    : { number: controls.duplicate, repository: { nameWithOwner: 'example/widget' } },
              },
            },
          };
        if (query.includes('blockedBy(first:'))
          return {
            repository: {
              issue: { parent: null, blockedBy: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
            },
          };
        if (query.includes('ProjectDeliveryIssueItems'))
          return issueProjectItemsResponse(variables, [
            {
              id: 'ITEM17',
              isArchived: controls.archived,
              content: { id: 'ISSUE17' },
              fieldValueByName: {
                name: projectStatus,
                optionId: projectStatus === 'Active' ? 'ACTIVE' : projectStatus === 'Queued' ? 'TODO' : 'DONE',
              },
            },
          ]);
        if (query.includes('UpdateProjectDeliveryStatus')) {
          events.push('project-update');
          projectStatus =
            variables.optionId === 'DONE' ? 'Shipped' : variables.optionId === 'TODO' ? 'Queued' : 'Active';
          return { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'ITEM17' } } };
        }
        if (query.includes('ProjectDeliveryItemReadback'))
          return {
            node: {
              id: 'ITEM17',
              isArchived: false,
              project: { id: 'PROJECT', number: 1 },
              content: { id: 'ISSUE17' },
              fieldValueByName: {
                name: projectStatus,
                optionId: projectStatus === 'Active' ? 'ACTIVE' : projectStatus === 'Queued' ? 'TODO' : 'DONE',
              },
            },
          };
        throw new Error(`Unexpected update fixture query: ${query}`);
      },
    },
  } as unknown as DeliveryContext;
  return {
    context,
    live,
    controls,
    comments,
    events,
    updates,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('history preserves exact prior content before a rewrite and retries a failed mutation once', async () => {
  const fixture = updateFixture();
  try {
    const oldTitle = fixture.live.title;
    const oldBody = fixture.live.body;
    fixture.controls.failUpdate = true;
    const input = { issueNumber: 17, title: 'New title', body: 'New body', draft: true, preserveHistory: true };
    await assert.rejects(issue.updateIssue(fixture.context, input), /Update unavailable/u);
    assert.equal(fixture.comments.length, 1);
    assert.equal(fixture.comments[0]!.body, issue.renderIssueHistory(oldTitle, oldBody));
    assert.ok(fixture.events.indexOf('comment-readback') < fixture.events.indexOf('update'));
    fixture.controls.failUpdate = false;
    const result = await issue.updateIssue(fixture.context, input);
    assert.equal(result.title, 'New title');
    assert.equal(result.conversion?.priorBody, oldBody);
    assert.ok(oldBody.split('\n').every((line) => result.conversion?.diff.includes('-' + line)));
    assert.match(result.body, /ai-delivery:issue@1/u);
    assert.equal(fixture.comments.length, 1);
    assert.equal((result as unknown as { historyComment: { reused: boolean } }).historyComment.reused, true);
    // The body replaces the converted legacy text; once that text has history, repeating the update is a no-op.
    await issue.updateIssue(fixture.context, input);
    await issue.updateIssue(fixture.context, input);
    const afterReplace = fixture.comments.length;
    await issue.updateIssue(fixture.context, input);
    assert.equal(fixture.comments.length, afterReplace, 'a no-op rewrite adds no history');
  } finally {
    fixture.cleanup();
  }
});

test.each([{ state: 'closed' as const }, { state: 'open' as const }, { title: 'Retitled archived issue safely' }])(
  'archived native update preserves the item and returns its identity: %j',
  async (patch) => {
    const f = updateFixture();
    try {
      f.controls.archived = true;
      if (patch.state === 'open') f.live.state = 'closed';
      const result = await issue.updateIssue(f.context, { issueNumber: 17, ...patch });
      assert.equal(f.live.state, patch.state ?? 'open');
      if (patch.title) assert.equal(f.live.title, patch.title);
      assert.equal(f.controls.archived, true);
      assert.equal(f.events.includes('project-update'), false);
      assert.ok(result.warnings.some((w) => w.code === 'project.archived' && w.message.includes('ITEM17')));
    } finally {
      f.cleanup();
    }
  },
);

test('initially archived issue update refuses before history, closure or native writes', async () => {
  const f = updateFixture();
  try {
    f.controls.archived = true;
    await assert.rejects(
      issue.updateIssue(f.context, {
        issueNumber: 17,
        body: 'Replacement',
        draft: true,
        preserveHistory: true,
        state: 'closed',
        closeReason: 'not_planned',
      }),
      /archived/u,
    );
    assert.deepEqual(f.updates, []);
    assert.deepEqual(f.comments, []);
    assert.equal(f.events.includes('project-update'), false);
    assert.equal(f.live.state, 'open');
  } finally {
    f.cleanup();
  }
});

test.each(['archive', 'unavailable'] as const)(
  'post-commit %s reports confirmed native content and closure separately from pending Project work',
  async (failure) => {
    const f = updateFixture();
    try {
      f.controls.archiveAfterUpdate = failure === 'archive';
      f.controls.projectUnavailableAfterUpdate = failure === 'unavailable';
      await assert.rejects(
        issue.updateIssue(f.context, {
          issueNumber: 17,
          body: 'Replacement',
          draft: true,
          preserveHistory: true,
          state: 'closed',
          closeReason: 'not_planned',
        }),
        (error: unknown) => {
          const result = (
            error as {
              result: {
                status: string;
                native: {
                  status: string;
                  repository: string;
                  readback: issue.IssueInfo;
                  closure: issue.IssueClosureReadback;
                  historyComment: issue.IssueCommentReadback;
                };
                project: { status: string; desiredStatus: string };
                recovery: { tool: string };
              };
            }
          ).result;
          assert.equal(result.status, 'update-incomplete');
          assert.equal(result.native.status, 'confirmed');
          assert.equal(result.native.repository, 'example/widget');
          assert.equal(result.native.readback.state, 'closed');
          assert.match(result.native.readback.body, /Replacement/u);
          assert.equal(result.native.closure.closeReason, 'not_planned');
          assert.equal(result.native.historyComment.commentId, 91);
          assert.equal(result.project.status, failure === 'archive' ? 'pending' : 'unknown');
          assert.equal(result.project.desiredStatus, 'Done');
          assert.equal(result.recovery.tool, 'issue_batch_update');
          assert.equal(JSON.stringify(result).includes('PRIVATE_'), false);
          return true;
        },
      );
      assert.equal(f.updates.length, 1);
      assert.equal(f.comments.length, 2);
    } finally {
      f.cleanup();
    }
  },
);

test('native fallback confirms committed closure without requiring child progress', async () => {
  const f = updateFixture();
  try {
    f.controls.archiveAfterUpdate = true;
    f.controls.failChildReadAfterUpdate = true;
    await assert.rejects(
      issue.updateIssue(f.context, {
        issueNumber: 17,
        body: 'Replacement',
        draft: true,
        state: 'closed',
        closeReason: 'not_planned',
      }),
      (error: unknown) => {
        const result = issue.getIncompleteIssueUpdate(error);
        assert.equal(result?.native.status, 'confirmed');
        assert.equal(result?.native.readback?.state, 'closed');
        assert.match(result?.native.readback?.body ?? '', /Replacement/u);
        assert.equal(result?.native.closure?.closeReason, 'not_planned');
        assert.equal(result?.native.readback?.childProgress, undefined);
        return true;
      },
    );
    assert.equal(f.updates.length, 1);
    assert.equal(f.controls.childReadsAfterUpdate, 1);
  } finally {
    f.cleanup();
  }
});

test.each(['unavailable', 'foreign', 'drift', 'node'] as const)(
  'post-commit native %s evidence remains unknown',
  async (failure) => {
    const f = updateFixture();
    try {
      f.controls.archiveAfterUpdate = true;
      f.controls.nativeUnavailableAfterUpdate = failure === 'unavailable';
      f.controls.foreignAfterUpdate = failure === 'foreign';
      f.controls.wrongNodeAfterUpdate = failure === 'node';
      f.controls.driftAfterUpdate = failure === 'drift';
      await assert.rejects(
        issue.updateIssue(f.context, { issueNumber: 17, body: 'Replacement', draft: true }),
        (error: unknown) => {
          const result = (error as { result: { native: { status: string; readback: unknown } } }).result;
          assert.equal(result.native.status, 'unknown');
          assert.equal(result.native.readback, null);
          return true;
        },
      );
      assert.equal(f.updates.length, 1);
    } finally {
      f.cleanup();
    }
  },
);

test.each(['rate-limit', 'cancel'] as const)(
  'post-commit %s defers native readback without another request',
  async (failure) => {
    const f = updateFixture();
    try {
      f.controls.projectFailure = failure;
      await assert.rejects(
        issue.updateIssue(f.context, { issueNumber: 17, body: 'Replacement', draft: true }),
        (error: unknown) => {
          const partial = issue.getIncompleteIssueUpdate(error);
          assert.equal(partial?.native.status, 'unknown');
          assert.equal(partial?.native.readback, null);
          if (failure === 'rate-limit') assert.equal(partial?.rateLimit?.retryAfterSeconds, 60);
          assert.equal(JSON.stringify(partial).includes('PRIVATE_'), false);
          return true;
        },
      );
      assert.equal(f.controls.nativeReadsAfterUpdate, 1);
    } finally {
      f.cleanup();
    }
  },
);

test('history overflow, invalid metadata, failed comment readback and concurrent edits prevent rewrites', async () => {
  for (const failure of ['overflow', 'labels', 'readback', 'drift'] as const) {
    const fixture = updateFixture();
    try {
      if (failure === 'overflow') fixture.live.body = '&'.repeat(14000);
      if (failure === 'readback') fixture.controls.corruptComment = true;
      if (failure === 'drift') fixture.controls.drift = true;
      const oldBody = fixture.live.body;
      await assert.rejects(
        issue.updateIssue(fixture.context, {
          issueNumber: 17,
          body: 'Replacement',
          draft: true,
          preserveHistory: true,
          ...(failure === 'labels' ? { labels: ['invalid'] } : {}),
        }),
      );
      assert.equal(fixture.updates.length, 0, failure);
      if (failure !== 'drift') assert.equal(fixture.live.body, oldBody);
      if (failure === 'overflow' || failure === 'labels') assert.equal(fixture.comments.length, 0);
      if (failure === 'overflow') assert.ok(!fixture.events.includes('author'));
    } finally {
      fixture.cleanup();
    }
  }
});

test('reasoned closure records supersession and verifies native reason and duplicate identity', async () => {
  for (const closeReason of ['completed', 'not_planned', 'duplicate'] as const) {
    const fixture = updateFixture();
    try {
      const input = { issueNumber: 17, state: 'closed' as const, draft: true, closeReason, supersededBy: 18 };
      const result = await issue.updateIssue(fixture.context, input);
      const closure = (
        result as unknown as {
          closure: issue.IssueClosureReadback & { supersededBy: number; comment: issue.IssueCommentReadback };
        }
      ).closure;
      assert.equal(result.state, 'closed');
      assert.equal(closure.closeReason, closeReason);
      assert.equal(closure.supersededBy, 18);
      assert.match(closure.comment.body, /example\/widget#18/u);
      assert.equal(fixture.updates[0]!.state_reason, closeReason);
      if (closeReason === 'duplicate') {
        assert.equal(fixture.updates[0]!.duplicate_issue_id, 118);
        assert.deepEqual(closure.duplicateOf, { number: 18, repository: 'example/widget' });
      }
      await issue.updateIssue(fixture.context, input);
      assert.equal(fixture.comments.length, 2, 'closure retries reuse authoritative comments');
      await assert.rejects(
        issue.updateIssue(fixture.context, {
          ...input,
          closeReason: closeReason === 'completed' ? 'not_planned' : 'completed',
        }),
        /already closed/u,
      );
    } finally {
      fixture.cleanup();
    }
  }
});

const studyArtifact = (number: number, name: string) => ({
  number,
  name,
  type: 'generic',
  html_url: `https://github.com/example/widget/issues/17/artifacts/${String(number)}`,
});

test('a study closes as completed only with a verdict, a Result and a READOUT artifact', async () => {
  const close = { issueNumber: 17, state: 'closed' as const, closeReason: 'completed' as const };
  const closeout = { verdict: 'NONE: no cut passed', result: 'Net −0.4¢/fill (n=212)' };
  const cases: {
    title?: string;
    input: issue.UpdateIssueInput;
    artifacts?: ReturnType<typeof studyArtifact>[];
    artifactStatus?: number;
    refusal?: RegExp;
  }[] = [
    { input: close, refusal: /Pass closeout\.verdict/u },
    { input: { ...close, closeout: { ...closeout, result: '' } }, refusal: /Pass closeout\.result/u },
    {
      input: { ...close, closeout },
      artifacts: [studyArtifact(1, 'PLAN.md')],
      refusal: /gh issue artifact create 17/u,
    },
    { input: { ...close, closeout }, artifactStatus: 404, refusal: /artifacts \(HTTP 404\)/u },
    { input: { ...close, closeout: { ...closeout, verdict: 'a\nb\nc\nd' } }, refusal: /1–3 lines/u },
    { input: { ...close, closeReason: 'not_planned' } },
    { title: 'Book cell can hold tied', input: close },
  ];
  for (const example of cases) {
    const f = updateFixture();
    try {
      f.live.title = example.title ?? 'Study: X';
      f.controls.artifacts = example.artifacts ?? [];
      f.controls.artifactStatus = example.artifactStatus ?? 200;
      if (example.refusal) {
        await assert.rejects(issue.updateIssue(f.context, example.input), example.refusal);
        assert.equal(f.live.state, 'open');
        assert.equal(f.comments.length, 0);
      } else {
        const result = await issue.updateIssue(f.context, example.input);
        assert.equal(result.state, 'closed');
        assert.match(f.comments[0]!.body, /^Requested closure reason: (completed|not_planned)\.$/u);
      }
    } finally {
      f.cleanup();
    }
  }
  const f = updateFixture();
  try {
    f.live.title = 'Study: X';
    f.controls.artifacts = [studyArtifact(1, 'READOUT.md'), studyArtifact(2, 'SHA256SUMS')];
    const result = await issue.updateIssue(f.context, { ...close, closeout });
    assert.equal(result.state, 'closed');
    assert.equal(
      result.closure?.comment.body,
      [
        '**Verdict:** NONE: no cut passed',
        '**Result:**\n\nNet −0.4¢/fill (n=212)',
        '**Artifacts:**\n- [READOUT.md](https://github.com/example/widget/issues/17/artifacts/1)\n- [SHA256SUMS](https://github.com/example/widget/issues/17/artifacts/2)',
        'Requested closure reason: completed.',
      ].join('\n\n'),
    );
  } finally {
    f.cleanup();
  }
});

test('every close lists the open issues it was blocking', async () => {
  const close = { issueNumber: 17, state: 'closed' as const, closeReason: 'not_planned' as const };
  for (const example of [
    {
      blocking: [
        { number: 11, state: 'OPEN' as const },
        { number: 12, state: 'CLOSED' as const },
      ],
      unblocks: [11],
    },
    { blocking: [], unblocks: [] },
    { blocking: [], blockingStatus: 502, unblocks: [] },
  ]) {
    const f = updateFixture();
    try {
      f.controls.blocking = example.blocking;
      f.controls.blockingStatus = example.blockingStatus ?? 200;
      const result = await issue.updateIssue(f.context, close);
      assert.equal(result.state, 'closed');
      assert.deepEqual(result.unblocks, example.unblocks);
      const unblocksLine = /\*\*Unblocks:\*\* (.*)$/u.exec(result.closure!.comment.body)?.[1];
      assert.equal(unblocksLine, example.unblocks.length ? '#11' : undefined);
      assert.equal(
        result.warnings.some(
          (warning) => warning.code === 'close.unblocks' && /issues #17 blocks/u.test(warning.message),
        ),
        example.blockingStatus === 502,
      );
    } finally {
      f.cleanup();
    }
  }
});

test('issue info lists artifacts on request and warns instead of failing when they are unreadable', async () => {
  const f = updateFixture();
  try {
    f.controls.artifacts = [studyArtifact(1, 'READOUT.md'), { ...studyArtifact(2, 's3 link'), type: 'link' }];
    assert.deepEqual((await issue.issueInfo(f.context, 17, { artifacts: true })).artifacts, [
      {
        number: 1,
        name: 'READOUT.md',
        type: 'generic',
        url: 'https://github.com/example/widget/issues/17/artifacts/1',
      },
      { number: 2, name: 's3 link', type: 'link', url: 'https://github.com/example/widget/issues/17/artifacts/2' },
    ]);
    f.controls.artifactStatus = 403;
    const unread = await issue.issueInfo(f.context, 17, { artifacts: true });
    assert.equal(unread.artifacts, undefined);
    assert.match(unread.warnings?.[0]?.message ?? '', /HTTP 403/u);
  } finally {
    f.cleanup();
  }
});

test('invalid superseding issues and contradictory native closure fail closed', async () => {
  for (const failure of ['self', 'pull-request', 'reason', 'duplicate'] as const) {
    const fixture = updateFixture();
    try {
      fixture.controls.targetPr = failure === 'pull-request';
      fixture.controls.ignoreClosure = failure === 'reason';
      if (failure === 'duplicate') {
        fixture.live.state = 'closed';
        fixture.controls.reason = 'DUPLICATE';
        fixture.controls.duplicate = 19;
      }
      await assert.rejects(
        issue.updateIssue(fixture.context, {
          issueNumber: 17,
          state: 'closed',
          draft: true,
          closeReason: failure === 'duplicate' ? 'duplicate' : 'completed',
          supersededBy: failure === 'self' ? 17 : 18,
        }),
      );
      if (failure !== 'reason') {
        assert.equal(fixture.updates.length, 0);
        assert.equal(fixture.comments.length, 0);
      }
    } finally {
      fixture.cleanup();
    }
  }
});

const listIssues = (
  issue as unknown as {
    listIssues: (context: DeliveryContext, input: unknown) => Promise<{ issues: unknown[]; nextPage: number | null }>;
  }
).listIssues;

function listingFixture(
  options: {
    foreign?: boolean;
    incomplete?: boolean;
    invalidField?: boolean;
    foreignParent?: boolean;
    missingOption?: boolean;
    dualBlockers?: boolean;
    missingMulti?: boolean;
  } = {},
) {
  const requests: Record<string, unknown>[] = [];
  const context = {
    root: '/synthetic',
    repo: { owner: 'example', repo: 'widget' },
    config: syntheticDiscoveryConfig,
    projectConfiguration: {
      projectId: 'PROJECT',
      projectNumber: 1,
      title: 'Delivery',
      writable: false,
      pointsFieldId: 'POINTS',
      priorityFieldId: 'PRIORITY',
      statusFieldId: 'STATUS',
      statusOptionIds: { Todo: 'TODO', 'In Progress': 'ACTIVE', Blocked: 'BLOCKED', Done: 'DONE' },
      settings: {
        number: 1,
        title: 'Delivery',
        statusField: 'Flow',
        statuses: { Todo: 'Queued', 'In Progress': 'Active', Blocked: 'Waiting', Done: 'Shipped' },
      },
    },
    clients: {
      rest: {
        issues: {
          listForRepo: async (params: Record<string, unknown>) => {
            requests.push(params);
            return {
              data: [
                {
                  number: 17,
                  node_id: 'ISSUE17',
                  title: 'Repair widget',
                  state: 'open',
                  labels: [{ name: 'area:widget' }],
                  type: { name: 'Task' },
                  html_url: options.foreign
                    ? 'https://github.com/elsewhere/widget/issues/17'
                    : 'https://github.com/example/widget/issues/17',
                  updated_at: '2026-10-07T00:00:00Z',
                },
                { number: 18, pull_request: {} },
              ],
            };
          },
        },
        search: {
          issuesAndPullRequests: async (params: Record<string, unknown>) => {
            requests.push(params);
            return { data: { total_count: 0, incomplete_results: options.incomplete ?? false, items: [] } };
          },
        },
        request: async (route: string, params: Record<string, unknown>) => {
          requests.push({ route, ...params });
          if (route.includes('/orgs/'))
            return {
              data: [
                { id: 101, name: 'Estimate', data_type: 'single_select' },
                { id: 102, name: 'Urgency', data_type: 'single_select' },
                { id: 103, name: 'Start date', data_type: 'date' },
                ...(options.missingMulti ? [{ id: 104, name: 'Tags', data_type: 'multi_select' }] : []),
              ],
            };
          return {
            data: [
              {
                issue_field_id: 101,
                issue_field_name: options.invalidField ? 'Foreign estimate' : 'Estimate',
                data_type: 'single_select',
                value: 44,
                ...(options.missingOption ? {} : { single_select_option: { id: 44, name: '4' } }),
              },
              { issue_field_id: 103, issue_field_name: 'Start date', data_type: 'date', value: '2026-10-07' },
              ...(options.missingMulti
                ? [{ issue_field_id: 104, issue_field_name: 'Tags', data_type: 'multi_select', value: 'one' }]
                : []),
            ],
          };
        },
      },
      graphql: async (query: string, variables?: Record<string, unknown>) => {
        if (query.includes('blockedBy(first:'))
          return {
            repository: {
              issue: {
                parent: {
                  id: 'PARENT9',
                  number: 9,
                  repository: { nameWithOwner: options.foreignParent ? 'example/other' : 'example/widget' },
                },
                blockedBy: {
                  nodes: [
                    {
                      id: 'BLOCKER8',
                      number: 8,
                      title: 'Prerequisite',
                      state: 'CLOSED',
                      repository: { nameWithOwner: 'example/widget' },
                    },
                    ...(options.dualBlockers
                      ? [
                          {
                            id: 'FOREIGN8',
                            number: 8,
                            title: 'Other prerequisite',
                            state: 'OPEN',
                            repository: { nameWithOwner: 'example/other' },
                          },
                        ]
                      : []),
                  ],
                  pageInfo: { hasNextPage: false, endCursor: null },
                },
              },
            },
          };
        if (query.includes('ProjectDeliveryIssueItems'))
          return issueProjectItemsResponse(variables, [
            {
              id: 'ITEM17',
              isArchived: false,
              content: { id: 'ISSUE17' },
              fieldValueByName: { name: 'Active', optionId: 'ACTIVE' },
            },
          ]);
        throw new Error('Unexpected query');
      },
    },
  } as unknown as DeliveryContext;
  return { context, requests };
}

test('typed listing filters stay repository-bound and expose named fields without identifiers', async () => {
  const tool = getAiDeliveryMcpTool('issue_list');
  assert.ok(tool, 'issue_list is registered');
  const input = tool.inputSchema.parse({
    state: 'open',
    labels: ['area:widget'],
    parentIssueNumber: 9,
    issueType: 'Task',
    projectStatus: 'In Progress',
    updatedSince: '2026-10-01T00:00:00Z',
    perPage: 2,
  });
  const { context, requests } = listingFixture();
  const result = await listIssues(context, input);
  assert.equal(result.nextPage, 2);
  assert.deepEqual(result.issues, [
    {
      number: 17,
      title: 'Repair widget',
      state: 'open',
      labels: ['area:widget'],
      issueType: 'Task',
      parentIssueNumber: 9,
      parent: { repository: 'example/widget', number: 9 },
      blockers: [{ repository: 'example/widget', number: 8, title: 'Prerequisite', state: 'CLOSED' }],
      projectStatus: 'In Progress',
      fields: { Estimate: '4', Urgency: null, 'Start date': '2026-10-07' },
      url: 'https://github.com/example/widget/issues/17',
      updatedAt: '2026-10-07T00:00:00Z',
    },
  ]);
  assert.equal(requests[0]?.owner, 'example');
  assert.equal(requests[0]?.since, '2026-10-01T00:00:00Z');
  assert.equal(JSON.stringify(result).includes('BLOCKER8'), false);
});

test('search quotes user text so it cannot change the selected repository', async () => {
  const tool = getAiDeliveryMcpTool('issue_search');
  assert.ok(tool, 'issue_search is registered');
  const input = tool.inputSchema.parse({ query: 'repo:elsewhere/project', page: 2, perPage: 10 });
  const { context, requests } = listingFixture();
  const result = await listIssues(context, input);
  assert.equal(result.nextPage, null);
  assert.equal(requests[0]?.q, 'repo:example/widget is:issue "repo:elsewhere/project"');
});

test('update accepts history and reasoned closure while rejecting incoherent requests', () => {
  const tool = getAiDeliveryMcpTool('issue_update');
  assert.ok(tool);
  assert.equal(tool.inputSchema.safeParse({ issueNumber: 17, body: 'new body', preserveHistory: true }).success, true);
  assert.equal(
    tool.inputSchema.safeParse({ issueNumber: 17, state: 'closed', closeReason: 'duplicate', supersededBy: 9 }).success,
    true,
  );
  assert.throws(
    () => tool.inputSchema.safeParse({ issueNumber: 17, state: 'open', closeReason: 'completed' }),
    /"code":"closure.state"/u,
  );
});

test('local filters retain pagination when the current GitHub page has no matching issue', async () => {
  const { context } = listingFixture();
  const result = await listIssues(context, { parentIssueNumber: null, perPage: 2 });
  assert.deepEqual(result.issues, []);
  assert.equal(result.nextPage, 2);
});

test('foreign issue identity and mismatched organization fields fail rather than returning false readback', async () => {
  await assert.rejects(listIssues(listingFixture({ foreign: true }).context, {}), /foreign repository/u);
  await assert.rejects(listIssues(listingFixture({ invalidField: true }).context, {}), /conflicts with its catalog/u);
});

test('search refuses incomplete upstream results and invalid literal text', async () => {
  await assert.rejects(
    listIssues(listingFixture({ incomplete: true }).context, { query: 'widget' }),
    /incomplete results/u,
  );
  await assert.rejects(listIssues(listingFixture().context, { query: '" repo:elsewhere/widget' }), /literal text/u);
  assert.equal(getAiDeliveryMcpTool('issue_list')?.inputSchema.safeParse({ perPage: 101 }).success, false);
});

test('a foreign parent with the same issue number cannot satisfy a local parent filter', async () => {
  const { context } = listingFixture({ foreignParent: true });
  assert.deepEqual((await listIssues(context, { parentIssueNumber: 9 })).issues, []);
});

test('label filters preserve GitHub case-insensitive label identity', async () => {
  const { context } = listingFixture();
  assert.equal((await listIssues(context, { labels: ['AREA:Widget'] })).issues.length, 1);
});

test('a set select field without its named option fails rather than reporting unset', async () => {
  await assert.rejects(listIssues(listingFixture({ missingOption: true }).context, {}), /option/u);
});

test('same-number blockers in different repositories retain both qualified identities', async () => {
  const { context } = listingFixture({ dualBlockers: true });
  const result = await issue.listIssues(context, {});
  assert.deepEqual(result.issues[0]?.blockers, [
    { repository: 'example/widget', number: 8, title: 'Prerequisite', state: 'CLOSED' },
    { repository: 'example/other', number: 8, title: 'Other prerequisite', state: 'OPEN' },
  ]);
});

test('a set multi-select field without named options cannot be reported unset', async () => {
  await assert.rejects(listIssues(listingFixture({ missingMulti: true }).context, {}), /option/u);
});

test('history rendering preserves whitespace and escapes content that could end the collapsed section', () => {
  const render = (issue as unknown as { renderIssueHistory: (title: string, body: string) => string })
    .renderIssueHistory;
  assert.equal(typeof render, 'function');
  const body = '  old body\n</pre></details><script>x</script> & text  ';
  const result = render('Old <title> & name', body);
  assert.equal(
    result,
    '<details>\n<summary>Previous issue title and body</summary>\n\nTitle:\n<pre>Old &lt;title&gt; &amp; name</pre>\n\nBody:\n<pre>  old body\n&lt;/pre&gt;&lt;/details&gt;&lt;script&gt;x&lt;/script&gt; &amp; text  </pre>\n\n</details>',
  );
});

test('closure evidence reads native reason and preserves qualified duplicate identity', async () => {
  const { context } = listingFixture();
  context.clients.graphql = (async () => ({
    repository: {
      issue: {
        number: 17,
        repository: { nameWithOwner: 'example/widget' },
        state: 'CLOSED',
        stateReason: 'DUPLICATE',
        duplicateOf: { number: 9, repository: { nameWithOwner: 'example/other' } },
      },
    },
  })) as unknown as typeof context.clients.graphql;
  const read = (
    issue as unknown as { readIssueClosure: (context: DeliveryContext, issueNumber: number) => Promise<unknown> }
  ).readIssueClosure;
  assert.equal(typeof read, 'function');
  assert.deepEqual(await read(context, 17), {
    state: 'closed',
    closeReason: 'duplicate',
    duplicateOf: { number: 9, repository: 'example/other' },
  });
});

test('native field catalog and values both paginate through the last named field', async () => {
  const { context } = listingFixture();
  const requests: { route: string; page: unknown }[] = [];
  context.clients.rest.request = (async (route: string, params: Record<string, unknown>) => {
    requests.push({ route, page: params.page });
    const catalog = route.includes('/orgs/');
    if (params.page === 2)
      return {
        data: catalog
          ? [{ id: 201, name: 'Late date', data_type: 'date' }]
          : [{ issue_field_id: 201, issue_field_name: 'Late date', data_type: 'date', value: '2026-10-09' }],
      };
    return {
      data: catalog
        ? [
            { id: 101, name: 'Estimate', data_type: 'single_select' },
            { id: 102, name: 'Urgency', data_type: 'single_select' },
            ...Array.from({ length: 98 }, (_, index) => ({
              id: index + 103,
              name: `Custom ${String(index)}`,
              data_type: 'text',
            })),
          ]
        : [
            {
              issue_field_id: 101,
              issue_field_name: 'Estimate',
              data_type: 'single_select',
              value: 44,
              single_select_option: { name: '4' },
            },
            { issue_field_id: 102, issue_field_name: 'Urgency', data_type: 'single_select', value: null },
            ...Array.from({ length: 98 }, (_, index) => ({
              issue_field_id: index + 103,
              issue_field_name: `Custom ${String(index)}`,
              data_type: 'text',
              value: 'retained',
            })),
          ],
    };
  }) as unknown as typeof context.clients.rest.request;
  const result = await issue.listIssues(context, {});
  assert.equal(result.issues[0]?.fields['Late date'], '2026-10-09');
  assert.equal(result.issues[0]?.fields.Urgency, null);
  assert.deepEqual(
    requests.map((request) => request.page),
    [1, 2, 1, 2],
  );
});

test('native field pagination fails closed on a repeated nonadvancing page', async () => {
  const { context } = listingFixture();
  context.clients.rest.request = (async () => ({
    data: Array.from({ length: 100 }, (_, index) => ({
      id: index + 1,
      name: `Field ${String(index)}`,
      data_type: 'text',
    })),
  })) as unknown as typeof context.clients.rest.request;
  await assert.rejects(issue.listIssues(context, {}), /repeated a pagination page/u);
});

test.each([
  ['catalog', 'list'],
  ['values', 'list'],
  ['catalog', 'ready'],
  ['values', 'ready'],
  ['catalog', 'capacity'],
  ['values', 'capacity'],
] as const)('reconciliation bounds native %s through %s reads', async (collection, entry) => {
  const { context } = listingFixture();
  Object.assign(context, { readPageLimit: 20 });
  if (entry === 'ready')
    context.clients.rest.issues.listSubIssues = (async (input: Record<string, unknown>) => {
      assert.equal(input.owner, 'example');
      assert.equal(input.repo, 'widget');
      assert.equal(input.issue_number, 17);
      return { data: [] };
    }) as unknown as typeof context.clients.rest.issues.listSubIssues;
  context.clients.rest.issues.get = (async () => ({
    data: {
      number: 17,
      node_id: 'ISSUE17',
      state: 'open',
      body: '',
      title: 'Repair widget',
      html_url: 'https://github.com/example/widget/issues/17',
    },
  })) as typeof context.clients.rest.issues.get;
  if (entry === 'capacity')
    context.config = {
      ...context.config,
      wipLimits: [{ repository: 'example/widget', name: 'Native', match: { field: 'Estimate', value: '4' }, limit: 2 }],
    };
  const originalGraphql = context.clients.graphql;
  context.clients.graphql = (async (query: string, variables?: Record<string, unknown>) => {
    const response = await originalGraphql(query, variables);
    if (!query.includes('blockedBy(first:')) return response;
    const parsed = response as { repository: { issue: Record<string, unknown> } };
    Object.assign(parsed.repository.issue, {
      id: 'ISSUE17',
      number: 17,
      repository: { nameWithOwner: 'example/widget' },
    });
    return parsed;
  }) as unknown as typeof context.clients.graphql;
  const original = context.clients.rest.request;
  let requests = 0;
  context.clients.rest.request = (async (route: string, params: { page: number }) => {
    if (route.includes('/orgs/') !== (collection === 'catalog')) return original(route);
    requests++;
    return {
      data:
        params.page > 20
          ? []
          : Array.from({ length: 100 }, (_, index) => {
              const id = 1000 + params.page * 100 + index;
              return collection === 'catalog'
                ? { id, name: `Extra ${String(id)}`, data_type: 'text' }
                : { issue_field_id: id, issue_field_name: `Extra ${String(id)}`, data_type: 'text', value: 'value' };
            }),
    };
  }) as typeof context.clients.rest.request;
  const operation =
    entry === 'list'
      ? issue.listIssues(context, {})
      : entry === 'ready'
        ? issue.readyCheck(context, 17)
        : issue.assertIssueStartCapacity(context, 17);
  await assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'CollectionLimitError');
    assert.equal(Reflect.get(error, 'pagesRequested'), 20);
    return true;
  });
  assert.equal(requests, 20);
});

test('reconciliation bounds blocker pages and binds their source issue', async () => {
  const { context } = listingFixture();
  let requests = 0;
  context.clients.graphql = (async () => {
    requests++;
    return {
      repository: {
        issue: {
          id: 'ISSUE17',
          number: 17,
          repository: { nameWithOwner: 'example/widget' },
          parent: null,
          blockedBy: { nodes: [], pageInfo: { hasNextPage: requests < 21, endCursor: `page-${String(requests)}` } },
        },
      },
    };
  }) as unknown as typeof context.clients.graphql;
  const input = { graphql: context.clients.graphql, repo: context.repo, issueNumber: 17, maxPages: 20 };
  await assert.rejects(getNativeBlockerRelationships(input), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'CollectionLimitError');
    assert.equal(Reflect.get(error, 'pagesRequested'), 20);
    return true;
  });
  assert.equal(requests, 20);
});

test('reconciliation WIP guards bound their label catalog', async () => {
  const { context } = listingFixture();
  Object.assign(context, { readPageLimit: 20 });
  context.config = {
    ...context.config,
    wipLimits: [{ repository: 'example/widget', name: 'Urgent', match: { label: 'urgent' }, limit: 2 }],
  };
  let requests = 0;
  context.clients.rest.issues.listLabelsForRepo = (async () => {
    requests++;
    return {
      data:
        requests > 20
          ? []
          : Array.from({ length: 100 }, (_, index) => ({
              name: index === 0 && requests === 1 ? 'urgent' : `label-${String(requests)}-${String(index)}`,
            })),
    };
  }) as typeof context.clients.rest.issues.listLabelsForRepo;
  await assert.rejects(issue.assertIssueStartCapacity(context, 17), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, 'CollectionLimitError');
    return true;
  });
  assert.equal(requests, 20);
});

function membershipFixture() {
  const configuration = { ...listingFixture().context.projectConfiguration!, writable: true };
  const events: string[] = [];
  const controls = { corrupt: '', archived: false, duplicate: false, unreadable: false };
  let member = false;
  let status: 'In Progress' | null = null;
  const item = (readback = false) => ({
    id: readback && controls.corrupt === 'item' ? 'WRONG' : 'ITEM17',
    isArchived: controls.archived,
    project: { id: readback && controls.corrupt === 'project' ? 'WRONG' : 'PROJECT', number: 1 },
    content: controls.unreadable
      ? null
      : {
          __typename: 'Issue',
          id: readback && controls.corrupt === 'issue' ? 'WRONG' : 'ISSUE17',
          number: 17,
          repository: { nameWithOwner: 'example/widget' },
        },
    fieldValueByName:
      status === null ? null : { name: 'Active', optionId: controls.corrupt === 'option' ? 'WRONG' : 'ACTIVE' },
  });
  const graphql = (async (query: string, variables?: Record<string, unknown>) => {
    if (query.includes('mutation AddProjectDeliveryItem')) {
      events.push('add');
      member = true;
      return { addProjectV2ItemById: { item: { id: 'ITEM17' } } };
    }
    if (query.includes('mutation UpdateProjectDeliveryStatus')) {
      events.push('status');
      status = 'In Progress';
      return { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'ITEM17' } } };
    }
    if (query.includes('query ProjectDeliveryItemReadback')) {
      events.push('readback');
      return { node: item(true) };
    }
    const items = member ? (controls.duplicate ? [item(), { ...item(), id: 'SECOND' }] : [item()]) : [];
    if (query.includes('query ProjectDeliveryIssueItems')) return issueProjectItemsResponse(variables, items);
    if (query.includes('query ProjectDeliveryItems'))
      return {
        organization: {
          projectV2: { id: 'PROJECT', number: 1, items: { nodes: items, pageInfo: { hasNextPage: false } } },
        },
      };
    throw new Error('Unexpected membership fixture query.');
  }) as unknown as DeliveryContext['clients']['graphql'];
  return {
    input: { graphql, configuration, org: 'example', issueNodeId: 'ISSUE17' },
    events,
    controls,
    setMember: () => {
      member = true;
    },
  };
}

test('membership-only add verifies the exact unarchived item and reuse writes nothing', async () => {
  const f = membershipFixture();
  const ensure = Reflect.get(projectDelivery, 'ensureIssueProjectMembership') as
    | ((input: typeof f.input & { beforeAdd?: () => Promise<void> }) => Promise<{ itemId: string; archived: false }>)
    | undefined;
  assert.equal(typeof ensure, 'function');
  const result = await ensure!({
    ...f.input,
    beforeAdd: async () => {
      f.events.push('before-add');
    },
  });
  assert.deepEqual(result, { itemId: 'ITEM17', archived: false });
  assert.deepEqual(f.events, ['before-add', 'add', 'readback']);
  f.events.length = 0;
  await ensure!(f.input);
  assert.deepEqual(f.events, ['readback']);
});

test.each(['project', 'issue', 'item', 'archive', 'duplicate', 'unreadable'] as const)(
  'membership refuses %s evidence without a repair write',
  async (failure) => {
    const f = membershipFixture();
    f.setMember();
    if (failure === 'archive') f.controls.archived = true;
    else if (failure === 'duplicate') f.controls.duplicate = true;
    else if (failure === 'unreadable') f.controls.unreadable = true;
    else f.controls.corrupt = failure;
    const ensure = Reflect.get(projectDelivery, 'ensureIssueProjectMembership') as
      | ((input: typeof f.input) => Promise<unknown>)
      | undefined;
    assert.equal(typeof ensure, 'function');
    await assert.rejects(ensure!(f.input));
    assert.deepEqual(
      f.events.filter((e) => e === 'add' || e === 'status'),
      [],
    );
  },
);

const projectRow = {
  id: 'ITEM17',
  isArchived: false,
  project: { id: 'PROJECT', number: 1 },
  content: { id: 'ISSUE17' },
  fieldValueByName: { name: 'Active', optionId: 'ACTIVE' },
};

function readStatus(nodes: unknown[], overrides: { nodeId?: string; hasNextPage?: boolean } = {}) {
  const { input } = membershipFixture();
  const graphql = (async () => ({
    node: {
      id: overrides.nodeId ?? 'ISSUE17',
      projectItems: { nodes, pageInfo: { hasNextPage: overrides.hasNextPage ?? false } },
    },
  })) as unknown as typeof input.graphql;
  return projectDelivery.getIssueProjectStatus({ ...input, graphql });
}

test('issue Project Status is the exact configured item and never a guess (#180)', async () => {
  assert.deepEqual(await readStatus([projectRow]), { itemId: 'ITEM17', status: 'In Progress' });
  assert.equal(await readStatus([]), null);
  assert.equal(await readStatus([{ ...projectRow, isArchived: true }]), null);
  assert.equal(await readStatus([{ ...projectRow, project: { id: 'OTHER', number: 9 } }]), null);
});

test.each([
  ['a different issue node', () => readStatus([projectRow], { nodeId: 'ISSUE99' }), /different issue/u],
  ['more than 50 Projects', () => readStatus([projectRow], { hasNextPage: true }), /more than 50 Projects/u],
  ['an unreadable item in the configured Project', () => readStatus([{ ...projectRow, content: null }]), /unreadable/u],
  [
    'a duplicate item in the configured Project',
    () => readStatus([projectRow, { ...projectRow, id: 'SECOND' }]),
    /duplicate/u,
  ],
])('issue Project lookup refuses %s', async (_name, read, message) => {
  await assert.rejects(read(), message);
});

test('guards run immediately before both Project mutation boundaries', async () => {
  const f = membershipFixture();
  const input = {
    ...f.input,
    status: 'In Progress' as const,
    beforeAdd: async () => {
      f.events.push('before-add');
    },
    beforeAdvance: async () => {
      f.events.push('before-advance');
    },
  };
  await projectDelivery.syncIssueProjectStatus(input);
  assert.deepEqual(
    f.events.filter((e) => e !== 'readback'),
    ['before-add', 'add', 'before-advance', 'status'],
  );
  const refused = membershipFixture();
  const fail = {
    ...refused.input,
    status: 'In Progress' as const,
    beforeAdd: async () => {
      throw new Error('native drift');
    },
  };
  await assert.rejects(projectDelivery.syncIssueProjectStatus(fail), /native drift/u);
  assert.deepEqual(refused.events, []);
});

test.each(['project', 'option'] as const)(
  'Project %s readback failure preserves an attempted write without retry',
  async (failure) => {
    const f = membershipFixture();
    f.controls.corrupt = failure;
    if (failure === 'project') {
      await assert.rejects(projectDelivery.ensureIssueProjectMembership(f.input), /exact issue item/u);
      assert.deepEqual(f.events, ['add', 'readback']);
    } else {
      f.setMember();
      await assert.rejects(
        projectDelivery.syncIssueProjectStatus({ ...f.input, status: 'In Progress' }),
        /unsupported Project Status/u,
      );
      assert.deepEqual(f.events, ['status', 'readback']);
    }
  },
);

test('search applies the same case-insensitive label filter to authoritative result rows', async () => {
  const { context } = listingFixture();
  context.clients.rest.search.issuesAndPullRequests = (async () => ({
    data: {
      total_count: 1,
      incomplete_results: false,
      items: [
        {
          number: 17,
          node_id: 'ISSUE17',
          title: 'Repair widget',
          state: 'open',
          labels: [{ name: 'area:widget' }],
          type: { name: 'Task' },
          html_url: 'https://github.com/example/widget/issues/17',
          updated_at: '2026-10-07T00:00:00Z',
        },
      ],
    },
  })) as unknown as typeof context.clients.rest.search.issuesAndPullRequests;
  const result = await issue.listIssues(context, { query: 'widget', labels: ['AREA:Widget'] });
  assert.equal(result.issues.length, 1);
  assert.equal(result.nextPage, null);
});

test('a Design: issue closes as completed without closeout or a READOUT', async () => {
  const f = updateFixture();
  try {
    f.live.title = 'Design: #18 widget shape';
    const result = await issue.updateIssue(f.context, { issueNumber: 17, state: 'closed', closeReason: 'completed' });
    assert.equal(result.state, 'closed');
    assert.equal(f.comments[0]!.body, 'Requested closure reason: completed.');
  } finally {
    f.cleanup();
  }
});
