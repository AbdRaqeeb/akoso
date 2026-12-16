/**
 * Take the docs screenshots from a running demo dashboard.
 *
 *   apps/docs/scripts/seed-demo.sh /tmp/akoso-demo
 *   source /tmp/akoso-demo/env.sh && akoso_demo ui --port 4600 &
 *   bun apps/docs/scripts/screenshots.ts            # AKOSO_DEMO_URL defaults to http://127.0.0.1:4600
 *
 * Uses the Chrome already installed on this machine (playwright-core downloads no browser).
 * Set CHROME_PATH to use another Chromium build.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';

const BASE = process.env.AKOSO_DEMO_URL ?? 'http://127.0.0.1:4600';
const OUT = join(import.meta.dir, '..', 'static', 'img', 'screens');

interface Shot {
    name: string;
    path: string;
    /** Optional step after the page settles, before the picture. */
    act?: (page: Page) => Promise<void>;
    mobile?: boolean;
}

const SHOTS: Shot[] = [
    { name: 'board', path: '/' },
    { name: 'board-card', path: '/?project=acme-shop&issue=M1.4' },
    { name: 'board-question', path: '/?project=acme-shop&issue=T-1' },
    { name: 'overview', path: '/overview' },
    { name: 'inbox', path: '/inbox' },
    { name: 'approvals', path: '/approvals' },
    { name: 'goals', path: '/goals' },
    { name: 'routines', path: '/routines' },
    { name: 'org', path: '/org' },
    { name: 'portfolios', path: '/portfolios' },
    { name: 'portfolio', path: '/portfolios/acme' },
    { name: 'costs', path: '/costs' },
    { name: 'activity', path: '/activity' },
    { name: 'skills', path: '/skills' },
    { name: 'templates', path: '/templates' },
    { name: 'projects', path: '/projects' },
    { name: 'project-overview', path: '/projects/acme-shop' },
    { name: 'project-chat', path: '/projects/acme-shop?tab=chat' },
    { name: 'project-runs', path: '/projects/acme-shop?tab=runs' },
    { name: 'project-git', path: '/projects/acme-shop?tab=git' },
    { name: 'project-agents', path: '/projects/acme-shop?tab=agents' },
    { name: 'project-members', path: '/projects/acme-shop?tab=members' },
    { name: 'project-settings', path: '/projects/acme-shop?tab=settings' },
    { name: 'settings', path: '/settings' },
    {
        name: 'search',
        path: '/',
        act: async (page) => {
            await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
            await page.keyboard.type('cart', { delay: 40 });
            await page.waitForTimeout(600);
        },
    },
    { name: 'mobile-board', path: '/', mobile: true },
    { name: 'mobile-inbox', path: '/inbox', mobile: true },
];

async function shoot(browser: Browser, shot: Shot): Promise<void> {
    const context = await browser.newContext(
        shot.mobile
            ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
            : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }
    );
    // Light theme for the docs, whatever the machine prefers.
    await context.addInitScript(() => localStorage.setItem('akoso-theme', 'light'));
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(BASE + shot.path, { waitUntil: 'networkidle' });
    await page.waitForTimeout(800); // let live data and transitions settle
    if (shot.act) await shot.act(page);
    await page.screenshot({ path: join(OUT, `${shot.name}.png`) });
    await context.close();
    process.stdout.write(`${shot.name}\n`);
}

mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);
const browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }
);
try {
    for (const shot of SHOTS) if (!only.length || only.includes(shot.name)) await shoot(browser, shot);
} finally {
    await browser.close();
}
