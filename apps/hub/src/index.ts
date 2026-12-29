import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AiChatPipeline,
  type AiChatPipelineOptions,
} from './ai/chat-pipeline';
import {
  MorningAutoScheduler,
  type MorningAutoSchedulerOptions,
} from './ai/morning-scheduler';
import { AiPipeline, type AiPipelineOptions } from './ai/pipeline';
import { AiRunQueue } from './ai/queue';
import {
  FileCredentialsStore,
  type CredentialsStore,
} from './credentials';
import { HubDatabase, resolveHubDataDir } from './db';
import {
  RelayBridge,
  type RelayBridgeOptions,
} from './relay-bridge';
import {
  DEFAULT_HUB_PORT,
  HUB_HOST,
  HubHttpServer,
  type HubHttpServerOptions,
} from './server';

export interface CreateHubDaemonOptions {
  dataDir?: string;
  dbPath?: string;
  credentials?: CredentialsStore;
  relayUrl?: string;
  hubDeviceId?: string;
  port?: number;
  staticDir?: string | null;
  autoConnectRelay?: boolean;
  relayOptions?: Partial<RelayBridgeOptions>;
  pipelineOptions?: Partial<AiPipelineOptions>;
  chatPipelineOptions?: Partial<AiChatPipelineOptions>;
  morningSchedulerOptions?: Partial<MorningAutoSchedulerOptions>;
  serverOptions?: Partial<HubHttpServerOptions>;
}

export interface HubDaemon {
  readonly db: HubDatabase;
  readonly credentials: CredentialsStore;
  readonly relayBridge: RelayBridge;
  readonly aiPipeline: AiPipeline;
  readonly chatPipeline: AiChatPipeline;
  readonly aiQueue: AiRunQueue;
  readonly morningScheduler: MorningAutoScheduler;
  readonly server: HubHttpServer;
  start(): Promise<{ host: typeof HUB_HOST; port: number; url: string }>;
  stop(): Promise<void>;
}

function resolveDefaultStaticDir(): string | null {
  const envDir = process.env.LIFTLOG_HUB_STATIC_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.resolve(moduleDir, '..', '..', '..', 'dist');
  if (fs.existsSync(path.join(candidate, 'index.html'))) {
    return candidate;
  }
  return null;
}

export function createHubDaemon(options?: CreateHubDaemonOptions): HubDaemon {
  const dataDir = options?.dataDir ?? resolveHubDataDir();
  const db = new HubDatabase({
    ...(options?.dbPath ? { dbPath: options.dbPath } : { dataDir }),
  });
  db.recoverInterruptedRuns();

  if (options?.hubDeviceId?.trim()) {
    db.setHubDeviceId(options.hubDeviceId.trim());
  }

  const credentials =
    options?.credentials ??
    new FileCredentialsStore({
      filePath: path.join(dataDir, 'credentials.json'),
    });

  let aiQueueRef: AiRunQueue | null = null;

  const relayBridge = new RelayBridge({
    db,
    credentials,
    relayUrl: options?.relayUrl ?? process.env.LIFTLOG_RELAY_URL,
    ...options?.relayOptions,
    onNewEvents: (events) => {
      options?.relayOptions?.onNewEvents?.(events);
      aiQueueRef?.onIncomingEvents(events);
    },
  });

  const aiPipeline = new AiPipeline({
    db,
    credentials,
    relayBridge,
    ...options?.pipelineOptions,
  });

  const chatPipeline = new AiChatPipeline({
    db,
    credentials,
    relayBridge,
    ...options?.chatPipelineOptions,
  });

  const aiQueue = new AiRunQueue({
    db,
    pipeline: aiPipeline,
    chatPipeline,
  });
  aiQueueRef = aiQueue;

  const morningScheduler = new MorningAutoScheduler({
    db,
    aiQueue,
    ...options?.morningSchedulerOptions,
  });

  const parsedEnvPort = Number(process.env.LIFTLOG_HUB_PORT);
  const port =
    options?.port ??
    (Number.isSafeInteger(parsedEnvPort) && parsedEnvPort > 0
      ? parsedEnvPort
      : DEFAULT_HUB_PORT);

  const staticDir =
    options?.staticDir !== undefined
      ? options.staticDir
      : resolveDefaultStaticDir();

  const server = new HubHttpServer({
    db,
    relayBridge,
    aiQueue,
    port,
    staticDir,
    ...options?.serverOptions,
  });

  const autoConnectRelay = options?.autoConnectRelay ?? true;

  return {
    db,
    credentials,
    relayBridge,
    aiPipeline,
    chatPipeline,
    aiQueue,
    morningScheduler,
    server,
    async start() {
      const addr = await server.listen();
      if (autoConnectRelay) {
        relayBridge.start();
      }
      morningScheduler.start();
      return addr;
    },
    async stop() {
      morningScheduler.stop();
      const serverClosePromise = server.close();
      relayBridge.stop();
      await aiQueue.stopAndWait();
      server.closeIdleConnections();
      await serverClosePromise;
      db.close();
    },
  };
}

