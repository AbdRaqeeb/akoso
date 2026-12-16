export interface Activity {
    id: number;
    ts: string;
    project: string | null;
    task: string | null;
    /** User id responsible for the action, when known. */
    actor: string | null;
    kind: string;
    message: string;
    data: Record<string, unknown>;
}

export interface NewActivity {
    ts?: string;
    project?: string | null;
    task?: string | null;
    actor?: string | null;
    kind: string;
    message?: string;
    data?: Record<string, unknown>;
}

export interface ActivityRepository {
    create(input: NewActivity): Activity;
    list(filter?: { project?: string; projects?: string[]; limit?: number }): Activity[];
}
