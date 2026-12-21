// Runs one muster client in its own process, so a test can kill it mid-turn as a crash would.
// argv[2]: JSON { request: DispatchRequest, name: string, env: Record<string, string> }
import { runPaths } from "../../src/layout";
import { runWorker, type DispatchRequest } from "../../src/session";

const { request, name, env } = JSON.parse(process.argv[2]) as { request: DispatchRequest; name: string; env: Record<string, string> };
await runWorker(request, runPaths(name, { MUSTER_HOME: env.MUSTER_HOME, HOME: env.HOME }), { env, exit: (code) => process.exit(code) });
