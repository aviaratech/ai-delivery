import { z } from 'zod';
import { digestValue } from './delivery/common.js';
import { DeliveryError } from './errors.js';

export const ISSUE_CONTRACT_VERSION = 'ai-delivery.issue@1' as const;
export const ISSUE_BODY_MARKER = '<!-- ai-delivery:issue@1 -->';
const DATA_PREFIX = '<!-- ai-delivery:issue-data@1 ';
const START_FOOTER =
  /\n\n<!-- ai-delivery-start-intent: sha256:[a-f0-9]{64} -->\n<!-- ai-delivery-start: sha256:[a-f0-9]{64} -->$/u;
export function issueStartFooter(body: string): string {
  return START_FOOTER.exec(body)?.[0] ?? '';
}
const CREATE_FOOTER = /\n\n<!-- ai-delivery-create: sha256:[a-f0-9]{64} intent: sha256:[a-f0-9]{64} -->$/u;
export function issueTrackingFooter(body: string): string {
  return CREATE_FOOTER.exec(body)?.[0] ?? issueStartFooter(body);
}
const Text = z.string();
const Strings = z.array(Text);
export const IssueExample = z.strictObject({
  input: Text,
  expected: Text,
  failure: z.literal(true).optional().describe('Marks an example of what must be refused or must fail.'),
});
const AcceptanceCriterion = z.strictObject({
  behavior: Text,
  verifiedBy: Text,
  examples: z
    .array(IssueExample)
    .optional()
    .describe('Example Mapping: concrete input and expected result for this criterion, including a failure case.'),
});
export const FrontierReason = z.enum([
  'state-machine',
  'concurrency-recovery',
  'risk-semantics',
  'unprovable-refactor',
]);
export const BuilderTier = z.discriminatedUnion('tier', [
  z.strictObject({ tier: z.literal('standard') }),
  z.strictObject({ tier: z.literal('frontier'), reason: FrontierReason }),
]);
export type BuilderTierData = z.infer<typeof BuilderTier>;
export const SurfaceEntry = z.strictObject({
  path: Text,
  change: z.enum(['add', 'edit', 'delete']),
  signatures: Strings.optional(),
});
export const IssueDeferral = z.strictObject({
  until: z.iso.date().optional(),
  trigger: z.string().trim().min(1).max(2000).optional(),
});
export type IssueDeferralData = z.infer<typeof IssueDeferral>;
export const IssueDeferralPatch = {
  defer: IssueDeferral.optional(),
  undefer: z.literal(true).optional(),
};

export function requireDeferralPatch(value: { defer?: IssueDeferralData; undefer?: true }): void {
  const parsed = z.strictObject(IssueDeferralPatch).safeParse(value);
  if (!parsed.success || (value.defer !== undefined && value.undefer !== undefined))
    throw new DeliveryError('Choose a valid defer condition or explicit undefer, never both.');
}

/** Drafts permit incomplete requirements, but never secret-bearing public content. */
export const IssueFields = z.strictObject({
  title: Text.describe(
    'Ready issues need 10–80 characters naming the specific change, with no "Bug:" or "[Task]" prefix.',
  ),
  issueType: Text.optional(),
  points: z
    .number()
    .int()
    .optional()
    .describe("Ready non-epic issues need Points 1–8 from the Points field's options (usually 1, 2, 3, 5 or 8)."),
  epic: z.literal(true).optional(),
  problem: Text.default(''),
  outcome: Text.default(''),
  acceptanceCriteria: z.array(AcceptanceCriterion).default([]),
  outOfScope: Strings.default([]),
  openQuestions: Strings.default([]),
  context: z
    .strictObject({ components: Strings.default([]), files: Strings.default([]), evidence: Strings.default([]) })
    .default({ components: [], files: [], evidence: [] }),
  bug: z
    .strictObject({ steps: Strings, expected: Text, actual: Text, reproducibility: Text, environment: Text })
    .optional()
    .describe('Ready Bug issues need non-empty steps, expected, actual, reproducibility and environment.'),
  draft: z.boolean().default(false),
  deferral: IssueDeferral.optional(),
  builder: BuilderTier.optional().describe(
    'Builder capability: standard (any lighter builder can finish from the issue alone) or frontier with one reason.',
  ),
  extends: Strings.optional().describe('The design decision or existing owner this change uses or extends.'),
  priorWork: Strings.optional().describe(
    "Searches run for earlier work on this question (closed issues, issue artifacts, decision logs) and what each found, or 'none found' with the searches.",
  ),
  decisions: Strings.optional().describe('Choices already made; the builder must not reopen them.'),
  moneyPath: z
    .boolean()
    .optional()
    .describe(
      "True when the change touches a path the repository's review policy gates; ownerOk is then required before its PR is marked ready.",
    ),
  ownerOk: Strings.optional().describe("Link to the owner's comment approving this ticket's live-effect line."),
  surface: z
    .array(SurfaceEntry)
    .optional()
    .describe(
      'The complete change set: each path, its change, and exact signatures. Tests for these paths are implied.',
    ),
  fences: Strings.optional().describe("Nearby paths the builder must not touch, with each shared file's owner."),
  proof: Strings.optional().describe('Commands or replays to run in order, focused first.'),
  legacyBody: Text.optional(),
  retainLegacyBody: z.boolean().optional(),
});

