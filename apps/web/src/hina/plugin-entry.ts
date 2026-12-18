import * as plugin from './index';

// A built plugin registers itself where the shell looks for it (Hina's module contract, section 9).
const w = window as unknown as { __hinaPlugins?: Record<string, unknown> };
(w.__hinaPlugins ??= {}).akiba = plugin;
