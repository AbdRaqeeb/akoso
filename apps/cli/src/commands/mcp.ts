import { runMcpStdio } from '@akoso/mcp';
import { output } from '../output';

const USAGE = `Usage: akoso mcp

Run the Akoso MCP server over stdio. Inside a run (AKOSO_PROJECT, AKOSO_TASK and
AKOSO_RUN_ID set) it exposes the agent tools issue_new, comment, block and ask.
Runners such as Claude get this server through --mcp-config automatically.`;

/** akoso mcp: serve the agent tools over stdio (protocol messages use stdout). */
export async function mcp(argv: string[]): Promise<number> {
    if (argv.includes('--help') || argv.includes('-h')) {
        output.log(USAGE);
        return 0;
    }
    await runMcpStdio();
    return 0;
}
