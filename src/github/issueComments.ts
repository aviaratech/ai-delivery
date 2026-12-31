import { DeliveryError } from '../errors.js';
import type { DeliveryContext } from '../issue.js';

/** The matching comments among an issue's newest 1,900 or more, read oldest first; all of a shorter history. */
export async function findRecentIssueComments(
  context: DeliveryContext,
  issueNumber: number,
  matches: (comment: { body?: string; user: { login: string } | null }) => boolean,
  knownCount?: number,
) {
  const issue = { ...context.repo, issue_number: issueNumber };
  const count = knownCount ?? (await context.clients.rest.issues.get(issue)).data.comments;
  const first = Math.max(1, Math.ceil(count / 100) - 19);
  const found = [];
  for (let page = first; page <= first + 20; page += 1) {
    const batch = (await context.clients.rest.issues.listComments({ ...issue, page, per_page: 100 })).data;
    found.push(...batch.filter(matches));
    if (batch.length < 100) return found;
  }
  throw new DeliveryError('Issue comment history exceeds the bounded readback window.');
}
