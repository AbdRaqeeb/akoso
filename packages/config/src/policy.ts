/**
 * Per-label execution policy from `.akoso/config.json`:
 * `policy: { "security": ["verifier", "security-reviewer"], "docs": [] }`.
 * Labels map to ordered lists of named review-stage agents; an empty list
 * skips verification for issues with that label.
 */

import { isPlain } from './merge';
import { configError } from './registry';

const STAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type PolicyConfig = Record<string, string[]>;

/** Validate and normalize a policy value; throws a config error the person can act on. */
export function validatePolicy(value: unknown, where = 'policy'): PolicyConfig {
    if (!isPlain(value)) {
        throw configError(`${where} must be an object mapping labels to lists of agent names`);
    }
    const out: PolicyConfig = {};
    for (const [rawLabel, rawStages] of Object.entries(value)) {
        const label = rawLabel.trim();
        if (!label) throw configError(`${where} has an empty label name`);
        if (!Array.isArray(rawStages)) {
            throw configError(`${where}.${label} must be a list of agent names`);
        }
        const stages: string[] = [];
        for (const rawStage of rawStages) {
            if (typeof rawStage !== 'string' || !rawStage.trim()) {
                throw configError(`${where}.${label} entries must be non-empty agent names`);
            }
            const stage = rawStage.trim();
            if (!STAGE_NAME.test(stage)) {
                throw configError(`${where}.${label}: invalid agent name "${stage}" (use letters, digits, . _ -)`);
            }
            if (!stages.includes(stage)) stages.push(stage);
        }
        out[label] = stages;
    }
    return out;
}
