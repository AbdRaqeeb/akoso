import { defineSource } from '@alakoso/adapter-sdk';
import { definePlugin } from '@alakoso/plugin-sdk';

export const seen: string[] = [];

export default definePlugin({
    name: 'fixture',
    version: '1.0.0',
    setup(ctx) {
        ctx.registerSource(
            defineSource({
                id: 'fixture',
                displayName: 'Fixture',
                load: async () => [
                    {
                        key: 'F1',
                        title: String(ctx.options.title ?? 'x'),
                        body: '',
                        acceptance: [],
                        done: false,
                        blocked: false,
                        position: 0,
                    },
                ],
            })
        );
        ctx.on('run.finished', (e) => {
            seen.push(`${e.project}/${e.task}:${e.state}`);
        });
    },
});
