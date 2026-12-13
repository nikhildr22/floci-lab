/* Shared models for Floci Lab — pure TypeScript, no Angular imports.
   The API contract is documented in SPEC.md. Keep this file in sync. */

export type LogLevel = 'info' | 'warn' | 'error' | 'success' | 'command';

export interface LogLine {
  at: number;
  level: LogLevel;
  text: string;
}

export interface ResourceGroup {
  name: string;
  location: string;
}

export interface StorageAccount {
  name: string;
  kind: string;
  services: string[];
}

export interface FunctionRef {
  name: string;
  methods: string[];
  endpoint: string;
  /** 'http' (default) | 'timer' | 'queue' | 'blob' — simulated trigger kind. */
  trigger?: string;
  /** Simulated invocation count (timer fires, http invokes). */
  invocations?: number;
}

export interface Deployment {
  version: number;
  artifactId: string;
  compatible: boolean;
  hasMetadata: boolean;
  source: string;
  deployedAt: string;
  slot: string;
}

export interface Slot {
  name: string;
  deployment: Deployment | null;
}

export interface AppResource {
  name: string;
  stack: string;
  runtime: string;
  /** Hosting plan: 'Consumption' | 'Premium' | 'Dedicated'. */
  plan?: string;
  /** System-assigned managed identity principal id, or null. */
  identityPrincipalId?: string | null;
  scriptRoot: string | null;
  status: 'running' | 'stopped';
  settings: Record<string, string>;
  slots: Slot[];
  functions: FunctionRef[];
}

export interface Artifact {
  id: string;
  published: boolean;
  packaged: boolean;
  rootValid: boolean;
  files: string[];
}

export interface SecretInfo {
  name: string;
  preview: string;
}

export interface RepoInfo {
  projectDir: string;
  framework: string;
  functionName: string;
  hasRollForward: boolean;
}

export interface ActivityItem {
  at: string;
  level: LogLevel;
  text: string;
}

export interface SwapRecord {
  app: string;
  source: string;
  target: string;
  fromVersion: number | null;
  toVersion: number | null;
  at: string;
}

export type RunStatus = 'succeeded' | 'failed' | 'skipped' | 'running';

export interface RunStep {
  id: string;
  name: string;
  status: RunStatus;
  logs: string[];
  durationMs: number;
  error: string | null;
}

export interface RunStage {
  name: string;
  displayName: string;
  status: RunStatus;
  steps: RunStep[];
}

export interface PipelineRun {
  id: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: string;
  error: string | null;
  stages: RunStage[];
}

export interface BlobItem {
  name: string;
  content: string;
  size: number;
  contentType: string;
  lastModified: string;
}

export interface BlobContainer {
  name: string;
  publicAccess: 'off' | 'blob' | 'container';
  blobs: BlobItem[];
}

export interface SbMessage {
  id: string;
  body: string;
  enqueuedAt: string;
  deliveryCount: number;
  lockedBy: string | null;
  lockToken: string | null;
  /** ISO-8601 UTC when the peek-lock expires (receive + 30s); null when unlocked. */
  lockedUntilUtc: string | null;
  /** Set when the message sits in a dead-letter sub-queue, e.g. 'MaxDeliveryCountExceeded'. */
  deadLetterReason?: string | null;
}

export interface SbQueue {
  name: string;
  messages: SbMessage[];
  deadLetters: SbMessage[];
}

export interface SbSubscription {
  name: string;
  messages: SbMessage[];
  deadLetters: SbMessage[];
}

export interface SbTopic {
  name: string;
  subscriptions: SbSubscription[];
}

export interface ServiceBusInfo {
  namespace: string;
  queues: SbQueue[];
  topics: SbTopic[];
}

export interface EhEvent {
  /** Per-partition offset (0-based sequence within the partition). */
  offset: number;
  partition: number;
  body: string;
  enqueuedAt: string;
  partitionKey?: string;
}

export interface EventHub {
  name: string;
  partitions: number;
  events: EhEvent[];
  /** Next offset to read per consumer group, across all events in order. */
  consumerOffsets: Record<string, number>;
}

export interface EventHubsInfo {
  namespace: string;
  hubs: EventHub[];
}

