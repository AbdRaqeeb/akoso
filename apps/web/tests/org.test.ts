import { describe, expect, test } from 'bun:test';
import { ORG_STATUS_LABEL, orgStatusTone, orgTaskPath } from '../src/lib/org';

describe('web org helpers', () => {
    test('labels statuses and links tasks to cards or project runs', () => {
        expect(ORG_STATUS_LABEL).toEqual({ working: 'Working', idle: 'Idle', paused: 'Paused' });
        expect(orgStatusTone('working')).toBe('live');
        expect(orgStatusTone('paused')).toBe('wait');
        expect(orgStatusTone('idle')).toBe('idle');
        expect(
            orgTaskPath({
                kind: 'issue',
                project: 'alpha',
                key: 'T-3',
                title: 'Fix it',
                status: 'in_progress',
                issueKey: 'T-3',
            })
        ).toBe('/?project=alpha&issue=T-3');
        expect(
            orgTaskPath({
                kind: 'run',
                project: 'my app',
                key: 'heartbeat',
                title: 'Heartbeat',
                status: 'building',
                runId: 4,
            })
        ).toBe('/projects/my%20app?tab=runs');
    });
});
