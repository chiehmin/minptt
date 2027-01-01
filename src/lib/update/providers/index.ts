export { noopUpdateProvider } from './noopProvider';

export {
  GITHUB_RELEASES_URL,
  GITHUB_REPO_SLUG,
  LATEST_RELEASE_FEED_URL,
  MINPTT_BUNDLE_ID,
  buildDefaultReleaseTagUrl,
  buildUpdateInfoFromRelease,
  createStaticFeedProvider,
  fetchJsonWithTimeout,
  isTrustedGitHubUrl,
  isTrustedUpdateUrl,
  parseLatestReleaseFeed,
  sanitizeReleaseNotesSummary,
  staticFeedUpdateProvider,
  type NormalizedReleaseMetadata,
  type StaticFeedProviderOptions,
} from './staticFeedProvider';

export {
  GITHUB_LATEST_RELEASE_API,
  createGitHubReleaseProvider,
  githubReleaseUpdateProvider,
  isGitHubApiRateLimited,
  parseGitHubReleasePayload,
  resetGitHubProviderStateForTests,
  type GitHubReleaseProviderOptions,
} from './githubReleaseProvider';

export {
  registerUpdateProvider,
  resetUpdateProvidersForTests,
  resolveUpdateProvider,
  unregisterUpdateProvider,
  type RegisterUpdateProviderOptions,
  type ResolveUpdateProviderConfig,
} from './registry';