export interface VaultPolicy {
  principal: string;
  permissions: string[];
}

export interface VaultSecret {
  name: string;
  /** Redacted to "***" in DTOs; `preview` shows the masked head of the value. */
  value: string;
  preview: string;
  enabled: boolean;
  version: number;
  updatedAt: string;
}

export interface KeyVault {
  name: string;
  vaultUri: string;
  accessPolicies: VaultPolicy[];
  secrets: VaultSecret[];
}

export interface CosmosItem {
  id: string;
  partitionKey: string;
  /** JSON document as raw text (the sim stores it verbatim). */
  body: string;
  etag: string;
  lastModified: string;
}

export interface CosmosContainer {
  name: string;
  partitionKeyPath: string;
  items: CosmosItem[];
}

export interface CosmosDb {
  name: string;
  containers: CosmosContainer[];
}

export interface CosmosInfo {
  account: string;
  databases: CosmosDb[];
}

export interface TableEntity {
  partitionKey: string;
  rowKey: string;
  properties: Record<string, string>;
  etag: string;
  timestamp: string;
}

export interface StorageTable {
  name: string;
  entities: TableEntity[];
}

export interface SqlColumn {
  name: string;
  type: string;
}

export interface SqlRow {
  /** Column values stored as normalized strings (numbers/bools stringified). */
  values: Record<string, string>;
}

export interface SqlTable {
  name: string;
  columns: SqlColumn[];
  rows: SqlRow[];
}

export interface SqlDb {
  name: string;
  tables: SqlTable[];
}

export interface SqlInfo {
  server: string;
  databases: SqlDb[];
}

export interface RedisKey {
  key: string;
  type: 'string' | 'hash' | 'list' | 'set';
  stringValue?: string | null;
  hashValue?: Record<string, string> | null;
  listValue?: string[] | null;
  setValue?: string[] | null;
  /** ISO timestamp; lazily expired on read. Null = persists. */
  expiresAtUtc?: string | null;
}

export interface RedisCache {
  name: string;
  keys: RedisKey[];
}

export interface LabState {
  account: string;
  endpoint: string;
  region: string;
  groups: ResourceGroup[];
  apps: AppResource[];
  storage: StorageAccount[];
  secrets: SecretInfo[];
  repo: RepoInfo;
  artifact: Artifact | null;
  lastRun: PipelineRun | null;
  lastSwap: SwapRecord | null;
  activity: ActivityItem[];
  version: number;
  /** Simulated data-plane services (SPEC §7). */
  containers: BlobContainer[];
  serviceBus: ServiceBusInfo;
  eventHubs: EventHubsInfo;
  keyVaults: KeyVault[];
  /** Simulated Cosmos DB (SQL API) + Table Storage (SPEC §8). */
  cosmos: CosmosInfo;
  tables: StorageTable[];
  /** Simulated Azure SQL + Azure Cache for Redis (SPEC §9). */
  sql: SqlInfo;
  caches: RedisCache[];
}

export interface InvokeResult {
  status: number;
  body: string;
  headers: Record<string, string>;
  error: string | null;
}

export interface CliResult {
  lines: string[];
  exitCode: number;
  state: LabState;
}

export interface CheckResult {
  label: string;
  passed: boolean;
  detail: string;
}

/* ------------------------------------------------------------------ checks */

export interface BaseCheck {
  type: string;
  label?: string;
}

export interface AppExistsCheck extends BaseCheck {
  type: 'appExists';
  name?: string;
  stack?: string;
  runtime?: string;
  scriptRoot?: string;
  status?: string;
  plan?: string;
  identityAssigned?: boolean;
}

export interface SettingCheck extends BaseCheck {
  type: 'setting';
  app: string;
  key: string;
  value?: string;
  secretName?: string;
  exists?: boolean;
}

export interface DeployedCheck extends BaseCheck {
  type: 'deployed';
  app: string;
  slot?: string;
  version?: number;
}

export interface ArtifactCheck extends BaseCheck {
  type: 'artifact';
  published?: boolean;
  packaged?: boolean;
  rootValid?: boolean;
  includes?: string[];
}

