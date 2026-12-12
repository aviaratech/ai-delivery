import { z } from 'zod';
import { NativeIssueDateFields } from '../github/nativeIssueMetadata.js';
import { ProjectTradeFields } from '../github/projectNumbers.js';
import { OverrideReason } from '../services/blockerGuardService.js';
import { JournalInputSchema, JOURNAL_SCHEMA_METADATA, PLAIN_COMMENT_REFUSAL } from '../issueJournal.js';
import {
  IssueFields,
  IssueWriteFields,
  ISSUE_JSON_SCHEMAS,
  issueInputSchema,
  CreateIssueStatus,
  IssueStatusPatch,
  ProjectStatusPatch,
  IssueDeferralPatch,
  acceptedKeysError,
} from '../issueContract.js';

const Verbose = z.boolean().optional().describe('Return the full payload, including bodies, diffs and routing.');
const Positive = z.number().int().positive();
const Labels = z.array(z.string().trim().min(1));
const REPO_HELP =
  'GitHub owner/name. Pass the repository named by the user. An explicit repo avoids launch-directory Git for ordinary remote issue/PR work; retained local modes keep their own checkout requirements.';
const Repo = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)
  .optional()
  .describe(REPO_HELP);
export const AI_DELIVERY_MCP_CONTRACT_VERSION = 'ai-delivery.mcp@2' as const;
const IssueUpdateInput = issueInputSchema(
  z
    .strictObject(
      {
        ...IssueWriteFields,
        ...NativeIssueDateFields,
        status: IssueStatusPatch.optional(),
        projectStatus: ProjectStatusPatch.optional(),
        repo: Repo,
        blockedBy: z.array(Positive).optional(),
        blocks: z.array(Positive).optional(),
        overrideReason: OverrideReason.optional(),
        body: z.string().optional(),
        issueNumber: Positive,
        issueType: IssueWriteFields.issueType,
        labels: Labels.optional(),
        milestone: Positive.nullable().optional(),
        parentIssueNumber: Positive.nullable().optional(),
        park: z.literal(true).optional(),
        ...IssueDeferralPatch,
        points: IssueWriteFields.points,
        priority: z.string().min(1).optional(),
        state: z.enum(['open', 'closed']).optional(),
        preserveHistory: z.boolean().optional(),
        closeReason: z.enum(['completed', 'not_planned', 'duplicate']).optional(),
        closeout: z
          .strictObject({
            verdict: z.string().min(1).max(600).describe('The study verdict, 1–3 lines.'),
            result: z.string().min(1).max(4000).describe("The READOUT's Result section, verbatim."),
          })
          .optional()
          .describe('Required to close a study (title starts with "Study") as completed; needs a READOUT artifact.'),
        supersededBy: Positive.optional(),
        title: IssueWriteFields.title,
      },
      { error: acceptedKeysError },
    )
    .superRefine((input, ctx) => {
      if (input.defer !== undefined && input.undefer !== undefined)
        ctx.addIssue({ code: 'custom', message: 'Choose defer or undefer, never both.', path: ['defer'] });
      if (
        (input.closeReason !== undefined || input.closeout !== undefined || input.supersededBy !== undefined) &&
        input.state !== 'closed'
      )
        ctx.addIssue({
          code: 'custom',
          path: ['state'],
          message: 'Closure details require a closed issue; set state to closed.',
          params: { issueCode: 'closure.state' },
        });
    }),
);

