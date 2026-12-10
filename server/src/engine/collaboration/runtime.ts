import { CollaborationRouter } from './router.js';
import type { FeatureModule } from './contracts.js';
import type { AgentPresencePort } from './presence.js';
import type { GlobalSettingsPort } from './global-settings-port.js';
import type { CollaborationActivityFeed } from './activity.js';

interface InstalledFeatureModules {
  monsoonModule: FeatureModule;
  tideModule: FeatureModule;
  tradewindModule: FeatureModule;
  convectionModule: FeatureModule;
  cycloneModule: FeatureModule;
  additionalModules?: readonly FeatureModule[];
}

export type CollaborationRuntimeOptions = ({ modules: readonly FeatureModule[] } | InstalledFeatureModules) & {
  presencePort?: AgentPresencePort;
  settingsPort?: GlobalSettingsPort;
  activity?: CollaborationActivityFeed;
};

export function createCollaborationRuntime(
  options: CollaborationRuntimeOptions,
): CollaborationRouter {
  const modules = 'modules' in options ? options.modules : [
    options.monsoonModule, options.convectionModule, options.cycloneModule,
    options.tradewindModule, options.tideModule,
    ...(options.additionalModules ?? []),
  ];
  return new CollaborationRouter([...modules], options.presencePort, options.settingsPort, options.activity);
}