const StatusText = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !/[\r\n]/u.test(value), 'Use one status line.');
export const CreateIssueStatus = z.strictObject({ nextMilestone: StatusText.optional() });
export const IssueStatusPatch = CreateIssueStatus.extend({
  blockers: StatusText.optional(),
  latestJournal: StatusText.optional(),
});
export const ISSUE_COMMENT_BODY_LIMIT = 65_536;
export const ProjectStatusPatch = z
  .strictObject({
    status: z.enum(['Todo', 'In Progress', 'Blocked', 'Done']),
    reason: z.string().trim().min(1),
  })
  .superRefine((value, ctx) => {
    if (`Requested Project Status: ${value.status}.\n\n${value.reason}`.length > ISSUE_COMMENT_BODY_LIMIT)
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Shorten the public reason to fit the issue comment limit.',
      });
    if (secrets(value))
      ctx.addIssue({
        code: 'custom',
        path: ['reason'],
        message: 'Remove credentials and private keys from the public reason.',
      });
  });
export type ProjectStatusPatchData = z.infer<typeof ProjectStatusPatch>;

const IssueStatus = z.strictObject({
  state: z.enum(['Ready', 'Draft']),
  lastUpdated: z.iso.datetime(),
  nextMilestone: StatusText,
  blockers: StatusText,
  latestJournal: StatusText,
});
export type IssueStatusData = z.infer<typeof IssueStatus>;

export function requireIssueStatus<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new IssueValidationError(issueDiagnostics(result.error.issues));
  if (secrets(result.data))
    throw new IssueValidationError([
      hint('secrets', 'status', 'Remove credentials and private keys from public status fields.'),
    ]);
  return result.data;
}

export interface IssueDiagnostic {
  code: string;
  field: string;
  fixHint: string;
  message: string;
}
const hint = (code: string, field: string, fixHint: string): IssueDiagnostic => ({
  code,
  field,
  fixHint,
  message: fixHint,
});

/** What an OK by hash covers: the parsed issue-data without `ownerOk`, so linking the OK comment leaves it unchanged (#451). */
export function contractDigest(issue: DraftIssueData): `sha256:${string}` {
  const { ownerOk: _ownerOk, ...rest } = issue;
  return digestValue(rest);
}

/** A moneyPath issue owes its Owner OK until ownerOk holds an https link; its PR can't go ready before then (#361). */
export function ownerOkOwed(issue: DraftIssueData): IssueDiagnostic | undefined {
  if (issue.moneyPath === true && !(issue.ownerOk ?? []).some((item) => item.startsWith('https://')))
    return hint(
      'ownerOk',
      'ownerOk',
      "Link the owner's comment that OKs this ticket's live-effect line in ownerOk before its PR is marked ready.",
    );
  return undefined;
}

/** Every string inside value, each with its dotted field path (e.g. `context.evidence.0`). */
function stringEntries(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => stringEntries(item, path ? `${path}.${key}` : key));
}