const Tracking = {
  verbose: Verbose,
  blockedBy: z.array(Positive).optional(),
  blocks: z.array(Positive).optional(),
  overrideReason: OverrideReason.optional(),
  body: z.string().optional(),
  issueType: z.string().min(1).optional(),
  labels: Labels.optional(),
  milestone: Positive.optional(),
  parentIssueNumber: Positive.optional(),
  points: Positive.optional().describe(IssueFields.shape.points.description ?? ''),
  priority: z.string().min(1).optional(),
  repo: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)
    .optional()
    .describe(REPO_HELP),
  title: z
    .string()
    .trim()
    .min(1, 'Issue title is empty; enter a title.')
    .max(256, 'Issue title exceeds 256 characters; shorten the title.')
    .describe(IssueFields.shape.title.description ?? ''),
};
const NormalStart = z.strictObject(
  {
    ...Tracking,
    title: Tracking.title.optional(),
    issueNumber: Positive.optional(),
    request: z.string().min(1).optional(),
    requestId: z.string().trim().min(1).max(256).optional(),
    resumeCreated: z.boolean().optional(),
    branch: z.string().min(1).optional(),
    base: z
      .string()
      .regex(/^[a-f0-9]{40}$/u)
      .optional()
      .describe("Head sha of an open blocker's linked branch: starts a stacked ticket from it."),
  },
  { error: acceptedKeysError },
);
const IssueListing = {
  repo: Repo,
  verbose: Verbose,
  state: z.enum(['open', 'closed', 'all']).optional(),
  labels: z
    .array(
      z
        .string()
        .min(1)
        .regex(/^[^"\\\r\n]+$/u),
    )
    .optional(),
  parentIssueNumber: Positive.nullable().optional(),
  issueType: z.string().min(1).optional(),
  projectStatus: z.enum(['Todo', 'In Progress', 'Blocked', 'Done']).nullable().optional(),
  updatedSince: z.iso.datetime({ offset: true }).optional(),
  page: Positive.optional(),
  perPage: Positive.max(100).optional(),
};
const SearchText = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^"\\\r\n]+$/u);

export const AI_DELIVERY_MCP_TOOLS = [
  {
    name: 'issue_comment',
    commandName: 'comment',
    description:
      'Post a plain comment with body alone, or a typed issue journal with kind and its fields, with authoritative comment readback. Provide the fields required by kind: start: outcome; progress: done, decisionNeeded and non-empty evidence; decision: non-empty decision and rationale; blocker: blocker and resolution; closeout: acceptance and followUps. Omit fields belonging to other kinds.',
    inputSchema: z
      .strictObject(
        {
          ...JournalInputSchema.shape,
          body: z
            .string()
            .optional()
            .describe('A plain comment posted exactly as written; send it without any journal field.'),
          repo: Repo,
          verbose: Verbose,
        },
        { error: acceptedKeysError },
      )
      // A plain body needs only issueNumber; the superRefine below enforces the journal fields without it.
      .partial()
      .required({ issueNumber: true })
      .superRefine(({ repo: _repo, verbose: _verbose, body, ...journal }, ctx) => {
        if (body !== undefined) {
          const { issueNumber: _issueNumber, ...keys } = journal;
          if (Object.values(keys).some((value) => value !== undefined))
            ctx.addIssue({ code: 'custom', message: PLAIN_COMMENT_REFUSAL });
          return;
        }
        // Repository routing belongs to the MCP envelope, not the strict journal variants.
        const parsed = JournalInputSchema.safeParse(journal);
        if (!parsed.success)
          for (const issue of parsed.error.issues)
            ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      })
      .meta(JOURNAL_SCHEMA_METADATA),
  },
  {
    name: 'issue_create',
    commandName: 'create',
    description:
      'Create a native GitHub tracking issue with configured metadata and relationships. A non-draft issue needs issueType, and a non-epic also needs priority.',
    issueContract: ISSUE_JSON_SCHEMAS,
    inputSchema: issueInputSchema(
      z.strictObject(
        {
          ...Tracking,
          ...NativeIssueDateFields,
          ...IssueWriteFields,
          title: IssueFields.shape.title,
          opId: z
            .string()
            .trim()
            .min(1)
            .max(256)
            .optional()
            .describe(
              'Stable retry identity: repeat the same original arguments to complete a partial create without another issue.',
            ),
          status: CreateIssueStatus.optional(),
        },
        { error: acceptedKeysError },
      ),
    ),
  },
  {
    name: 'issue_start',
    commandName: 'start',
    description:
      'Start a linked issue. Prefer issueNumber of an open issue that already meets the ready contract: title, Issue Type, Priority (not for epics), Points and, for Bug issues, the bug fields (see issue_create). A new issue from title or request cannot carry bug fields.',
    inputSchema: NormalStart,
  },
  {
    name: 'issue_list',
    readOnly: true,
    commandName: 'list',
    description: 'List repository issues with native filters, named organization fields and pagination',
    inputSchema: z.strictObject({ ...IssueListing, query: SearchText.optional() }, { error: acceptedKeysError }),
  },
  {
    name: 'issue_search',
    readOnly: true,
    commandName: 'search',
    description: 'Search literal issue text in the selected repository with native filters and pagination',
    inputSchema: z.strictObject({ ...IssueListing, query: SearchText }, { error: acceptedKeysError }),
  },
  {
    name: 'issue_update',
    commandName: 'update',
    description: 'Update native issue fields and exact relationship sets with readback',
    inputSchema: IssueUpdateInput.safeExtend({ ...ProjectTradeFields, verbose: Verbose }),
  },
  {
    name: 'issue_batch_update',
    commandName: 'batch:update',
    description: 'Plan or apply 1–50 issue updates in one repository, with ordered partial results and readback',
    inputSchema: issueInputSchema(
      z.strictObject(
        {
          repo: Repo,
          verbose: Verbose,
          items: z.array(IssueUpdateInput).min(1).max(50),
          dryRun: z.boolean().optional(),
        },
        { error: acceptedKeysError },
      ),
    ),
  },
  {
    name: 'issue_info',
    readOnly: true,
    commandName: 'info',
    description:
      'Read live GitHub issue metadata, relationships, Project status, linked PRs (state, merge commit, checks, reviews), artifacts and the latest journal in one call. Child counts by default; verbose adds the body, every journal in full, routing and full child progress. Pass the requested owner/name as repo; an explicit repo works outside Git without a checkout. This read does not start or update the issue.',
    inputSchema: z.strictObject(
      {
        issueNumber: Positive,
        repo: Repo,
        verbose: Verbose,
        comments: z
          .number()
          .int()
          .min(0, 'comments must be 0–30.')
          .max(30, 'comments must be 0–30.')
          .optional()
          .describe(
            'Return the last n comments of any kind (0–30, default 0), oldest first, each with id, url, author, createdAt and body.',
          ),
      },
      { error: acceptedKeysError },
    ),
  },
  {
    name: 'issue_ready_check',
    readOnly: true,
    commandName: 'ready:check',
    description: 'Evaluate deterministic readiness from live native issue state',
    inputSchema: z.strictObject(
      { issueNumber: Positive, repo: Tracking.repo, verbose: Verbose },
      { error: acceptedKeysError },
    ),
  },
  {
    name: 'issue_pr_create',
    commandName: 'pr:create',
    description:
      'Create or reuse a PR from any directory using repo, issueNumber and a pushed head. By default it closes the issue and restores a missing closing link on reuse. On an existing closing PR, a new title or body edits it and draft: false marks it ready. nonClosing opens a draft that references the issue and leaves it open. expectedHeadSha refuses a different pushed head.',
    inputSchema: z
      .strictObject(
        {
          repo: Repo,
          verbose: Verbose,
          issueNumber: Positive,
          prNumber: Positive.optional(),
          nonClosing: z.boolean().optional(),
          expectedHeadSha: z
            .string()
            .regex(
              /^[a-f0-9]{40}$/u,
              'expectedHeadSha must be a full 40-character commit SHA; pass the pushed head or omit it.',
            )
            .optional(),
          body: z.string().min(1, 'PR body is empty; enter a body or omit it to use the default body.').optional(),
          draft: z.boolean().optional(),
          dryRun: z.boolean().optional(),
          title: z.string().min(1, 'PR title is empty; enter a title or omit it to use the issue title.').optional(),
          headBranch: z.string().min(1).optional(),
          head: z.string().min(1).optional(),
          base: z.string().min(1).optional(),
        },
        { error: acceptedKeysError },
      )
      .refine(
        (input) => input.head === undefined || input.headBranch === undefined || input.head === input.headBranch,
        'PR head selectors disagree; use the same branch for head and headBranch.',
      ),
  },
  {
    name: 'issue_pr_info',
    readOnly: true,
    commandName: 'pr:info',
    description:
      "Inspect a PR by number or its GitHub-linked issue branch: state, merge state, merge commit, checks, reviews and each linked issue's state, Project status and latest journal, in one call",
    inputSchema: z.strictObject(
      {
        repo: Repo,
        verbose: Verbose,
        issueNumber: Positive.optional(),
        prNumber: Positive.optional(),
        nonClosing: z.boolean().optional(),
      },
      { error: acceptedKeysError },
    ),
  },
  {
    name: 'milestone_create',
    commandName: 'milestone:create',
    description:
      'Create a repository milestone (title, optional ISO due date and description) with readback. Repeating the same call returns the milestone it made; a same-titled milestone with different details is refused.',
    inputSchema: z.strictObject(
      {
        repo: Repo,
        verbose: Verbose,
        title: z.string().trim().min(1).max(256),
        dueOn: z.iso.date().optional(),
        description: z.string().max(10000).optional(),
      },
      { error: acceptedKeysError },
    ),
  },
  {
    name: 'issue_pr_review',
    commandName: 'pr:review',
    description: 'Submit one existing exact-head independent review with the reviewer App role',
    inputSchema: z.strictObject(
      {
        repo: Repo,
        verbose: Verbose,
        issueNumber: Positive,
        prNumber: Positive,
        nonClosing: z.boolean().optional(),
        artifact: z.string().min(1, 'Review artifact is empty; provide the independent review artifact JSON.'),
        identity: z.string().min(1).optional(),
        dryRun: z.boolean().optional(),
      },
      { error: acceptedKeysError },
    ),
  },
] as const;

export type AiDeliveryMcpToolName = (typeof AI_DELIVERY_MCP_TOOLS)[number]['name'];

export function getAiDeliveryMcpTool(name: string): (typeof AI_DELIVERY_MCP_TOOLS)[number] | null {
  return AI_DELIVERY_MCP_TOOLS.find((tool) => tool.name === name) ?? null;
}
