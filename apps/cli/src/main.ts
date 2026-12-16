#!/usr/bin/env bun
import { output } from './output';
/**
 * The `akoso` command. Each command lives in src/commands/; add new ones
 * to COMMANDS. See docs/PORTING.md for what is still to come from aroom.
 */

import { previewLauncherMain } from '@akoso/core';
import { isAppError, setProcessTitle } from '@akoso/shared';
import pkg from '../../../package.json';
import { access } from './commands/access';
import { adapters } from './commands/adapters';
import { agent } from './commands/agent';
import { agents } from './commands/agents';
import { approvals, approve, reject, revise } from './commands/approvals';
import { budget } from './commands/budget';
import { comment } from './commands/comment';
import { config } from './commands/config';
import { costs } from './commands/costs';
import { doctor } from './commands/doctor';
import { goal } from './commands/goal';
import { importCommand } from './commands/import';
import { install, uninstall } from './commands/install';
import { issue } from './commands/issue';
import { key } from './commands/keys';
import { backup, prune, restore } from './commands/maintenance';
import { mcp } from './commands/mcp';
import { plan } from './commands/plan';
import { portfolio } from './commands/portfolio';
import { add, init, projects, remove, rename, track } from './commands/projects';
import { routine } from './commands/routine';
import { clean, merge, run, runs } from './commands/run';
import { secret } from './commands/secret';
import { skills } from './commands/skills';
import { pause, start, supervise, verify } from './commands/supervise';
import { sync } from './commands/sync';
import { template } from './commands/template';
import { token, ui } from './commands/ui';
import { user } from './commands/users';
import { usageExitCode } from './context';

type Command = { run: (argv: string[]) => number | Promise<number>; help: string };

