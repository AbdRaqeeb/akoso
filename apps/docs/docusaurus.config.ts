import type * as Preset from '@docusaurus/preset-classic';
import type { Config } from '@docusaurus/types';
import { themes as prismThemes } from 'prism-react-renderer';

/** GitHub Pages serves the site at https://abdraqeeb.github.io/akoso/ (set by .github/workflows/docs.yml). */
const baseUrl = process.env.DOCS_BASE_URL ?? '/';

const config: Config = {
    title: 'Akoso',
    tagline: 'A coordinator for teams of coding agents across your git repos',
    favicon: 'img/favicon.ico',
    url: process.env.DOCS_URL ?? 'http://localhost:4700',
    baseUrl,
    // GitHub Pages serves pages/settings.html at /pages/settings without a redirect.
    trailingSlash: false,
    onBrokenLinks: 'throw',
    markdown: { format: 'detect', hooks: { onBrokenMarkdownLinks: 'throw' } },
    i18n: { defaultLocale: 'en', locales: ['en'] },
    presets: [
        [
            'classic',
            {
                docs: {
                    routeBasePath: '/',
                    sidebarPath: './sidebars.ts',
                    editUrl: 'https://github.com/AbdRaqeeb/akoso/edit/main/apps/docs/',
                },
                blog: false,
                theme: { customCss: './src/css/custom.css' },
            } satisfies Preset.Options,
        ],
    ],
    plugins: [
        [
            // The design docs in the repo's top-level docs/ folder, served as-is (plain Markdown).
            '@docusaurus/plugin-content-docs',
            {
                id: 'design',
                path: '../../docs',
                routeBasePath: 'design',
                include: ['ARCHITECTURE.md', 'PORTING.md', 'ROADMAP.md', 'CLOUD.md'],
                sidebarPath: './sidebars-design.ts',
            },
        ],
    ],
    headTags: [
        { tagName: 'link', attributes: { rel: 'apple-touch-icon', href: `${baseUrl}img/apple-touch-icon.png` } },
    ],
    themeConfig: {
        image: 'img/akoso-logo.png',
        colorMode: { respectPrefersColorScheme: true },
        navbar: {
            title: 'Akoso',
            logo: { alt: 'Akoso', src: 'img/akoso-mark.png' },
            items: [
                { type: 'docSidebar', sidebarId: 'guide', position: 'left', label: 'Guide' },
                { type: 'doc', docId: 'pages/index', position: 'left', label: 'Dashboard' },
                { type: 'doc', docId: 'operate/runbook', position: 'left', label: 'Runbook' },
                { type: 'doc', docId: 'operate/cli', position: 'left', label: 'CLI' },
                { to: '/design/ARCHITECTURE', label: 'Design', position: 'left', activeBaseRegex: '/design/' },
                { href: 'https://github.com/AbdRaqeeb/akoso', label: 'GitHub', position: 'right' },
            ],
        },
        footer: {
            style: 'light',
            copyright: 'Akoso (from Yoruba: management, control).',
        },
        prism: { theme: prismThemes.github, darkTheme: prismThemes.dracula, additionalLanguages: ['bash', 'json'] },
    } satisfies Preset.ThemeConfig,
};

export default config;
