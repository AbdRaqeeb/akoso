import { describe, expect, test } from 'bun:test';
import { canProject, isInstanceAdmin, type ProjectAction, roleFor, safeNext } from '../src/lib/permissions';

const ACTIONS: ProjectAction[] = [
    'view',
    'run',
    'edit_issue',
    'move',
    'comment',
    'approve',
    'manage_members',
    'settings',
    'remove',
];

describe('web project permissions', () => {
    test('role matrix matches the server table', () => {
        const expected: Record<string, ProjectAction[]> = {
            owner: ACTIONS,
            member: ['view', 'run', 'edit_issue', 'move', 'comment', 'approve'],
            viewer: ['view'],
        };
        for (const role of ['owner', 'member', 'viewer'] as const) {
            for (const action of ACTIONS) {
                expect(canProject(role, action)).toBe(expected[role]?.includes(action) ?? false);
            }
        }
    });

    test('no role denies everything; instance admin allows everything', () => {
        for (const action of ACTIONS) {
            expect(canProject(null, action)).toBe(false);
            expect(canProject(undefined, action)).toBe(false);
            expect(canProject(null, action, true)).toBe(true);
            expect(canProject('viewer', action, true)).toBe(true);
        }
    });

    test('instance admin recognises comma-separated roles', () => {
        expect(isInstanceAdmin({ role: 'admin' })).toBe(true);
        expect(isInstanceAdmin({ role: 'user, admin' })).toBe(true);
        expect(isInstanceAdmin({ role: 'user' })).toBe(false);
        expect(isInstanceAdmin(null)).toBe(false);
    });

    test('roleFor finds the signed-in user in the members list', () => {
        const members = [
            { userId: 'a', role: 'owner' as const },
            { userId: 'b', role: 'viewer' as const },
        ];
        expect(roleFor(members, 'b')).toBe('viewer');
        expect(roleFor(members, 'missing')).toBeNull();
        expect(roleFor(undefined, 'a')).toBeNull();
        expect(roleFor(members, undefined)).toBeNull();
    });

    test('safeNext only permits same-origin paths', () => {
        expect(safeNext('/projects/alpha?tab=members')).toBe('/projects/alpha?tab=members');
        expect(safeNext('//evil.example')).toBe('/');
        expect(safeNext('https://evil.example')).toBe('/');
        expect(safeNext(undefined)).toBe('/');
        expect(safeNext('')).toBe('/');
    });
});