export {
  FileCredentialsStore,
  MemoryCredentialsStore,
  type CredentialsStore,
} from './credentials';
export {
  AI_PROVIDERS,
  AiProviderSchema,
  CONTROL_CHAR_REGEX,
  DEFAULT_AI_PROVIDER,
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_HUB_DEVICE_ID,
  DEFAULT_MORNING_AUTO_ENABLED,
  DEFAULT_MORNING_SCOPE,
  DEFAULT_MORNING_TIME_HHMM,
  HubDatabase,
  MORNING_AUTO_SCOPES,
  MorningAutoScopeSchema,
  SAFE_MODEL_NAME_REGEX,
  assertMetaKeyNotSecret,
  resolveHubDataDir,
  validateCustomCommand,
  validateModelName,
  validateMorningTimeHHMM,
  type AiProvider,
  type AiRunRecord,
  type AiRunStatus,
  type EntitySnapshotRecord,
  type HubAiConfig,
  type HubOverviewSnapshot,
  type HubV3StateSnapshot,
  type LocalSyncEventRecord,
  type MorningAutoScope,
} from './db';
export {
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_PING_INTERVAL_MS,
  DEFAULT_PULL_LIMIT,
  DEFAULT_RECONNECT_DELAYS_MS,
  RelayBridge,
  RelayHttpError,
  WS_CLOSE_CODE_REVOKED,
  WS_CLOSE_CODE_TOKEN_ROTATED,
  type RelayBridgeOptions,
  type RelayBridgeStatus,
  type RelayConnectionState,
  type RelaySyncResult,
} from './relay-bridge';
export {
  DEFAULT_HUB_PORT,
  HUB_HOST,
  HubHttpServer,
  isAllowedLocalHost,
  isAllowedLocalOrigin,
  type HubHttpServerOptions,
} from './server';
export {
  AiPipeline,
  SchemaValidationError,
  buildCoachingPrompt,
  buildRetryPrompt,
  extractJsonFromCliOutput,
  type AiPipelineOptions,
  type AiPipelineRunResult,
} from './ai/pipeline';
export {
  AI_CYCLE_PROPOSAL_JSON_SCHEMA,
  AI_PIPELINE_OUTPUT_JSON_SCHEMA,
  AI_PIPELINE_OUTPUT_JSON_SCHEMA_STRING,
  writeAiPipelineOutputJsonSchemaFile,
  type JsonSchemaObject,
  type TempJsonSchemaFile,
} from './ai/output-json-schema';
export {
  CHAT_COMPACTION_OUTPUT_JSON_SCHEMA,
  CHAT_COMPACTION_OUTPUT_JSON_SCHEMA_STRING,
  ChatCompactionAiOutputSchema,
  ChatMemoryUpdateSchema,
  HUB_CHAT_AI_OUTPUT_JSON_SCHEMA,
  HUB_CHAT_AI_OUTPUT_JSON_SCHEMA_STRING,
  HUB_CHAT_MAX_MEMORY_UPDATES,
  HUB_CHAT_MAX_PROPOSALS,
  HUB_CHAT_MAX_REPLY_LENGTH,
  HUB_CHAT_MAX_SUMMARY_LENGTH,
  HubChatAiOutputSchema,
  writeChatCompactionOutputJsonSchemaFile,
  writeHubChatAiOutputJsonSchemaFile,
  type ChatCompactionAiOutput,
  type ChatMemoryUpdate,
  type HubChatAiOutput,
} from './ai/chat-output-json-schema';
export {
  AiChatPipeline,
  buildChatContextBundle,
  buildChatPrompt,
  buildChatRetryPrompt,
  buildRecentDietHistoryContext,
  buildTodayPlansPrompt,
  extractChatJsonFromCliOutput,
  type ActiveChatActivitySnapshot,
  type AiChatPipelineOptions,
  type AiChatRunResult,
  type ChatContextBundle,
  type ChatTurnOptions,
  type GenerateTodayPlansResult,
  type RecentDietDaySummary,
  type RecentDietHistoryContext,
  type TodayPlanScope,
} from './ai/chat-pipeline';
export {
  COMPACTION_CHAR_THRESHOLD,
  COMPACTION_MESSAGE_THRESHOLD,
  COMPACTION_PRESERVE_RECENT_COUNT,
  applyMemoryUpdatesToDb,
  buildDeterministicFallbackSummary,
  evaluateCompactionNeed,
  getUncompressedMessages,
  runChatCompaction,
  type ApplyMemoryUpdatesResult,
  type ChatCompactionResult,
  type CompactionNeedAssessment,
  type RunChatCompactionOptions,
} from './ai/compaction';
export {
  DEFAULT_MORNING_MAX_RETRIES_PER_DAY,
  DEFAULT_MORNING_SCHEDULER_INTERVAL_MS,
  MorningAutoScheduler,
  type MorningAutoSchedulerOptions,
  type MorningSchedulerQueueLike,
  type MorningTickResult,
} from './ai/morning-scheduler';
export {
  DEFAULT_AI_TIMEOUT_MS,
  DEFAULT_KILL_GRACE_MS,
  buildAugmentedPath,
  buildAugmentedPathDirs,
  buildProviderInvocation,
  detectAvailableProviders,
  resolveExecutablePath,
  runCliProcess,
  sanitizeChildProcessEnv,
  type BuildProviderInvocationOptions,
  type CliInvocation,
  type ProviderAvailability,
  type RunCliOptions,
  type RunCliResult,
} from './ai/providers';
export {
  AUTO_AI_TRIGGER_ENTITY_TYPES,
  AiRunAlreadyActiveError,
  AiRunQueue,
  DEFAULT_CHAT_DEBOUNCE_MS,
  type AiRunQueueOptions,
} from './ai/queue';
export {
  SAFETY_GATE_ACTION_ITEM,
  SAFETY_GATE_COACH_NOTICE_PREFIX,
  SAFETY_GATE_PROTECTION_BADGE,
  applyDailyWorkoutPlanSafetyGate,
  applySafetyGate,
  applyWorkoutProposalSafetyGate,
  evaluateJointPainRisk14d,
  injectChatReplySafetyNotice,
  type DailyWorkoutPlanSafetyGateResult,
  type DynamicJointPainContext,
  type JointPainRiskAssessment,
  type SafetyGateResult,
  type WorkoutPlanChatProposal,
  type WorkoutProposalSafetyGateResult,
} from './ai/safety-gate';
export {
  deepSanitizeStrings,
  redactSecrets,
  sanitizeForbiddenPunctuation,
} from './ai/sanitize';

const entryArg = process.argv[1];
const isMainModule =
  typeof entryArg === 'string' &&
  path.resolve(entryArg) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const daemon = createHubDaemon({
    hubDeviceId: process.env.LIFTLOG_HUB_DEVICE_ID,
  });

  const shutdown = (): void => {
    void daemon.stop().finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  void daemon
    .start()
    .then((addr) => {
      process.stdout.write(
        `LiftLog Hub daemon listening on ${addr.url} (db: ${daemon.db.dbPath})\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(
        `Failed to start LiftLog Hub daemon: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exit(1);
    });
}
