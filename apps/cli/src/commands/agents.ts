/** `akoso agents`: list/show synced named agents and pause/resume/reassign/terminate them. */

import { parseArgs } from 'node:util';
import { type Agent, newAgentRepository, newAgentService } from '@akoso/core';
import { resolveProject, usageError, withDatabase } from '../context';
import { output } from '../output';

const USAGE = `usage:
  akoso agents [-p project] [--json]
  akoso agents show <name> [-p project] [--json]
  akoso agents pause <name> [-p project] [--json]
  akoso agents resume <name> [-p project] [--json]
  akoso agents reassign <name> <to> [-p project] [--json]
  akoso agents terminate <name> [-p project] [--json]`;

const ACTIONS = new Set(['show', 'pause', 'resume', 'reassign', 'terminate']);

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
        Object.keys(agent.mcp).length ? `mcp ${Object.keys(agent.mcp).join(',')}` : '',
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
        `  mcp          ${Object.keys(agent.mcp).length ? Object.keys(agent.mcp).join(', ') : '(none)'}`,
        `  last_wake    ${agent.lastWakeAt ?? '(never)'}`,
        `  source       ${origin(agent)}`,
        '',
        'Instructions:',
        agent.instructions.trim() || '  (none)',
    ];
    return lines;
}

export function agents(argv: string[]): number {
    const [first, ...rest] = argv;
    if (first === '--help' || first === '-h' || first === 'help') {
        output.log(USAGE);
        return 0;
    }
    const action = first && ACTIONS.has(first) ? first : 'list';
    const args = action === 'list' ? argv : rest;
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
        const service = newAgentService({ agents: newAgentRepository({ DB: db }), db });
        const ref = { name: project.project, path: project.repo };

        if (action === 'show') {
            const name = positionals[0];
            if (!name) throw usageError(USAGE);
            const agent = service.get(ref, name);
            if (!agent) throw usageError(`no agent ${name} in ${project.project}`, 1);
            output.log(values.json ? JSON.stringify(agent, null, 2) : showLines(agent).join('\n'));
            return 0;
        }
        if (action === 'pause' || action === 'resume') {
            const name = positionals[0];
            if (!name) throw usageError(USAGE);
            const agent =
                action === 'pause' ? service.pauseAgent(ref, name, 'cli') : service.resumeAgent(ref, name, 'cli');
            output.log(
                values.json
                    ? JSON.stringify(agent, null, 2)
                    : `${agent.paused ? 'Paused' : 'Resumed'} ${agent.name} in ${project.project}`
            );
            return 0;
        }
        if (action === 'reassign') {
            const [name, to] = positionals;
            if (!name || !to) throw usageError(USAGE);
            const result = service.reassignAgent(ref, name, to, 'cli');
            output.log(
                values.json
                    ? JSON.stringify(result, null, 2)
                    : `Reassigned ${result.count} open issue${result.count === 1 ? '' : 's'} from ${result.from} to ${result.to}${result.keys.length ? `: ${result.keys.join(', ')}` : ''}`
            );
            return 0;
        }
        if (action === 'terminate') {
            const name = positionals[0];
            if (!name) throw usageError(USAGE);
            const result = service.terminateAgent(ref, name, 'cli');
            output.log(
                values.json
                    ? JSON.stringify(result, null, 2)
                    : `Terminated ${result.agent.name} in ${project.project}: stopped ${result.stoppedRuns} run${result.stoppedRuns === 1 ? '' : 's'}; agent paused`
            );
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
