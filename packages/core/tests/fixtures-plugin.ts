import { defineSource } from '@akoso/adapter-sdk';
import { definePlugin } from '@akoso/plugin-sdk';

export const seen: string[] = [];

export default definePlugin({
    id: 'fixture',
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
                        state: 'open',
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