export interface PipelineGoalCheck extends BaseCheck {
  type: 'pipeline';
  status?: RunStatus;
  stages?: string[];
}

export interface InvokeCheck extends BaseCheck {
  type: 'invoke';
  app: string;
  function: string;
  queryName?: string;
  slot?: string;
  status?: number;
  bodyIncludes?: string;
}

export interface SwapCheck extends BaseCheck {
  type: 'swap';
  app: string;
  source?: string;
  target?: string;
  fromVersion?: number;
  toVersion?: number;
}

export interface YamlContainsCheck extends BaseCheck {
  type: 'yamlContains';
  patterns: string[];
}

export interface YamlNotContainsCheck extends BaseCheck {
  type: 'yamlNotContains';
  patterns: string[];
}

export interface SecretScanCheck extends BaseCheck {
  type: 'secretScan';
  forbidden: string[];
  mustContain?: string[];
}

export interface BlobContainerCheck extends BaseCheck {
  type: 'blobContainer';
  name: string;
}

export interface BlobCheck extends BaseCheck {
  type: 'blob';
  container: string;
  name?: string;
  exists?: boolean;
  contentIncludes?: string;
  minCount?: number;
}

export interface SbQueueCheck extends BaseCheck {
  type: 'sbQueue';
  name: string;
  messageCount?: number;
  /** Tolerant variant: passes at or above this many active messages. */
  minMessageCount?: number;
  deadLetterCount?: number;
}

export interface SbTopicCheck extends BaseCheck {
  type: 'sbTopic';
  name: string;
  subscription?: string;
  messageCount?: number;
  minMessageCount?: number;
}

export interface EventHubCheck extends BaseCheck {
  type: 'eventHub';
  name: string;
  minEvents?: number;
  bodyIncludes?: string;
}

export interface KeyVaultCheck extends BaseCheck {
  type: 'keyVault';
  name: string;
  secret?: string;
  exists?: boolean;
  valueEquals?: string;
  enabled?: boolean;
}

export interface FunctionInvokedCheck extends BaseCheck {
  type: 'functionInvoked';
  app: string;
  function: string;
  minCount?: number;
  count?: number;
}

export interface VaultReferenceCheck extends BaseCheck {
  type: 'vaultReference';
  app: string;
  key: string;
  vault: string;
  secret: string;
}

export interface CosmosDbCheck extends BaseCheck {
  type: 'cosmosDb';
  name: string;
}

export interface CosmosContainerCheck extends BaseCheck {
  type: 'cosmosContainer';
  db: string;
  name: string;
}

export interface CosmosItemCheck extends BaseCheck {
  type: 'cosmosItem';
  db: string;
  container: string;
  id?: string;
  partitionKey?: string;
  exists?: boolean;
  minCount?: number;
  bodyIncludes?: string;
}

export interface TableCheck extends BaseCheck {
  type: 'table';
  name: string;
}

export interface TableEntityCheck extends BaseCheck {
  type: 'tableEntity';
  table: string;
  partitionKey?: string;
  rowKey?: string;
  exists?: boolean;
  minCount?: number;
}

export interface SqlDbCheck extends BaseCheck {
  type: 'sqlDb';
  name: string;
}

export interface SqlTableCheck extends BaseCheck {
  type: 'sqlTable';
  db: string;
  name: string;
}

export interface SqlRowsCheck extends BaseCheck {
  type: 'sqlRows';
  db: string;
  table: string;
  minCount?: number;
  exists?: boolean;
}

export interface RedisKeyCheck extends BaseCheck {
  type: 'redisKey';
  cache?: string;
  key: string;
  exists?: boolean;
  /** Redis value type: 'string' | 'hash' | 'list' | 'set'. (Named keyType — `type` is the discriminator.) */
  keyType?: string;
  valueEquals?: string;
}

export interface RedisKeysCheck extends BaseCheck {
  type: 'redisKeys';
  cache?: string;
  minCount?: number;
}

