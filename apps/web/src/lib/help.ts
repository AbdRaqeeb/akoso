/**
 * Where the "Help" button goes for each dashboard page: its page in the docs
 * site (apps/docs), published to GitHub Pages. VITE_AKOSO_DOCS_URL points at
 * another copy, for example a local `bun run docs` on http://localhost:4700.
 */
const PUBLISHED_DOCS = 'https://abdraqeeb.github.io/akoso';
const BASE = (import.meta.env.VITE_AKOSO_DOCS_URL as string | undefined)?.replace(/\/+$/, '') || PUBLISHED_DOCS;

const PAGES: [RegExp, string][] = [
    [/^\/projects\/[^/]+\/issues\/[^/]+\/conflicts/, 'guide/needs-you#resolving-conflicts-in-the-dashboard'],
    [/^\/projects\/[^/]+/, 'pages/project'],
    [/^\/projects\/?$/, 'pages/projects'],
    [/^\/portfolios/, 'pages/portfolios'],
    [/^\/overview/, 'pages/overview'],
    [/^\/inbox/, 'pages/needs-you'],
    [/^\/approvals/, 'pages/approvals'],
    [/^\/goals/, 'pages/goals'],
    [/^\/routines/, 'pages/routines'],
    [/^\/org/, 'pages/organization'],
    [/^\/costs/, 'pages/costs'],
    [/^\/activity/, 'pages/activity'],
    [/^\/skills/, 'pages/skills'],
    [/^\/templates/, 'pages/templates'],
    [/^\/settings\/projects\//, 'pages/settings#project'],
    [/^\/settings\/(users|invites|api-keys)/, 'pages/settings#install'],
    [/^\/settings/, 'pages/settings'],
    [/^\/git/, 'pages/project#git'],
    [/^\/(login|setup|invite|reset)/, 'guide/users-and-access'],
    [/^\/$/, 'pages/board'],
];

/** The docs page for a dashboard path (and project tab, if any). */
export function helpUrl(pathname: string, tab?: string): string {
    let doc = PAGES.find(([re]) => re.test(pathname))?.[1] ?? 'pages/index';
    if (doc === 'pages/project' && tab && tab !== 'overview') doc = `pages/project#${tab}`;
    const [page, anchor] = doc.split('#');
    return `${BASE}/${page}${anchor ? `#${anchor}` : ''}`;
}
