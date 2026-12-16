import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Database, openDb } from '@akoso/db';
import { isAppError, nowIso } from '@akoso/shared';
import {
    type GoalNode,
    type GoalService,
    type IssueService,
    newGoalServiceFromDb,
    newIssueServiceFromDb,
} from '../src';

let dir: string;
let db: Database;
let goals: GoalService;
let issues: IssueService;

function project(name: string): void {
    const now = nowIso();
    db.run('INSERT INTO projects (name, path, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        name,
        `/${name}`,
        now,
        now,
    ]);
}

function find(nodes: GoalNode[], id: number): GoalNode | null {
    for (const node of nodes) {
        if (node.id === id) return node;
        const hit = find(node.children, id);
        if (hit) return hit;
    }
    return null;
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'akoso-goals-'));
    db = openDb(join(dir, 'test.db'));
    project('p');
    project('q');
    goals = newGoalServiceFromDb({ DB: db });
    issues = newIssueServiceFromDb({ DB: db });
});
afterEach(() => {
    db.close(true);
    rmSync(dir, { recursive: true, force: true });
});

describe('goals service', () => {
    test('mission is project-less and unique; project goals hang under it or a parent of the same project', () => {
        const mission = goals.create({ title: 'Ship v1', body: 'Make the product reliable' });
        expect(mission).toMatchObject({ project: null, parentId: null, status: 'active', ownerAgent: null });
        expect(() => goals.create({ title: 'Another mission' })).toThrow('mission already exists');

        const api = goals.create({ project: 'p', title: 'Public API', ownerAgent: 'builder' });
        expect(api).toMatchObject({ project: 'p', parentId: mission.id, ownerAgent: 'builder' });
        const auth = goals.create({ project: 'p', title: 'Auth', parentId: api.id });
        expect(auth.parentId).toBe(api.id);
        const other = goals.create({ project: 'q', title: 'Other project goal' });

        expect(() => goals.create({ project: 'p', title: 'Wrong parent', parentId: other.id })).toThrow('belongs to q');
        expect(() => goals.create({ project: 'p', title: 'Bad parent', parentId: 999 })).toThrow('does not exist');
        expect(() => goals.create({ title: 'Mission child', parentId: api.id })).toThrow('cannot have a parent');
        expect(() => goals.create({ title: '   ' })).toThrow('needs a title');

        expect(() => goals.update(api.id, { parentId: auth.id })).toThrow('loop');
        expect(() => goals.update(api.id, { parentId: api.id })).toThrow('own parent');
        expect(() => goals.update(mission.id, { parentId: api.id })).toThrow('cannot have a parent');

        const edited = goals.update(api.id, { title: 'Public API v2', status: 'done', ownerAgent: null });
        expect(edited).toMatchObject({ title: 'Public API v2', status: 'done', ownerAgent: null });
        expect(() => goals.update(api.id, { status: 'nope' as never })).toThrow('unknown goal status');

        // Deleting a nested goal re-parents its children to its parent.
        goals.delete(api.id);
        expect(goals.require(auth.id).parentId).toBe(mission.id);
        expect(goals.delete(999)).toBe(false);
        expect(goals.mission()?.id).toBe(mission.id);
    });

    test('linking issues validates project scope and survives reads; goalChain starts at the mission', () => {
        const mission = goals.create({ title: 'Mission' });
        const pGoal = goals.create({ project: 'p', title: 'Project goal' });
        const nested = goals.create({ project: 'p', title: 'Nested goal', parentId: pGoal.id });
        const qGoal = goals.create({ project: 'q', title: 'Q goal' });

        const pIssue = issues.create({ project: 'p', title: 'Task one' });
        const qIssue = issues.create({ project: 'q', title: 'Q task' });
        expect(pIssue.goalId).toBeNull();
        expect(issues.create({ project: 'p', title: 'Born linked', goalId: mission.id }).goalId).toBe(mission.id);

        const linked = goals.linkIssue('p', pIssue.key, nested.id);
        expect(linked.goalId).toBe(nested.id);
        expect(issues.get('p', pIssue.key)?.goalId).toBe(nested.id);
        expect(goals.goalChain(linked).map((g) => g.id)).toEqual([mission.id, pGoal.id, nested.id]);

        expect(goals.goalChain(goals.linkIssue('p', pIssue.key, mission.id)).map((g) => g.id)).toEqual([mission.id]);
        expect(() => goals.linkIssue('p', pIssue.key, qGoal.id)).toThrow('belongs to q');
        expect(() => goals.linkIssue('p', 'T-999', pGoal.id)).toThrow('no issue');
        expect(() => goals.linkIssue('p', pIssue.key, 999)).toThrow('no goal');
        expect(() => issues.update('q', qIssue.key, { goalId: pGoal.id })).toThrow('belongs to p');
        expect(() => issues.create({ project: 'q', title: 'Bad', goalId: 999 })).toThrow('no goal');
        expect(issues.update('q', qIssue.key, { goalId: mission.id }).goalId).toBe(mission.id);
        expect(
            issues
                .list({ goalId: mission.id })
                .map((i) => i.project)
                .sort()
        ).toEqual(['p', 'p', 'q']);
        expect(goals.unlinkIssue('p', pIssue.key).goalId).toBeNull();
        expect(goals.goalChain(issues.require('p', pIssue.key)).map((g) => g.id)).toEqual([mission.id]);
        expect(goals.goalChain({ goalId: null }).map((g) => g.id)).toEqual([mission.id]);
    });

    test('tree and detail progress aggregate linked issues (cancelled excluded) and filter visibility', () => {
        const mission = goals.create({ title: 'Mission', body: 'Top' });
        const pGoal = goals.create({ project: 'p', title: 'P goal' });
        const nested = goals.create({ project: 'p', title: 'P nested', parentId: pGoal.id });
        const qGoal = goals.create({ project: 'q', title: 'Q goal' });

        const p1 = issues.create({ project: 'p', title: 'P done', status: 'done', goalId: pGoal.id });
        issues.create({ project: 'p', title: 'P todo', goalId: pGoal.id });
        issues.create({ project: 'p', title: 'P cancelled', status: 'cancelled', goalId: pGoal.id });
        issues.create({ project: 'p', title: 'Nested done', status: 'done', goalId: nested.id });
        issues.create({ project: 'p', title: 'Mission direct done', status: 'done', goalId: mission.id });
        issues.create({ project: 'q', title: 'Q todo', goalId: qGoal.id });

        const all = goals.tree();
        expect(all).toHaveLength(1);
        expect(all[0]?.id).toBe(mission.id);
        expect(all[0]?.children.map((c) => c.id).sort()).toEqual([pGoal.id, qGoal.id].sort());
        const pNode = find(all, pGoal.id);
        const nestedNode = find(all, nested.id);
        expect(nestedNode?.progress).toEqual({ done: 1, total: 1, percent: 100 });
        expect(pNode?.progress).toEqual({ done: 2, total: 3, percent: 67 });
        expect(all[0]?.progress).toEqual({ done: 3, total: 5, percent: 60 });

        const pVisible = goals.tree(['p']);
        expect(pVisible[0]?.children.map((c) => c.id)).toEqual([pGoal.id]);
        expect(find(pVisible, pGoal.id)?.children.map((c) => c.id)).toEqual([nested.id]);
        expect(pVisible[0]?.progress).toEqual({ done: 3, total: 4, percent: 75 });

        const empty = goals.tree([]);
        expect(empty[0]?.id).toBe(mission.id);
        expect(empty[0]?.children).toEqual([]);
        expect(empty[0]?.progress).toEqual({ done: 0, total: 0, percent: 0 });

        expect(() => goals.detail(qGoal.id, ['p'])).toThrow('no goal');
        const detail = goals.detail(pGoal.id, ['p']);
        expect(detail.progress).toEqual({ done: 2, total: 3, percent: 67 });
        expect(detail.chain.map((g) => g.id)).toEqual([mission.id, pGoal.id]);
        expect(detail.issues.map((i) => i.key)).toContain(p1.key);
        expect(goals.detail(mission.id, ['p']).issues.every((i) => i.project === 'p')).toBe(true);
    });

    test('goal errors carry codes', () => {
        goals.create({ title: 'Mission' });
        try {
            goals.create({ title: 'Second' });
            throw new Error('expected conflict');
        } catch (error) {
            expect(isAppError(error, 'goal/conflict')).toBe(true);
        }
        try {
            goals.require(999);
            throw new Error('expected not found');
        } catch (error) {
            expect(isAppError(error, 'goal/not-found')).toBe(true);
        }
    });
});