export type Check =
  | AppExistsCheck
  | SettingCheck
  | DeployedCheck
  | ArtifactCheck
  | PipelineGoalCheck
  | InvokeCheck
  | SwapCheck
  | YamlContainsCheck
  | YamlNotContainsCheck
  | SecretScanCheck
  | BlobContainerCheck
  | BlobCheck
  | SbQueueCheck
  | SbTopicCheck
  | EventHubCheck
  | KeyVaultCheck
  | FunctionInvokedCheck
  | VaultReferenceCheck
  | CosmosDbCheck
  | CosmosContainerCheck
  | CosmosItemCheck
  | TableCheck
  | TableEntityCheck
  | SqlDbCheck
  | SqlTableCheck
  | SqlRowsCheck
  | RedisKeyCheck
  | RedisKeysCheck;

/* ------------------------------------------------------------------ setup */

export interface ResetOp {
  op: 'reset';
}

export interface CreateAppOp {
  op: 'createApp';
  name: string;
  stack: string;
  runtime?: string;
  scriptRoot?: string | null;
  settings?: Record<string, string>;
  status?: 'running' | 'stopped';
  plan?: string;
}

export interface UpdateAppOp {
  op: 'updateApp';
  app: string;
  stack?: string;
  scriptRoot?: string | null;
  status?: 'running' | 'stopped';
}

export interface SetSettingOp {
  op: 'setSetting';
  app: string;
  key: string;
  value: string;
}

export interface RemoveSettingOp {
  op: 'removeSetting';
  app: string;
  key: string;
}

export interface SetRepoOp {
  op: 'setRepo';
  projectDir?: string;
  framework?: string;
  functionName?: string;
  hasRollForward?: boolean;
}

export interface SeedArtifactOp {
  op: 'seedArtifact';
  published: boolean;
  packaged: boolean;
  rootValid: boolean;
  files?: string[];
}

export interface SeedDeploymentOp {
  op: 'seedDeployment';
  app: string;
  slot: string;
  version: number;
  compatible?: boolean;
  hasMetadata?: boolean;
  source?: string;
}

export interface SetSecretOp {
  op: 'setSecret';
  name: string;
  value: string;
}

export interface SetStatusOp {
  op: 'setStatus';
  app: string;
  status: 'running' | 'stopped';
}

export interface SetPlanOp {
  op: 'setPlan';
  app: string;
  plan: string;
}

export interface AssignIdentityOp {
  op: 'assignIdentity';
  app: string;
}

export interface AddFunctionOp {
  op: 'addFunction';
  app: string;
  name: string;
  methods?: string[];
  trigger?: string;
}

export interface CreateContainerOp {
  op: 'createContainer';
  name: string;
  publicAccess?: 'off' | 'blob' | 'container';
}

export interface SeedBlobOp {
  op: 'seedBlob';
  container: string;
  name: string;
  content: string;
  contentType?: string;
}

export interface CreateSbQueueOp {
  op: 'createSbQueue';
  name: string;
}

export interface CreateSbTopicOp {
  op: 'createSbTopic';
  name: string;
  subscriptions?: string[];
}

export interface SeedSbMessageOp {
  op: 'seedSbMessage';
  queue?: string;
  topic?: string;
  subscription?: string;
  body: string;
}

export interface CreateEventHubOp {
  op: 'createEventHub';
  name: string;
  partitions?: number;
}

export interface SeedEventOp {
  op: 'seedEvent';
  hub: string;
  body: string;
  partitionKey?: string;
}

export interface CreateKeyVaultOp {
  op: 'createKeyVault';
  name: string;
  policies?: VaultPolicy[];
}

export interface SetVaultSecretOp {
  op: 'setVaultSecret';
  vault: string;
  name: string;
  value: string;
}

export interface GrantVaultAccessOp {
  op: 'grantVaultAccess';
  vault: string;
  principal: string;
  permissions: string[];
}

export interface CreateCosmosDbOp {
  op: 'createCosmosDb';
  name: string;
}

export interface CreateCosmosContainerOp {
  op: 'createCosmosContainer';
  db: string;
  name: string;
  partitionKeyPath?: string;
}

export interface SeedCosmosItemOp {
  op: 'seedCosmosItem';
  db: string;
  container: string;
  id: string;
  partitionKey: string;
  body: string;
}

export interface CreateTableOp {
  op: 'createTable';
  name: string;
}

