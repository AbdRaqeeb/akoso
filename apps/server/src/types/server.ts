import type { AuthAdmin, AuthBundle } from '@akoso/auth';
import type {
    AccessService,
    ChatService,
    createRepositories,
    createServices,
    EventBus,
    Registry,
    Telemetry,
} from '@akoso/core';
import type { Database } from '@akoso/db';
import type { Hono } from 'hono';
import type { ChangeFeed } from '../changes';

export type App = Hono;
export type Router = Hono;

export interface Server {
    app: App;
    router: Router;
    db: Database;
    repo: ReturnType<typeof createRepositories>;
    services: ReturnType<typeof createServices>;
    chat: ChatService;
    access: AccessService;
    auth: AuthBundle;
    authAdmin: AuthAdmin;
    feed: ChangeFeed;
    bus: EventBus;
    registry: Registry;
    telemetry: Telemetry;
    config: unknown;
    /** Project run root: `<runsRoot>/<project>/<task>/<run id>`. Default `<data>/runs`. */
    runsRoot?: string;
    /** Parent folder for preview logs: `<previewsRoot>/<project>/preview.log`. Default `<data>/previews`. */
    previewsRoot?: string;
    /** Built dashboard (index.html + assets). Omit to serve the API only. */
    webDir?: string;
    version: string;
    /** Current access token ('' = open before setup). Read per request. */
    token?: () => string;
}
