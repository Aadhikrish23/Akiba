import type { Logger } from '../../../lib/logger.js';
import type { ModelProbe } from './nvidia.js';
import type { ModelProvider } from './types.js';

type Probing = ModelProvider & { probeModels?: () => Promise<ModelProbe[]> };

/**
 * Start-up check of the model chain (plan §5.3). NVIDIA retired two models in November 2026 and
 * nothing noticed until answers stopped, so every configured model gets one tiny call at boot, and
 * a 404/410 is logged as a warning naming the model (never a prompt or a key). A provider with no
 * probe (the fake one) has nothing to check. Never throws: a failed check must not stop the app.
 */
export async function checkModelChain(
  provider: ModelProvider | undefined,
  logger: Logger,
): Promise<ModelProbe[]> {
  const probing = provider as Probing | undefined;
  if (probing?.probeModels === undefined) return [];
  try {
    const results = await probing.probeModels();
    for (const result of results) {
      if (result.status === 'retired') {
        logger.warn(
          { model: result.model, status: result.httpStatus },
          'configured model is gone (404/410): it is skipped until the model list in the settings is updated',
        );
      } else if (result.status !== 'ok') {
        logger.warn({ model: result.model, status: result.status }, 'model health check failed');
      }
    }
    if (results.length > 0 && results.every((r) => r.status === 'retired')) {
      logger.error('every configured model is gone: the assistant and AI reasons cannot work');
    }
    return results;
  } catch (error) {
    logger.warn({ err: error }, 'model health check could not run');
    return [];
  }
}