export interface SeedTableEntityOp {
  op: 'seedTableEntity';
  table: string;
  partitionKey: string;
  rowKey: string;
  properties?: Record<string, string>;
}

export interface CreateSqlDbOp {
  op: 'createSqlDb';
  name: string;
}

export interface CreateSqlTableOp {
  op: 'createSqlTable';
  db: string;
  name: string;
  columns: SqlColumn[];
}

export interface SeedSqlRowOp {
  op: 'seedSqlRow';
  db: string;
  table: string;
  row: Record<string, string>;
}

export interface CreateRedisCacheOp {
  op: 'createRedisCache';
  name: string;
}

export type SetupOp =
  | ResetOp
  | CreateAppOp
  | UpdateAppOp
  | SetSettingOp
  | RemoveSettingOp
  | SetRepoOp
  | SeedArtifactOp
  | SeedDeploymentOp
  | SetSecretOp
  | SetStatusOp
  | SetPlanOp
  | AssignIdentityOp
  | AddFunctionOp
  | CreateContainerOp
  | SeedBlobOp
  | CreateSbQueueOp
  | CreateSbTopicOp
  | SeedSbMessageOp
  | CreateEventHubOp
  | SeedEventOp
  | CreateKeyVaultOp
  | SetVaultSecretOp
  | GrantVaultAccessOp
  | CreateCosmosDbOp
  | CreateCosmosContainerOp
  | SeedCosmosItemOp
  | CreateTableOp
  | SeedTableEntityOp
  | CreateSqlDbOp
  | CreateSqlTableOp
  | SeedSqlRowOp
  | CreateRedisCacheOp;

export interface AppDraft {
  name: string;
  stack: string;
  runtime?: string;
  scriptRoot?: string | null;
  settings?: Record<string, string>;
}

export interface AppPatch {
  stack?: string;
  scriptRoot?: string | null;
  status?: 'running' | 'stopped';
}

/* ------------------------------------------------------------------ content */

export interface LessonTaskCreateApp {
  kind: 'create-app';
  defaults: AppDraft;
}

export interface LessonTaskSetSetting {
  kind: 'set-setting';
  app?: string;
  key: string;
  value?: string;
  placeholder?: string;
}

export interface LessonTaskRunPipeline {
  kind: 'run-pipeline';
}

export interface LessonTaskEditYaml {
  kind: 'edit-yaml';
  focus?: string;
}

export interface LessonTaskInvoke {
  kind: 'invoke';
  app?: string;
  function?: string;
  name?: string;
  slot?: string;
}

export interface LessonTaskSwap {
  kind: 'swap';
  app?: string;
}

export interface LessonTaskCli {
  kind: 'cli';
  placeholder?: string;
}

export type LessonTask =
  | LessonTaskCreateApp
  | LessonTaskSetSetting
  | LessonTaskRunPipeline
  | LessonTaskEditYaml
  | LessonTaskInvoke
  | LessonTaskSwap
  | LessonTaskCli;

export interface LessonStep {
  id: string;
  title: string;
  text: string;
  tip?: string;
  hint?: string;
  info?: boolean;
  task?: LessonTask;
  check?: Check | Check[];
  after?: string;
}

export interface Lesson {
  id: string;
  title: string;
  blurb: string;
  icon: string;
  level: 'intro' | 'core' | 'ops';
  setup: SetupOp[];
  yaml?: string;
  steps: LessonStep[];
}

export interface Challenge {
  id: string;
  title: string;
  theme: string;
  blurb: string;
  symptom: string;
  icon: string;
  level: 'intro' | 'core' | 'ops';
  setup: SetupOp[];
  yaml: string;
  goal: Check[];
  hints: string[];
  solution: { text: string[]; yaml?: string; ops?: SetupOp[] };
  explain: string;
}

export interface LabTemplate {
  id: string;
  title: string;
  blurb: string;
  icon: string;
  setup: SetupOp[];
  yaml: string;
}

export interface ReferenceCard {
  id: string;
  title: string;
  icon: string;
  summary: string;
  body: string; // simple markdown-ish: paragraphs, `code`, - lists, ### headings
}

export interface ReferenceSection {
  id: string;
  title: string;
  icon: string;
  cards: ReferenceCard[];
}
