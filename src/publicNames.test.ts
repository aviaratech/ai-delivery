import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

// This public repo names no person and no private aviaratech repo (ai-delivery#442). The forbidden tokens live only
// here, and are built from pieces so this file does not name them itself. Short refs (`ai#1`, `om#1`) and the
// allowed names (aviaratech/ai-delivery, aviaratech/ai-plugin-tools, AviaraTech) stay.
const org = 'aviaratech';
const person = ['Pa', 'ul'].join('');
const surname = ['Savig', 'nano'].join('');
const FORBIDDEN = [
  new RegExp(`${org}/ai(?![-\\w])`),
  new RegExp(['operating', 'model'].join('-')),
  new RegExp(person),
  new RegExp(surname),
];
const SKIPPED = new Set(['package-lock.json', 'src/publicNames.test.ts']);

/** `file:line: token` for each forbidden token in `text`. */
function scan(file: string, text: string): string[] {
  return text.split('\n').flatMap((line, index) =>
    FORBIDDEN.flatMap((token) => {
      const hit = token.exec(line);
      return hit ? [`${file}:${index + 1}: ${hit[0]}`] : [];
    }),
  );
}

test('no tracked text names a person or a private aviaratech repo', (context) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  let files: string[];
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
    if (realpathSync(top) !== realpathSync(root)) throw new Error('package root is not the checkout root');
    files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch {
    context.skip('not a git checkout');
    return;
  }
  const hits = files
    .filter((file) => !SKIPPED.has(file))
    .flatMap((file) => {
      const bytes = readFileSync(join(root, file));
      return bytes.includes(0) ? [] : scan(file, bytes.toString('utf8'));
    });
  assert.deepEqual(hits, []);
});

test('the matcher separates our private repo, and people, from the allowed names', () => {
  const allowed = `${org}/ai-delivery#233, ${org}/ai-plugin-tools, @${org}/ai-delivery, AviaraTech, ai#3780, om#36`;
  assert.deepEqual(scan('a.md', allowed), []);
  for (const sample of [
    `${org}/ai#3780`,
    `${org}/ai/issues/1`,
    `${['operating', 'model'].join('-')}#36`,
    person + surname,
  ])
    assert.ok(scan('a.md', sample).length > 0, sample);
  assert.equal(scan('a.md', person + surname).length, 2);
  assert.deepEqual(scan('src/pr.ts', `// ok\n// (${person}, Dec 4)`), [`src/pr.ts:2: ${person}`]);
});