const COMMANDS: Record<string, Command> = {
    init: { run: init, help: 'init [path] [--name N]     Detect, write .akoso/config.json, register' },
    add: { run: add, help: 'add <path> [--name N]       Register a repo that already has a config' },
    track: { run: track, help: 'track <path> [--name N]     Register read-only (no .akoso writes)' },
    remove: { run: remove, help: 'remove <project>            Unregister (the repo is untouched)' },
    rename: { run: rename, help: 'rename <project> <new>      Rename a project, keeping its issues and runs' },
    projects: { run: projects, help: 'projects [--json]           List registered projects' },
    config: { run: config, help: 'config <project> [key] [v]  Show, read or set a config key' },
    sync: { run: sync, help: 'sync [project] [--all]      Import tasks from PLAN.md / files / GitHub into issues' },
    import: {
        run: importCommand,
        help: 'import aroom [--from P]     Import an Agent Room registry, tasks, blocked and last runs',
    },
    issue: { run: issue, help: 'issue <command>             Create, list, edit, close, comment on issues' },
    goal: { run: goal, help: 'goal new|list|show|link      Mission and project goals with issue progress' },
    routine: {
        run: routine,
        help: 'routine new|list|show|edit|enable|disable|remove|trigger  Scheduled and webhook issue templates',
    },
    plan: { run: plan, help: 'plan <goal> [-p project]     Run the lead read-only and draft a plan for a goal' },
    portfolio: {
        run: portfolio,
        help: 'portfolio list|new|show|add-project|remove-project  Portfolios, their mission, budget and projects',
    },
    comment: {
        run: comment,
        help: 'comment KEY "text"           Post a human reply on a task thread (resumes a waiting run)',
    },
    ui: { run: ui, help: 'ui [--host H] [--port P]    Serve the dashboard and board (default 127.0.0.1:4500)' },
    token: { run: token, help: 'token [--new | --clear]     Show, rotate or remove the dashboard sign-in token' },
    user: {
        run: user,
        help: 'user <add|list|remove|reset-password>  Invite, list, remove or reset dashboard users',
    },
    access: {
        run: access,
        help: 'access <project> | grant | revoke    List or change project members and roles',
    },
    key: { run: key, help: 'key <new|list|revoke>       Create, list or revoke API keys' },
    run: { run, help: 'run [task] [--mock] [--merge] Build, check, verify a task (the next ready one if omitted)' },
    verify: { run: verify, help: 'verify <task> [-p project]  Verify a built run and mark it passed or fixing' },
    start: { run: start, help: 'start <project>             Turn autopilot on for a project' },
    pause: { run: pause, help: 'pause <project>             Turn autopilot off for a project' },
    supervise: {
        run: supervise,
        help: 'supervise [--once]          Run the scheduler supervisor in the foreground',
    },
    merge: {
        run: merge,
        help: 'merge <task>                Squash-merge a passed task, mark it done, push if enabled',
    },
    clean: { run: clean, help: 'clean <task>                Remove the task worktree and branch; back to To do' },
    runs: { run: runs, help: 'runs [-p P] [--all]         Recent runs' },
    prune: { run: prune, help: 'prune [--dry-run] [--json]  Delete old run folders and VACUUM the database' },
    backup: { run: backup, help: 'backup [path]               Write a consistent DB + config backup archive' },
    restore: { run: restore, help: 'restore <file>              Restore a backup archive (services must be stopped)' },
    agent: {
        run: agent,
        help: 'agent <runner> "prompt" | agent issue|comment|block|ask  Run an agent or its tools',
    },
    mcp: { run: mcp, help: 'mcp                         Run the MCP stdio server for agent tools' },
    agents: {
        run: agents,
        help: 'agents [-p P] | show|pause|resume|reassign|terminate ...  Manage named agents',
    },
    skills: {
        run: skills,
        help: 'skills list|add <path|git url>|remove  Manage shared SKILL.md folders',
    },
    secret: {
        run: secret,
        help: 'secret set|list|remove           Per-project secrets (values read from stdin)',
    },
    template: {
        run: template,
        help: 'template export|import            Export or import a team template (never secrets)',
    },
    approvals: { run: approvals, help: 'approvals [--all] [--json]   List pending approvals' },
    approve: { run: approve, help: 'approve <id> [--note TEXT]  Approve a pending request' },
    reject: { run: reject, help: 'reject <id> [--note TEXT]   Reject a pending request' },
    revise: { run: revise, help: 'revise <id> --note TEXT      Request changes from the requester' },
    costs: {
        run: costs,
        help: 'costs [-p P] [--by agent|issue|project|model|month] [--from DATE] [--to DATE] [--json]  Cost totals',
    },
    budget: {
        run: budget,
        help: 'budget set|list|remove          Monthly USD caps for agents, projects and portfolios',
    },
    adapters: { run: adapters, help: 'adapters                    List runners and task sources' },
    doctor: { run: doctor, help: 'doctor                      Check database, git, bash, runners, projects' },
    install: { run: install, help: 'install [--service]         Put akoso on PATH and set up services' },
    uninstall: { run: uninstall, help: 'uninstall                   Remove the launcher and services' },
};

const HELP = `Akoso ${pkg.version}: a coordinator for teams of coding agents

Usage: akoso <command> [options]

${Object.values(COMMANDS)
    .map((c) => `  ${c.help}`)
    .join('\n')}
  --version, version          Print the version
`;

export async function main(argv: string[]): Promise<number> {
    const [command, ...rest] = argv;
    if (command === '--version' || command === '-v' || command === 'version') {
        output.log(`akoso ${pkg.version}`);
        return 0;
    }
    if (!command || command === 'help' || command === '--help' || command === '-h') {
        output.log(HELP);
        return 0;
    }
    // Internal detached launcher for live previews in the compiled binary; not a user command.
    if (command === '_preview-launch') return previewLauncherMain();
    const entry = COMMANDS[command];
    if (!entry) {
        output.error(`unknown command: ${command}\n\n${HELP}`);
        return 2;
    }
    setProcessTitle(command);
    try {
        return await entry.run(rest);
    } catch (error) {
        if (isAppError(error, 'cli/usage')) {
            output.error(error.message);
            return usageExitCode(error);
        }
        if (isAppError(error)) {
            output.error(error.message);
            return 1;
        }
        if (error instanceof Error && error.name === 'TypeError' && 'code' in error) {
            output.error(error.message);
            return 1;
        }
        throw error;
    }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
