import type { SidebarsConfig } from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
    guide: [
        'intro',
        {
            type: 'category',
            label: 'Get started',
            collapsed: false,
            items: ['guide/install', 'guide/getting-started', 'guide/concepts'],
        },
        {
            type: 'category',
            label: 'Working with Akoso',
            collapsed: false,
            items: [
                'guide/tasks-and-runs',
                'guide/needs-you',
                'guide/autopilot',
                'guide/agents',
                'guide/goals-and-planning',
                'guide/users-and-access',
                'guide/moving-from-aroom',
            ],
        },
        {
            type: 'category',
            label: 'Dashboard pages',
            link: { type: 'doc', id: 'pages/index' },
            items: [
                'pages/board',
                'pages/overview',
                'pages/needs-you',
                'pages/approvals',
                'pages/goals',
                'pages/routines',
                'pages/organization',
                'pages/portfolios',
                'pages/costs',
                'pages/activity',
                'pages/skills',
                'pages/templates',
                'pages/projects',
                'pages/project',
                'pages/settings',
                'pages/search-and-phone',
            ],
        },
        {
            type: 'category',
            label: 'Run it',
            collapsed: false,
            items: ['operate/runbook', 'operate/troubleshooting', 'operate/configuration', 'operate/cli'],
        },
    ],
};

export default sidebars;
