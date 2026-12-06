import { CrossnodeError } from '../packages/contracts/src/index.ts';

export function requireFrontendService(
  status: {
    capabilities?: {
      visual_origins?: boolean;
      frontend_migration?: number;
      frontend_browser_preview?: number;
    };
  },
  visualOrigins: string[],
  browserAttached = false,
) {
  if (browserAttached && status.capabilities?.frontend_browser_preview !== 1)
    throw new CrossnodeError(
      'SERVICE_UPGRADE_REQUIRED',
      'The running connection service predates local browser previews. Restart it before changing any remote files.',
    );
  if (
    visualOrigins.length &&
    (!status.capabilities?.visual_origins || status.capabilities.frontend_migration !== 1)
  )
    throw new CrossnodeError(
      'SERVICE_UPGRADE_REQUIRED',
      'The running connection service predates visual access. Restart it before changing any remote files.',
    );
}
