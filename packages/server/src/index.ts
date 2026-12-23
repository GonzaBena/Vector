export { parseOperation, toVectorError, VectorError } from "./protocol";
export type {
  ActiveDocumentResult,
  HistoryJumpResult,
  Operation,
  OperationResult,
  SelectionBounds,
  SelectionItemSummary,
  SelectionResult,
  TraceImageResult,
  UndoAiTurnResult,
} from "./protocol";
import type { traceImageBytes as TraceImageBytesFn } from "./trace/vtracer";
export const traceImageBytes: typeof TraceImageBytesFn = async (...args) =>
  (await import("./trace/vtracer")).traceImageBytes(...args);
export { resolveProjectDir, resolvePtyHelperPath, resolveServerAsset } from "./runtime-paths";
export { Workspace } from "./workspace";
export { SystemFonts, defaultFontCachePath, defaultMacFontDirs, defaultUserFontsDir, scanFontDirs } from "./fonts/system";
export { isLoopbackHost, startServer } from "./hub";
export type { ServerInfo } from "./api";
export { CloudError, CloudStorage } from "./cloud/storage";
export type { CloudFontMeta, CloudItemKind, CloudItemMeta } from "./cloud/storage";
export { handleCloudApi, isAuthorizedBearer } from "./cloud/api";
export { CloudPairingManager, detectTailscaleUser, discoverCloudServers, formatPairCode, isTrustedTailscaleUser, startLanBeacon } from "./cloud/pairing";
export type { ActivePairing, DiscoveredCloudServer, LanBeacon } from "./cloud/pairing";
export { CloudSyncManager, defaultCloudCacheDir, defaultCloudConfigPath } from "./cloud/sync";
export type { CloudConfig, CloudIndexEntry, CloudSyncOptions, CloudSyncState, CloudSyncStatus, ConflictStrategy } from "./cloud/sync";
export { startCloudServer } from "./cloud/daemon";
export type { CloudMcpHandler, RunningCloudServer, StartCloudServerOptions } from "./cloud/daemon";
export {
  CloudServiceManager,
  DEFAULT_CLOUD_SERVICE_HOST,
  DEFAULT_CLOUD_SERVICE_PORT,
  defaultCloudServiceConfigPath,
  defaultCloudStorageDir,
  defaultCloudTokenPath,
  renderLaunchdPlist,
  renderSystemdUnit,
} from "./cloud/service";
export type { CloudServiceConfig, CloudServiceMode, CloudServiceOptions, CloudServiceStatus } from "./cloud/service";
export { defaultEffectPresetsPath, EffectPresetError, EffectPresetStore } from "./effect-presets";
export type { EffectPresetStoreOptions } from "./effect-presets";
export { canonicalPath } from "./paths";
export { hubDiscoveryPath, readHubDiscovery, removeHubDiscovery, writeHubDiscovery } from "./discovery";
export { injectSidebarSkillArgs, TerminalManager } from "./terminal/manager";
export type { CreateSessionOptions, TerminalSessionInfo } from "./terminal/manager";
export { builtinAgentProfiles, detectAgents, parseCommandLine } from "./terminal/agents";
export type { AgentProfile, DetectedAgent } from "./terminal/agents";
export {
  getCustomMcpConfigStatus,
  getMcpAgentStatus,
  installCustomMcpConfig,
  installMcpForAgent,
  listMcpAgentStatuses,
  parseJsonc,
  resolveCustomMcpConfigPath,
  resolveVectorSkillSourceDir,
  skillPathsForAgent,
  uninstallCustomMcpConfig,
  uninstallMcpForAgent,
} from "./terminal/mcp-install";
export type { AgentMcpStatus, CustomMcpConfigStatus, McpInstallOptions, SupportedMcpAgentId } from "./terminal/mcp-install";
export type { WorkspaceEvent } from "./workspace";
