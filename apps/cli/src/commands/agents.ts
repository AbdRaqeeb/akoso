/** `akoso agents`: list synced project agents and show one agent's details and instructions. */

import { parseArgs } from 'node:util';
import { type Agent, newAgentRepository, newAgentService } from '@akoso/core';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `usage:
  akoso agents [-p project] [--json]
  akoso agents show <name> [-p project] [--json]`;

function origin(agent: Agent): string {
    return agent.source === 'file' ? `.akoso/agents/${agent.name}.md` : 'config.json';
}

function summary(agent: Agent): string {
    const bits = [
        agent.name.padEnd(16),
        agent.role.padEnd(10),
        `${agent.runner}${agent.model ? `:${agent.model}` : ''}`.padEnd(20),
        `${agent.timeoutMin}m`.padEnd(6),
        agent.paused ? 'paused' : 'active',
        agent.manager ? `manager ${agent.manager}` : '',
        agent.skills.length ? `skills ${agent.skills.join(', ')}` : '',
        agent.heartbeatMin > 0 ? `heartbeat ${agent.heartbeatMin}m` : '',
        agent.wakeTriggers.length ? `wake_on ${agent.wakeTriggers.join(',')}` : '',
        `(${origin(agent)})`,
    ];
    return bits.filter(Boolean).join('  ');
}

function showLines(agent: Agent): string[] {
    const lines = [
        `${agent.name}`,
        `  role         ${agent.role}`,
        `  runner       ${agent.runner}`,
        `  model        ${agent.model || '(default)'}`,
        `  timeout_min  ${agent.timeoutMin}`,
        `  paused       ${agent.paused ? 'yes' : 'no'}`,
        `  manager      ${agent.manager ?? '(none)'}`,
        `  skills       ${agent.skills.length ? agent.skills.join(', ') : '(none)'}`,
        `  heartbeat    ${agent.heartbeatMin > 0 ? `every ${agent.heartbeatMin} min` : '(off)'}`,
        `  wake_on      ${agent.wakeTriggers.length ? agent.wakeTriggers.join(', ') : '(none)'}`,
        `  last_wake    ${agent.lastWakeAt ?? '(never)'}`,
        `  source       ${origin(agent)}`,
        '',
        'Instructions:',
        agent.instructions.trim() || '  (none)',
    ];
    return lines;
}

export function agents(argv: string[]): number {
    const [sub, ...rest] = argv;
    if (sub === '--help' || sub === '-h' || sub === 'help') {
        output.log(USAGE);
        return 0;
    }
    const showing = sub === 'show';
    if (showing && !rest.length) throw usageError(USAGE);
    const args = showing ? rest : argv;
    const { values, positionals } = parseArgs({
        args,
        options: {
            project: { type: 'string', short: 'p' },
            json: { type: 'boolean' },
        },
        allowPositionals: true,
    });
    return withDatabase((db) => {
        const project = resolveProject(db, values.project);
        const service = newAgentService({ agents: newAgentRepository({ DB: db }) });
        const ref = { name: project.project, path: project.repo };
        if (showing) {
            const name = positionals[0];
            if (!name) throw usageError(USAGE);
            const agent = service.get(ref, name);
            if (!agent) throw usageError(`no agent ${name} in ${project.project}`, 1);
            output.log(values.json ? JSON.stringify(agent, null, 2) : showLines(agent).join('\n'));
            return 0;
        }
        const list = service.list(ref);
        if (values.json) {
            output.log(JSON.stringify(list, null, 2));
            return 0;
        }
        if (!list.length) {
            output.log(`No agents in ${project.project}. Add .akoso/agents/<name>.md.`);
            return 0;
        }
        for (const agent of list) output.log(summary(agent));
        return 0;
    });
}
