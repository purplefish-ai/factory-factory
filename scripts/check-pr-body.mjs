import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Checks a pull request body against `.github/pull_request_template.md`: every
// template heading is present, the sandbox section begins with `Driven:` or
// `Does not apply:`, and the knowledge section is not empty. It has no
// dependencies, so the workflow runs it without installing the workspace.

const templatePath = '.github/pull_request_template.md';
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fence = /^\s{0,3}(```|~~~)/;
const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const drivenPrefixes = ['Driven:', 'Does not apply:'];

function normalize(text) {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Splits Markdown into its headings and the text under each, ignoring headings in code fences. */
export function parseSections(markdown) {
  const withoutComments = markdown.replace(/<!--[\s\S]*?-->/g, '');
  const sections = [];
  let current = null;
  let fenced = false;
  for (const line of withoutComments.split(/\r?\n/)) {
    if (fence.test(line)) {
      fenced = !fenced;
    }
    const match = fenced ? null : heading.exec(line);
    if (match?.[1]) {
      current = { title: match[1], lines: [] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return sections.map((section) => ({
    title: section.title,
    content: section.lines.join('\n').trim(),
  }));
}

/** The headings a body must carry, read from the template so the two cannot drift. */
export function readTemplateHeadings(root = repositoryRoot) {
  return parseSections(readFileSync(resolve(root, templatePath), 'utf8')).map(
    (section) => section.title
  );
}

/** Returns one message per broken rule, each naming the fix; empty when the body complies. */
export function checkPullRequestBody(body, templateHeadings) {
  const drivenHeading = templateHeadings.find((title) => /driven/i.test(title));
  const knowledgeHeading = templateHeadings.find((title) => /knowledge/i.test(title));
  if (!(drivenHeading && knowledgeHeading)) {
    throw new Error(
      `${templatePath} no longer has a "Driven" or "Knowledge" heading; update scripts/check-pr-body.mjs to match it.`
    );
  }
  if (!body?.trim()) {
    return [
      `The pull request body is empty. Fill in ${templatePath}: ${templateHeadings
        .map((title) => `"## ${title}"`)
        .join(', ')}.`,
    ];
  }

  const sections = parseSections(body);
  const find = (title) => sections.find((section) => normalize(section.title) === normalize(title));
  const errors = [];
  for (const title of templateHeadings) {
    if (!find(title)) {
      errors.push(`Missing heading "## ${title}". Add it as ${templatePath} lays it out.`);
    }
  }

  const driven = find(drivenHeading);
  if (driven && !drivenPrefixes.some((prefix) => driven.content.startsWith(prefix))) {
    errors.push(
      `"## ${drivenHeading}" must begin with "Driven:" and what you did and saw in \`pnpm dev:sandbox\`, or with "Does not apply:" and the reason.`
    );
  }

  const knowledge = find(knowledgeHeading);
  if (knowledge?.content === '') {
    errors.push(
      `"## ${knowledgeHeading}" is empty. List the tests, guide or decision record updated, with the path for each, or write "None" and say why.`
    );
  }
  return errors;
}

function main() {
  const errors = checkPullRequestBody(process.env.PR_BODY ?? '', readTemplateHeadings());
  if (errors.length === 0) {
    console.log(`The pull request body follows ${templatePath}.`);
    return;
  }
  for (const error of errors) {
    console.error(`::error title=Pull request body::${error}`);
  }
  console.error('Edit the pull request description; this check runs again on every edit.');
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
