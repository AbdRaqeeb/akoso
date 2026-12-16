export interface Activity {
    id: number;
    ts: string;
    project: string | null;
    task: string | null;
    kind: string;
    message: string;
    data: Record<string, unknown>;
}

export interface NewActivity {
    ts?: string;
    project?: string | null;
    task?: string | null;
    kind: string;
    message?: string;
    data?: Record<string, unknown>;
}

export interface ActivityRepository {
    create(input: NewActivity): Activity;
    list(filter?: { project?: string; limit?: number }): Activity[];
}