function secrets(value: unknown): boolean {
  const text = stringEntries(value)
    .map(([, item]) => item)
    .join('\n');
  return /(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b|\b(?:password|secret|api[_-]?key|access[_-]?token)\s*[=:]\s*["']?(?!<|\$|redacted\b|placeholder\b)[A-Za-z0-9_+/-]{8,})/iu.test(
    text,
  );
}

function secretRule(value: z.output<typeof IssueFields>, ctx: z.RefinementCtx): void {
  if (secrets(value))
    ctx.addIssue({
      code: 'custom',
      path: ['body'],
      message: 'Remove credentials and private keys from public issue fields.',
      params: { issueCode: 'secrets' },
    });
}

export const DraftIssue = IssueFields.superRefine(secretRule);
export type DraftIssueData = z.output<typeof DraftIssue>;
export type IssueFieldsInput = z.input<typeof IssueFields>;

const SKILL_HINT = 'See ai-delivery:ticket-design.';

const DESIGN_TITLE = /^design:\s*\S/iu;

const START_ORDER =
  /\b(?:starts?\s+(?:only\s+)?(?:after|once|when|until|on or after)|(?:don['’]?t|do not|never)\s+start|no\s+(?:start|build)\s+(?:until|before))\b/iu;

/** A "Design: <build ticket>" issue writes no code, so it may block active work without an override (om#36). */
export function isDesignTitle(title: string): boolean {
  return DESIGN_TITLE.test(title);
}

function readyRules(value: DraftIssueData, ctx: z.RefinementCtx): void {
  const add = (code: string, field: (string | number)[], fixHint: string): void =>
    ctx.addIssue({ code: 'custom', path: field, message: fixHint, params: { issueCode: code } });
  if (value.draft) add('draft', ['draft'], 'Resolve the draft fields and set draft to false before starting work.');
  if (!value.epic && (value.points === undefined || value.points < 1 || value.points > 8))
    add('points', ['points'], 'Choose Points from 1 through 8; split a 13-point issue into sub-issues.');
  if (
    value.title.trim().length < 10 ||
    !/[\p{L}]/u.test(value.title) ||
    /^(?:fix|bug|task|feature|update|improve|test|issue|work)(?:\s+(?:it|this|stuff|things|issue))?[.!]?$/iu.test(
      value.title.trim(),
    )
  )
    add('title.specific', ['title'], 'Name the specific behavior or component that changes.');
  if (value.title.length > 80)
    add('title.length', ['title'], `The title is ${String(value.title.length)} characters; shorten it to at most 80.`);
  if (/^\s*(?:\[\s*(?:bug|feature|task)\s*\]|(?:bug|feature|task)\s*:)/iu.test(value.title))
    add('title.prefix', ['title'], 'Remove the issue-type prefix; use the native Issue Type field.');
  for (const field of ['problem', 'outcome'] as const)
    if (!value[field].trim()) add(field, [field], `Describe the ${field} in concrete terms.`);
  if (!value.acceptanceCriteria.length)
    add('acceptance-criteria', ['acceptanceCriteria'], 'Add an observable behavior and how it will be verified.');
  value.acceptanceCriteria.forEach((ac, index) => {
    if (!ac.behavior.trim() || !ac.verifiedBy.trim())
      add(
        'acceptance-criteria.fields',
        ['acceptanceCriteria', index],
        'Provide both behavior and verifiedBy for this criterion.',
      );
    if (
      /^(?:.{1,100}\s)?(?:works(?:\s+(?:correctly|as expected|well|properly))?|(?:is|are)\s+(?:done|verified|reviewed|robust|seamless|appropriate|user[- ]friendly))[\s.!]*$/iu.test(
        ac.behavior,
      ) ||
      ac.behavior.trim().length < 12
    )
      add(
        'acceptance-criteria.vague',
        ['acceptanceCriteria', index, 'behavior'],
        'Replace vague wording with an observable input and result.',
      );
  });
  if (!value.outOfScope.some((item) => item.trim()))
    add('out-of-scope', ['outOfScope'], 'Name at least one explicit non-goal.');
  if (value.openQuestions.length)
    add('open-questions', ['openQuestions'], 'Resolve each open question before marking the issue Ready.');
  if (value.issueType?.toLowerCase() === 'bug') {
    if (!value.bug)
      add('bug', ['bug'], 'Include steps, expected and actual results, reproducibility, and environment.');
    else {
      if (!value.bug.steps.length || value.bug.steps.some((step) => !step.trim()))
        add('bug.steps', ['bug', 'steps'], 'Provide nonempty ordered reproduction steps.');
      for (const field of ['expected', 'actual', 'reproducibility', 'environment'] as const)
        if (!value.bug[field].trim()) add(`bug.${field}`, ['bug', field], `Describe the bug's ${field}.`);
    }
  }
  if (value.epic || value.builder === undefined || isDesignTitle(value.title)) return;
  if (!(value.decisions ?? []).some((item) => item.trim()))
    add('decisions', ['decisions'], `Record each choice the builder must not reopen. ${SKILL_HINT}`);
  const entries = value.surface ?? [];
  if (!entries.length || entries.some((entry) => !entry.path.trim()))
    add('surface', ['surface'], `List every path to change, each with a path and its change. ${SKILL_HINT}`);
  const examples = value.acceptanceCriteria.flatMap((ac) => ac.examples ?? []);
  if (!examples.length)
    add('examples', ['acceptanceCriteria'], `Give each criterion examples (input and expected). ${SKILL_HINT}`);
  else if (!examples.some((example) => example.failure === true))
    add(
      'examples.failure',
      ['acceptanceCriteria'],
      `Add one example marked failure: true for what must be refused or must fail. ${SKILL_HINT}`,
    );
  if (!(value.proof ?? []).some((item) => item.trim()))
    add('proof', ['proof'], `List the commands to run in order, focused first. ${SKILL_HINT}`);
}

const LOCAL_PATH = /\.local\/|\/Users\/|~\//u;
const CONTRACT_WORD_LIMIT = 400;

const SURFACE_PATH = /^surface\.\d+\.path$/u;

function localPathHint(field: string, match: string): IssueDiagnostic {
  const ending = SURFACE_PATH.test(field) ? ' or pass overrideReason if this local path is ruled in scope.' : '.';
  return hint(
    'local-path',
    field,
    `${field} cites a local path (${match}); put that evidence on the issue as a comment or artifact and link it instead${ending}`,
  );
}

/** overrideReason waives local-path only on surface paths, where the local file is the change set (#430). */
export function waiveSurfaceLocalPaths(findings: IssueDiagnostic[]): IssueDiagnostic[] {
  return findings.filter((finding) => finding.code !== 'local-path' || !SURFACE_PATH.test(finding.field));
}

/** The strings a builder reads as contract; legacyBody is pre-conversion history and never counts (#430). */
function contractStrings(issue: DraftIssueData): [string, string][] {
  return stringEntries(issue).filter(([field]) => field !== 'legacyBody');
}

/** Local paths an update adds to an already-Ready issue; paths it already cites only warn (#339). */
export function addedLocalPaths(before: DraftIssueData, after: DraftIssueData): IssueDiagnostic[] {
  const existing = stringEntries(before).map(([, text]) => text);
  return contractStrings(after).flatMap(([field, text]) => {
    const added = text
      .split(/\s+/u)
      .find((word) => LOCAL_PATH.test(word) && !existing.some((item) => item.includes(word)));
    const match = added === undefined ? null : LOCAL_PATH.exec(added);
    return match ? [localPathHint(field, match[0])] : [];
  });
}

/** Current decisions, surface and acceptanceCriteria items an update leaves out or changes (#393). */
export function droppedArrayItems(before: DraftIssueData, after: DraftIssueData): IssueDiagnostic[] {
  // An empty examples or signatures list is the same item as an absent one.
  const identity = (item: unknown) =>
    JSON.stringify(item, (key, value: unknown) =>
      (key === 'examples' || key === 'signatures') && Array.isArray(value) && !value.length ? undefined : value,
    );
  return (['decisions', 'surface', 'acceptanceCriteria'] as const).flatMap((key) => {
    const kept = new Set((after[key] ?? []).map(identity));
    return (before[key] ?? []).flatMap((item, index) => {
      if (kept.has(identity(item))) return [];
      const text = typeof item === 'string' ? item : 'path' in item ? item.path : item.behavior;
      const fixHint = `${key} would drop current item ${String(index + 1)} ("${text.slice(0, 60)}"); send the whole array with every current item, or pass overrideReason to remove or reword it.`;
      return [hint('array.dropped', `${key}.${String(index)}`, fixHint)];
    });
  });
}

/** Rules the Ready write gate refuses (create and draft-to-Ready); every other path only warns (ai#5835, ai#5838). */
function readyWriteRules(issue: DraftIssueData): IssueDiagnostic[] {
  if (issue.draft) return [];
  const results: IssueDiagnostic[] = [];
  if (!issue.epic && !(issue.priorWork ?? []).some((item) => item.trim()))
    results.push(
      hint(
        'priorWork',
        'priorWork',
        "List each search you ran for earlier work on this question and what it found, or 'none found' with the searches.",
      ),
    );
  for (const [field, text] of contractStrings(issue)) {
    const match = LOCAL_PATH.exec(text);
    if (match) results.push(localPathHint(field, match[0]));
  }
  const { outcome, surface, acceptanceCriteria, proof, priorWork } = issue;
  const words = stringEntries({ outcome, surface, acceptanceCriteria, proof, priorWork })
    .flatMap(([, text]) => text.split(/\s+/u))
    .filter(Boolean).length;
  if (words > CONTRACT_WORD_LIMIT)
    results.push(
      hint(
        'contract-words',
        'contract',
        `The contract (outcome, files, acceptance, tests, prior work) is ${String(words)} words; keep it to 400 and move evidence to a comment or artifact.`,
      ),
    );
  return results;
}

/** Every failure the Ready write gate raises beyond the schema: builder.missing and readyWriteRules, judged as if `draft` were false. */
export function readyWriteFailures(issue: DraftIssueData): IssueDiagnostic[] {
  const ready = { ...issue, draft: false };
  const unbuilt = !ready.epic && ready.builder === undefined && !isDesignTitle(ready.title);
  const failures = [
    ...(unbuilt
      ? [
          hint(
            'builder.missing',
            'builder',
            `Add builder, decisions, surface, proof and examples, or pass draft: true to capture it now. ${SKILL_HINT}`,
          ),
        ]
      : []),
    ...readyWriteRules(ready),
  ];
  const seen = new Set<string>();
  return failures.filter(({ code, field }) => !seen.has(`${code}|${field}`) && seen.add(`${code}|${field}`));
}

export const ReadyIssue = IssueFields.extend({
  title: Text.min(10).max(80),
  points: z.number().int().min(1).max(8).optional(),
  problem: Text.min(1),
  outcome: Text.min(1),
  acceptanceCriteria: z.array(AcceptanceCriterion).min(1),
  outOfScope: Strings.min(1),
  openQuestions: Strings.max(0).default([]),
  draft: z.literal(false).default(false),
})
  .superRefine(secretRule)
  .superRefine(readyRules)
  .meta({ anyOf: [{ properties: { epic: { const: true } }, required: ['epic'] }, { required: ['points'] }] });
const ReadySemantics = IssueFields.superRefine(secretRule).superRefine(readyRules);
/** Portable structural schemas; semantic refinements are enforced by the write/readiness boundary. */
export const ISSUE_JSON_SCHEMAS = {
  version: ISSUE_CONTRACT_VERSION,
  draft: z.toJSONSchema(DraftIssue),
  ready: z.toJSONSchema(ReadyIssue),
};

/** Patch fields share the canonical validators but deliberately have no defaults. */
export const IssueWriteFields = {
  title: IssueFields.shape.title.optional(),
  issueType: IssueFields.shape.issueType,
  points: IssueFields.shape.points,
  epic: IssueFields.shape.epic,
  problem: IssueFields.shape.problem.removeDefault().optional(),
  outcome: IssueFields.shape.outcome.removeDefault().optional(),
  acceptanceCriteria: IssueFields.shape.acceptanceCriteria.removeDefault().optional(),
  outOfScope: IssueFields.shape.outOfScope.removeDefault().optional(),
  openQuestions: IssueFields.shape.openQuestions.removeDefault().optional(),
  context: IssueFields.shape.context.removeDefault().optional(),
  bug: IssueFields.shape.bug,
  builder: IssueFields.shape.builder,
  extends: IssueFields.shape.extends,
  priorWork: IssueFields.shape.priorWork,
  decisions: IssueFields.shape.decisions,
  moneyPath: IssueFields.shape.moneyPath,
  ownerOk: IssueFields.shape.ownerOk,
  surface: IssueFields.shape.surface,
  fences: IssueFields.shape.fences,
  proof: IssueFields.shape.proof,
  draft: IssueFields.shape.draft.removeDefault().optional(),
  retainLegacyBody: IssueFields.shape.retainLegacyBody,
};
export const IssueWriteSchema = z.strictObject(IssueWriteFields);

/** Keep advertised structural schemas while returning domain diagnostics before SDK error wrapping. */
export function issueInputSchema<T extends z.ZodObject>(schema: T): T {
  return schema.refine(() => true, {
    when: ({ issues }) => {
      // Parsed values have already lost unknown keys. Preserve the original structural failures.
      if (issues.length) throw new IssueValidationError(issueDiagnostics(issues));
      return true;
    },
  });
}

/** One refusal for unknown keys on every tool: list what is accepted, never echo the unknown key (#140). */
export function acceptedKeysError(issue: z.core.$ZodRawIssue): string | undefined {
  if (issue.code !== 'unrecognized_keys') return undefined;
  const shape = (issue.inst as z.ZodObject | undefined)?.shape;
  return shape === undefined ? undefined : `Unknown argument key. Accepted keys: ${Object.keys(shape).join(', ')}.`;
}

function issueDiagnostics(issues: readonly (z.core.$ZodIssue | z.core.$ZodRawIssue)[]): IssueDiagnostic[] {
  const seen = new Set<string>();
  return issues
    .map((issue) => {
      const field = (issue.path ?? []).map(String).join('.') || 'issue';
      const code =
        issue.code === 'custom' && typeof issue.params?.issueCode === 'string'
          ? issue.params.issueCode
          : field === 'points'
            ? 'points'
            : field === 'title'
              ? 'title.length'
              : field === 'outOfScope'
                ? 'out-of-scope'
                : field === 'openQuestions'
                  ? 'open-questions'
                  : field === 'acceptanceCriteria'
                    ? 'acceptance-criteria'
                    : field === 'draft'
                      ? 'draft'
                      : issue.code === 'unrecognized_keys'
                        ? 'field.unknown'
                        : 'field.type';
      return hint(
        code,
        field,
        code === 'points'
          ? 'Choose Points from 1 through 8; split a 13-point issue into sub-issues.'
          : issue.code === 'unrecognized_keys'
            ? (acceptedKeysError(issue as z.core.$ZodRawIssue) ?? 'Remove unrecognized fields from ' + field + '.')
            : (issue.message ??
              (issue.code === 'invalid_type'
                ? 'Provide a valid ' + issue.expected + ' value.'
                : 'Provide a value satisfying the declared issue field schema.')),
      );
    })
    .filter((issue) => {
      const key = issue.code + ':' + issue.field;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function validateIssue(value: unknown, ready = true): { issue?: DraftIssueData; failures: IssueDiagnostic[] } {
  const parsed = (ready ? ReadyIssue : DraftIssue).safeParse(value);
  if (parsed.success) return { issue: parsed.data, failures: [] };
  const semantic = ready ? ReadySemantics.safeParse(value) : undefined;
  const issues = [...(semantic?.success === false ? semantic.error.issues : []), ...parsed.error.issues];
  return { failures: issueDiagnostics(issues) };
}

export class IssueValidationError extends DeliveryError {
  constructor(readonly failures: IssueDiagnostic[]) {
    super(JSON.stringify({ contract: ISSUE_CONTRACT_VERSION, failures }));
  }
}

/** `requireBuilder` is set at Ready create and draft-to-Ready; legacy content updates never set it. */
export function requireIssue(
  value: unknown,
  options: { requireBuilder?: true; waiveSurfaceLocalPaths?: true } = {},
): DraftIssueData {
  const structural = IssueFields.safeParse(value);
  const result = validateIssue(value, !structural.success || !structural.data.draft);
  const gated = options.requireBuilder === true && structural.success && !structural.data.draft;
  const found = gated ? readyWriteFailures(structural.data) : [];
  const write = options.waiveSurfaceLocalPaths === true ? waiveSurfaceLocalPaths(found) : found;
  if (!result.issue || write.length)
    throw new IssueValidationError([
      ...write.filter(({ code }) => code === 'builder.missing'),
      ...result.failures,
      ...write.filter(({ code }) => code !== 'builder.missing'),
    ]);
  return result.issue;
}

const escapeStatus = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]]/gu, '\\$&');
const unescapeStatus = (value: string): string =>
  value
    .replace(/\\([\\`*_[\]])/gu, '$1')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

export function renderIssueBody(value: DraftIssueData, status?: IssueStatusData, legacyFormatting = false): string {
  const item = DraftIssue.parse(value);
  if (status !== undefined) requireIssueStatus(IssueStatus, status);
  const list = (values: string[]): string => (values.length ? values.map((v) => `- ${v}`).join('\n') : '(none)');
  const bulletSection = (title: string, values: string[] | undefined): string[] =>
    values?.length ? [`## ${title}`, list(values)] : [];
  const parts = [
    ISSUE_BODY_MARKER,
    '## Status',
    status === undefined
      ? item.draft
        ? 'Draft — parked; not ready to work.'
        : 'Ready'
      : `- **State:** ${status.state}\n- **Last updated:** ${status.lastUpdated} UTC\n- **Next milestone:** ${escapeStatus(status.nextMilestone)}\n- **Blockers:** ${escapeStatus(status.blockers)}\n- **Latest journal:** ${escapeStatus(status.latestJournal)}`,
    '## Problem',
    item.problem,
    '## Outcome',
    item.outcome,
    ...(item.deferral === undefined ? [] : ['## Deferral', `Deferred: ${JSON.stringify(item.deferral)}`]),
    ...(item.builder === undefined
      ? []
      : ['## Builder', item.builder.tier === 'standard' ? 'standard' : `frontier: ${item.builder.reason}`]),
    ...bulletSection('Extends', item.extends),
    ...bulletSection('Prior work', item.priorWork),
    ...bulletSection('Decisions', item.decisions),
    ...(item.moneyPath === true ? ['## Money path', 'yes'] : []),
    ...bulletSection('Owner OK', item.ownerOk),
    '## Acceptance criteria',
    item.acceptanceCriteria
      .map(
        (ac) =>
          (legacyFormatting
            ? `- [ ] ${ac.behavior}\n  Verified by: ${ac.verifiedBy}`
            : `- [ ] ${ac.behavior.replace(/\n/gu, '\n  ')}${ac.behavior.includes('\n') ? '\n' : ''}\n  Verified by: ${ac.verifiedBy.replace(/\n/gu, '\n  ')}`) +
          (ac.examples ?? [])
            .map(
              (example) =>
                `\n  Example: ${example.input.replace(/\n/gu, '\n  ')} → ${example.expected.replace(/\n/gu, '\n  ')}${example.failure === true ? ' (failure)' : ''}`,
            )
            .join(''),
      )
      .join('\n'),
    ...(item.surface?.length
      ? [
          '## Surface',
          item.surface
            .map((entry) =>
              [`- ${entry.change} \`${entry.path}\``, ...(entry.signatures ?? []).map((sig) => `  ${sig}`)].join('\n'),
            )
            .join('\n'),
        ]
      : []),
    ...bulletSection('Fences', item.fences),
    ...bulletSection('Proof', item.proof),
    '## Out of scope',
    list(item.outOfScope),
    '## Open questions',
    list(item.openQuestions),
    '## Context',
    `Components:\n${list(item.context.components)}\n\nFiles:\n${list(item.context.files)}\n\nEvidence:\n${list(item.context.evidence)}`,
  ];
  if (item.bug)
    parts.push(
      '## Bug',
      `Steps:\n${list(item.bug.steps)}\n\nExpected: ${item.bug.expected}\n\nActual: ${item.bug.actual}\n\nReproducibility: ${item.bug.reproducibility}\n\nEnvironment: ${item.bug.environment}`,
    );
  if (item.legacyBody !== undefined && item.retainLegacyBody !== false)
    parts.push('## Preserved legacy body', item.legacyBody);
  // Escape comment delimiters without altering decoded data. Exact render equality detects human/payload divergence.
  parts.push(`${DATA_PREFIX}${JSON.stringify(item).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')} -->`);
  return parts.join('\n\n') + '\n';
}

function section(body: string, names: string[]): string {
  const lines = body.split(/\r?\n/u);
  const start = lines.findIndex((line) =>
    names.includes(
      line
        .replace(/^#{1,6}\s+/u, '')
        .trim()
        .toLowerCase(),
    ),
  );
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && /^#{1,6}\s/u.test(line));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
}

const REBUILD_HINT =
  'The issue body was edited outside ai-delivery; send problem, outcome, acceptanceCriteria and outOfScope (plus bug for a Bug, epic for an epic, and any draft, openQuestions or context to keep) in one issue_update to rebuild it.';

/** Lenient conversion retains every legacy byte, and never invents verification or bug evidence. */
export function parseIssueBody(
  body: string,
  metadata: { title: string; points?: number; issueType?: string },
): { issue: DraftIssueData; legacy: boolean; status?: IssueStatusData; legacyFormatting?: boolean } {
  if (body.trimStart().startsWith(ISSUE_BODY_MARKER)) {
    const start = body.lastIndexOf(DATA_PREFIX);
    const end = body.indexOf(' -->', start);
    if (start < 0 || end < 0) throw new IssueValidationError([hint('body.canonical', 'body', REBUILD_HINT)]);
    let decoded: unknown;
    try {
      decoded = JSON.parse(body.slice(start + DATA_PREFIX.length, end));
    } catch {
      throw new IssueValidationError([hint('body.canonical', 'body', REBUILD_HINT)]);
    }
    const result = validateIssue(decoded, false);
    if (!result.issue) throw new IssueValidationError(result.failures);
    const displayed = body.slice((ISSUE_BODY_MARKER + '\n\n## Status\n\n').length, body.indexOf('\n\n## Problem\n\n'));
    let status: IssueStatusData | undefined;
    if (displayed !== 'Ready' && displayed !== 'Draft — parked; not ready to work.') {
      const match =
        /^- \*\*State:\*\* (Ready|Draft)\n- \*\*Last updated:\*\* (\S+) UTC\n- \*\*Next milestone:\*\* ([^\r\n]+)\n- \*\*Blockers:\*\* ([^\r\n]+)\n- \*\*Latest journal:\*\* ([^\r\n]+)$/u.exec(
          displayed,
        );
      if (!match)
        throw new IssueValidationError([
          hint('body.canonical', 'status', 'Restore the complete unambiguous status block.'),
        ]);
      status = requireIssueStatus(IssueStatus, {
        state: match[1],
        lastUpdated: match[2],
        nextMilestone: unescapeStatus(match[3]!),
        blockers: unescapeStatus(match[4]!),
        latestJournal: unescapeStatus(match[5]!),
      });
      if (status.state !== (result.issue.draft ? 'Draft' : 'Ready'))
        throw new IssueValidationError([
          hint('body.canonical', 'status', 'Status state must agree with the typed draft field.'),
        ]);
    }
    const footer = issueTrackingFooter(body);
    const canonical = footer ? body.slice(0, -footer.length) : body;
    const legacyFormatting = renderIssueBody(result.issue, status) !== canonical;
    if (
      (legacyFormatting && renderIssueBody(result.issue, status, true) !== canonical) ||
      result.issue.title !== metadata.title
    )
      throw new IssueValidationError([hint('body.canonical', 'body', REBUILD_HINT)]);
    return {
      issue: result.issue,
      legacy: false,
      ...(status === undefined ? {} : { status }),
      ...(legacyFormatting ? { legacyFormatting: true } : {}),
    };
  }
  const verification = section(body, ['verification', 'validation', 'tests']);
  const acText = section(body, ['acceptance criteria', 'acceptance']);
  const acceptanceCriteria = acText.split(/\n(?=\s*[-*+]\s+\[[ xX]\])/u).flatMap((block) => {
    const match = /^\s*[-*+]\s+\[[ xX]\]\s+([\s\S]+)/u.exec(block);
    if (!match) return [];
    const [behavior = '', verifiedBy = verification] = match[1]!.split(/\n\s*(?:Verified by:|Verified by)\s*/iu);
    return [{ behavior: behavior.trim(), verifiedBy: verifiedBy.trim() }];
  });
  const items = (s: string): string[] =>
    s
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*[-*+]\s+/u, '').trim())
      .filter(Boolean);
  const scope = section(body, ['scope', 'context']);
  const bug =
    metadata.issueType?.toLowerCase() === 'bug'
      ? {
          steps: items(section(body, ['steps', 'steps to reproduce'])),
          expected: section(body, ['expected', 'expected results']),
          actual: section(body, ['actual', 'actual results']),
          reproducibility: section(body, ['reproducibility']),
          environment: section(body, ['environment']),
        }
      : undefined;
  const converted = validateIssue(
    {
      ...metadata,
      problem: section(body, ['problem']),
      outcome: section(body, ['outcome']),
      acceptanceCriteria,
      outOfScope: items(section(body, ['out of scope', 'non-goals'])),
      openQuestions: items(section(body, ['open questions'])),
      context: { components: [], files: scope ? [scope] : [], evidence: verification ? [verification] : [] },
      ...(bug === undefined ? {} : { bug }),
      draft: /^draft\b/iu.test(section(body, ['status'])),
      legacyBody: body,
    },
    false,
  );
  if (!converted.issue) throw new IssueValidationError(converted.failures);
  return { issue: converted.issue, legacy: true };
}

const CODE_EXTENSIONS = /\.(?:ts|tsx|js|mjs|cjs|py|go|rs|java|kt|rb|sql|sh)$/iu;
const proseWords = (issue: DraftIssueData): number =>
  [issue.problem, issue.outcome, ...issue.acceptanceCriteria.map((ac) => ac.behavior)]
    .flatMap((text) => text.split(/\s+/u))
    .filter(Boolean).length;

export function issueWarnings(issue: DraftIssueData): IssueDiagnostic[] {
  const warnings: IssueDiagnostic[] = [];
  const warn = (code: string, field: string, message: string): void => {
    warnings.push(hint(code, field, message));
  };
  if (issue.acceptanceCriteria.length > 7)
    warn('many-criteria', 'acceptanceCriteria', 'Consider slicing more than seven criteria into smaller issues.');
  if (
    issue.builder === undefined &&
    !issue.acceptanceCriteria.some((ac) =>
      /\b(?:edge|failure|fail|error|invalid|reject|refus|empty|missing|interrupt|timeout|boundary)/iu.test(ac.behavior),
    )
  )
    warn('edge-case', 'acceptanceCriteria', 'Describe an edge or failure case.');
  if (
    issue.issueType?.toLowerCase() === 'bug' &&
    !issue.acceptanceCriteria.some((ac) => /regression/iu.test(ac.behavior + ' ' + ac.verifiedBy))
  )
    warn('bug.regression', 'acceptanceCriteria', 'Add a regression test criterion for the bug.');
  if (issue.builder === undefined && ![...issue.context.files, ...issue.context.components].some((item) => item.trim()))
    warn('context', 'context', 'Name relevant components or files.');
  if ((issue.fences ?? []).some((fence) => START_ORDER.test(fence)))
    warn(
      'fences.start-order',
      'fences',
      "A fence sets when work may start. Put each issue it waits on in blockedBy, or a date or event in defer; fences keep paths and 'Lands after' merge order.",
    );
  warnings.push(...readyWriteRules(issue));
  const owed = ownerOkOwed(issue);
  if (owed) warnings.push(owed);
  if (proseWords(issue) > 300)
    warn('body.length', 'body', `Consider cutting the problem, outcome and criteria to 300 words. ${SKILL_HINT}`);
  if (issue.draft || issue.epic) return warnings;
  if (isDesignTitle(issue.title)) {
    if (!issue.acceptanceCriteria.some((ac) => /#\d+\b/u.test(ac.behavior)))
      warn(
        'design.build-ticket',
        'acceptanceCriteria',
        "Name the build ticket in an acceptance criterion, e.g. 'Build ticket #<n> filed Ready'.",
      );
    return warnings;
  }
  if (issue.builder === undefined) {
    warn(
      'builder.unset',
      'builder',
      `Set builder, decisions, surface, proof and examples when next editing. ${SKILL_HINT}`,
    );
    return warnings;
  }
  if (issue.points !== undefined && issue.points > 5)
    warn('size.points', 'points', `Consider splitting an issue above 5 points. ${SKILL_HINT}`);
  const entries = issue.surface ?? [];
  if (new Set(entries.map((entry) => entry.path.trim())).size > 6)
    warn('size.surface', 'surface', `Consider splitting an issue that changes more than 6 paths. ${SKILL_HINT}`);
  if (issue.acceptanceCriteria.some((ac) => !ac.examples?.length))
    warn('examples.ac', 'acceptanceCriteria', `Give every criterion at least one example. ${SKILL_HINT}`);
  const unsigned = entries.filter(
    (entry) =>
      entry.change !== 'delete' &&
      CODE_EXTENSIONS.test(entry.path.trim()) &&
      !/\.test\.|\.spec\.|\/test/u.test(entry.path) &&
      !entry.signatures?.some((signature) => signature.trim()),
  );
  if (unsigned.length)
    warn(
      'surface.signature',
      'surface',
      `Add exact signatures for ${unsigned.map((entry) => entry.path).join(', ')}. ${SKILL_HINT}`,
    );
  if (!(issue.fences ?? []).some((item) => item.trim()))
    warn('fences', 'fences', `Name the nearby paths the builder must not touch. ${SKILL_HINT}`);
  if (!(issue.extends ?? []).some((item) => item.trim()))
    warn('extends', 'extends', `Name the design or owner this change extends; add no parallel path. ${SKILL_HINT}`);
  return warnings;
}

export function issueBodyDiff(before: string, after: string): string {
  return [
    '--- prior body',
    '+++ canonical body',
    ...before.split('\n').map((line) => '-' + line),
    ...after.split('\n').map((line) => '+' + line),
  ].join('\n');
}
