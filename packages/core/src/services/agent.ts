/**
 * Named agents service: merges `.akoso/agents/*.md` files with the legacy
 * `agents` config (files take precedence) and syncs the result into the
 * `agents` table. Paused flags survive syncs.
 */

import { loadProject, readAgentFiles } from '@akoso/config';
import { appError } from '@akoso/shared';
import type { Agent, AgentProject, AgentRepository, AgentService, AgentSyncInput } from '../types/agent';

export interface AgentServiceInput {
    agents: AgentRepository;
}

export function newAgentService(input: AgentServiceInput): AgentService {
    const repo = input.agents;

    function definitions(project: AgentProject): AgentSyncInput[] {
        const files = readAgentFiles(project.path);
        const config = loadProject(project.path);
        const rows: AgentSyncInput[] = [];
        for (const file of files) {
            rows.push({
                name: file.name,
                role: file.role,
                runner: file.runner,
                model: file.model,
                skills: file.skills,
                manager: file.manager,
                timeoutMin: file.timeout_min,
                heartbeatMin: file.heartbeat_min,
                wakeTriggers: file.wake_triggers,
                instructions: file.instructions,
                source: 'file',
            });
        }
        const fileNames = new Set(files.map((file) => file.name));
        const fileRoles = new Set(files.map((file) => file.role));
        for (const [role, spec] of Object.entries(config.agents)) {
            if (fileRoles.has(role) || fileNames.has(role)) continue;
            rows.push({
                name: role,
                role,
                runner: spec.runner,
                model: spec.model,
                skills: [],
                manager: null,
                timeoutMin: spec.timeout_min,
                heartbeatMin: 0,
                wakeTriggers: [],
                instructions: '',
                source: 'config',
            });
        }
        return rows;
    }

    function sync(project: AgentProject): Agent[] {
        return repo.sync(project.name, definitions(project));
    }

    function list(project: AgentProject): Agent[] {
        return sync(project);
    }

    function get(project: AgentProject, name: string): Agent | null {
        sync(project);
        return repo.get(project.name, name);
    }

    function forRole(project: AgentProject, role: string): Agent | undefined {
        const all = sync(project);
        const matches = all.filter((agent) => agent.role === role);
        const named = matches.find((agent) => agent.name === role);
        if (named) return named;
        const fromFile = matches.find((agent) => agent.source === 'file');
        return fromFile ?? matches[0];
    }

    function setPaused(project: AgentProject, name: string, paused: boolean): Agent {
        sync(project);
        const updated = repo.setPaused(project.name, name, paused);
        if (!updated) throw appError('agent/not-found', `no agent ${name} in ${project.name}`);
        return updated;
    }

    return { sync, list, get, forRole, setPaused };
}
