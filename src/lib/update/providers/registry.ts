import { isDemoMode } from '../../demoMode';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../../../native/extensionEnv';
import {
  isSelfUpdateEnabled,
  isSelfUpdateForceDisabled,
  resolveDistributionChannel,
  STORE_MANAGED_CHANNELS,
} from '../config';
import type { DistributionChannel, UpdateConfig, UpdateProvider } from '../types';
import { githubReleaseUpdateProvider } from './githubReleaseProvider';
import { noopUpdateProvider } from './noopProvider';
import { staticFeedUpdateProvider } from './staticFeedProvider';

export interface RegisterUpdateProviderOptions {
  /** Optional channels that should default to this provider when resolved */
  channels?: DistributionChannel[];
}

export interface ResolveUpdateProviderConfig
  extends Partial<Pick<UpdateConfig, 'channel' | 'enabled' | 'providerId'>> {
  envFlag?: string | boolean;
}

const providerRegistry = new Map<string, UpdateProvider>();
const channelProviderMap = new Map<DistributionChannel, string>();

function registerDefaultProviders(): void {
  providerRegistry.clear();
  channelProviderMap.clear();

  providerRegistry.set(noopUpdateProvider.id, noopUpdateProvider);
  providerRegistry.set(githubReleaseUpdateProvider.id, githubReleaseUpdateProvider);
  providerRegistry.set(staticFeedUpdateProvider.id, staticFeedUpdateProvider);

  channelProviderMap.set('sideload', githubReleaseUpdateProvider.id);
  channelProviderMap.set('web', githubReleaseUpdateProvider.id);
  // Store-managed channels explicitly map to noop by default (zero network calls)
  channelProviderMap.set('playstore', noopUpdateProvider.id);
  channelProviderMap.set('appstore', noopUpdateProvider.id);
}

registerDefaultProviders();

/**
 * Registers a pluggable update provider (e.g. a future `playInAppUpdateProvider` or
 * `appStoreLookupProvider`) without touching any UI component.
 */
export function registerUpdateProvider(
  provider: UpdateProvider,
  options?: RegisterUpdateProviderOptions,
): void {
  providerRegistry.set(provider.id, provider);
  if (options?.channels) {
    for (const ch of options.channels) {
      channelProviderMap.set(ch, provider.id);
    }
  }
}

export function unregisterUpdateProvider(providerId: string): void {
  if (providerId === noopUpdateProvider.id) return;
  providerRegistry.delete(providerId);
  for (const [ch, id] of channelProviderMap.entries()) {
    if (id === providerId) {
      channelProviderMap.set(
        ch,
        STORE_MANAGED_CHANNELS.has(ch) ? noopUpdateProvider.id : githubReleaseUpdateProvider.id,
      );
    }
  }
}

/**
 * Resolves the active `UpdateProvider` for the current build/channel configuration.
 *
 * - Always resolves to `noopUpdateProvider` when `enabled === false` or
 *   `VITE_ENABLE_SELF_UPDATE === 'false'`.
 * - Resolves to `noopUpdateProvider` for `'playstore'` and `'appstore'` unless a
 *   store-specific provider was explicitly registered for that channel.
 * - Resolves to `githubReleaseUpdateProvider` (with static CDN failover) by default
 *   for `'sideload'` and `'web'`.
 */
export function resolveUpdateProvider(config: ResolveUpdateProviderConfig = {}): UpdateProvider {
  if (config.enabled === false) {
    return noopUpdateProvider;
  }

  const channel = config.channel ?? resolveDistributionChannel();

  // Never run self-update providers in static Demo or Chrome extension mode
  // (even for custom registered providers on store-managed channels).
  if (isDemoMode() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
    return noopUpdateProvider;
  }

  // Respect explicit kill-switch (`VITE_ENABLE_SELF_UPDATE=false`) across every channel
  if (isSelfUpdateForceDisabled(config.envFlag)) {
    return noopUpdateProvider;
  }

  if (STORE_MANAGED_CHANNELS.has(channel)) {
    const boundId = channelProviderMap.get(channel);
    if (boundId && boundId !== noopUpdateProvider.id) {
      return providerRegistry.get(boundId) ?? noopUpdateProvider;
    }
    return noopUpdateProvider;
  }

  if (!isSelfUpdateEnabled(channel, config.envFlag)) {
    return noopUpdateProvider;
  }

  const preferredId = config.providerId ?? channelProviderMap.get(channel);
  if (preferredId) {
    return providerRegistry.get(preferredId) ?? noopUpdateProvider;
  }

  return githubReleaseUpdateProvider;
}

export function resetUpdateProvidersForTests(): void {
  registerDefaultProviders();
}
