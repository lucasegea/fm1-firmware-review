// Starts the local dev server (fake provider, injected network) on a free port.
// Returns the teardown that closes it, so no listener outlives the run (AC41).
import { startDevServer } from '../../scripts/dev-server.mjs';

export default async function globalSetup() {
  const server = await startDevServer({ port: 0 });
  process.env.E2E_BASE_URL = server.base;
  return async () => {
    await server.close();
  };
}
