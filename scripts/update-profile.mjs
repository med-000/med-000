import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const query = `query($endCursor: String) {
  user(login: "med-000") {
    createdAt
    followers { totalCount }
    repositoriesContributedTo(privacy: PUBLIC, includeUserRepositories: false) { totalCount }
    repositories(first: 50, after: $endCursor, privacy: PUBLIC, ownerAffiliations: OWNER) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name isFork stargazerCount forkCount
        languages(first: 100, orderBy: {field: SIZE, direction: DESC}) {
          totalSize
          edges { size node { name } }
        }
      }
    }
    contributionsCollection {
      totalIssueContributions totalPullRequestContributions
      totalPullRequestReviewContributions restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { contributionCount } }
      }
    }
  }
}`;

const pages = JSON.parse(execFileSync('gh', [
  'api', 'graphql', '--paginate', '--slurp', '-f', 'query=' + query,
], { encoding: 'utf8' }));
const user = pages[0].data.user;
const repos = pages.flatMap(page => page.data.user.repositories.nodes);
const activity = user.contributionsCollection;
const calendar = activity.contributionCalendar;

// Search all dates on default branches. Only counts leave gh, never search hits.
function commitCount(visibility) {
  const count = execFileSync('gh', [
    'api', '--method', 'GET', 'search/commits',
    '-f', 'q=author:med-000 is:' + visibility, '-F', 'per_page=1',
    '--jq', 'select(.incomplete_results == false) | .total_count',
  ], { encoding: 'utf8' }).trim();
  if (!/^\d+$/.test(count)) throw new Error('Incomplete commit search');
  return Number(count);
}

// A repository's GITHUB_TOKEN cannot see the owner's other private repos.
// Reject a missing snapshot instead of silently replacing the total with public commits.
function privateCommitCount() {
  if (!process.env.GITHUB_ACTIONS) return commitCount('private');
  const count = process.env.PRIVATE_COMMIT_COUNT;
  if (!/^\d+$/.test(count)) throw new Error('Missing private commit count');
  return Number(count);
}

function uptime(createdAt) {
  const start = new Date(createdAt);
  const now = new Date();
  let months = (now.getUTCFullYear() - start.getUTCFullYear()) * 12
    + now.getUTCMonth() - start.getUTCMonth();
  if (now.getUTCDate() < start.getUTCDate()) months--;
  start.setUTCMonth(start.getUTCMonth() + months);
  start.setUTCHours(0, 0, 0, 0);
  const days = Math.floor((now - start) / 86400000);
  return [Math.floor(months / 12), months % 12, days].map((n, i) =>
    n + ' ' + ['year', 'month', 'day'][i] + (n === 1 ? '' : 's')).join(', ');
}

const bytes = new Map();
let total = 0;
for (const repo of repos) {
  if (repo.isFork) continue;
  total += repo.languages.totalSize;
  for (const { node, size } of repo.languages.edges) {
    bytes.set(node.name, (bytes.get(node.name) ?? 0) + size);
  }
}
const languages = [...bytes].sort((a, b) => b[1] - a[1]).slice(0, 3)
  .map(([name, size]) => name + ' ' + Math.round(size * 100 / total) + '%').join(', ');
const top = repos.filter(repo => !repo.isFork)
  .sort((a, b) => b.stargazerCount - a.stargazerCount || a.name.localeCompare(b.name))[0];

const weeks = calendar.weeks.map(week =>
  week.contributionDays.reduce((sum, day) => sum + day.contributionCount, 0));
const peak = Math.max(1, ...weeks);
// Keep quieter weeks legible even when one week has a large spike.
const bars = weeks.map(count => ' ▁▂▃▄▅▆▇█'[Math.ceil(8 * Math.sqrt(count / peak))]).join('');

const stats = {
  Uptime: uptime(user.createdAt),
  Languages: languages || '—',
  Repos: repos.length,
  Stars: repos.reduce((sum, repo) => sum + repo.stargazerCount, 0),
  Forks: repos.reduce((sum, repo) => sum + repo.forkCount, 0),
  Followers: user.followers.totalCount,
  Commits: commitCount('public') + privateCommitCount(),
  Contributed: user.repositoriesContributedTo.totalCount,
  PRs: activity.totalPullRequestContributions,
  Issues: activity.totalIssueContributions,
  'Top repo': top ? top.name + ' (' + top.stargazerCount + ' ★)' : '—',
  Contributions: calendar.totalContributions,
  Reviews: activity.totalPullRequestReviewContributions,
  Private: activity.restrictedContributionsCount,
};

// Preserve the original artwork, typography and fixed-width columns.
function render(svg) {
  const missing = new Set(Object.keys(stats));
  const fields = /(\. ([\w ]+): <\/tspan><tspan fill="#484f58">)(\.*)(<\/tspan><tspan fill="#\w+"> )([^<]*)/g;
  svg = svg.replace(fields, (match, prefix, label, dots, middle, old) => {
    if (!missing.delete(label)) return match;
    const width = dots.length + old.replace(/&(?:amp|lt);/g, '_').length;
    let value = stats[label].toLocaleString('en-US');
    if (value.length > width) value = value.slice(0, width - 1) + '…';
    const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    return prefix + '.'.repeat(width - value.length) + middle + escaped;
  });
  const graph = /(<tspan fill="#39d353">  )[^<]*/;
  if (missing.size || !graph.test(svg) || !weeks.length) {
    throw new Error('Incomplete profile data or SVG layout mismatch: ' + [...missing]);
  }
  return svg.replace(graph, '$1' + bars);
}

const files = ['assets/dark_mode.svg', 'assets/profile-terminal.svg'];
const outputs = files.map(file => render(readFileSync(file, 'utf8')));
files.forEach((file, i) => writeFileSync(file, outputs[i]));
