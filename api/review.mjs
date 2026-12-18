// Production wiring only (D-15, D-16). No test seams, no environment reads here:
// configuration comes from lib/config.mjs inside the handler.
// The fake provider is never imported on this path.
import { createHandler } from '../lib/handler.mjs';
import { createDeepSeekProvider } from '../lib/providers/deepseek.mjs';

export default createHandler({ provider: createDeepSeekProvider() });
