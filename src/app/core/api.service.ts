import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  AppDraft,
  AppPatch,
  Check,
  CheckResult,
  CliResult,
  CosmosItem,
  EhEvent,
  InvokeResult,
  LabState,
  PipelineRun,
  SbMessage,
  SetupOp,
  TableEntity,
} from './models';

export interface PipelineRunResponse {
  run: PipelineRun;
  state: LabState;
}

export interface InvokeResponse {
  result: InvokeResult;
  state: LabState;
}

export interface CheckResponse {
  passed: boolean;
  results: CheckResult[];
}

/* Data-plane payloads (SPEC §7). `state` is optional: the contract returns
   only the payload for receive/read/show/fire, but a state field is accepted
   when present so LabStore can avoid an extra refresh. */
export interface SbPurgeResponse {
  purged: number;
  state?: LabState;
}

export interface SbReceiveResponse {
  messages: SbMessage[];
  state?: LabState;
}

export interface EhReadResponse {
  events: EhEvent[];
  nextOffset: number;
  state?: LabState;
}

export interface KvSecretShowResponse {
  name: string;
  value: string;
  version: number;
  enabled: boolean;
}

export interface TriggerFireResponse {
  status: number;
  body: string;
  invocations: number;
  state?: LabState;
}

/* Cosmos DB + Table Storage payloads (SPEC §8). Mutations return the full
   LabState; read endpoints return only the payload below. `state` is
   optional: accepted when present so LabStore can avoid an extra refresh. */
export interface CosmosQueryResponse {
  items: CosmosItem[];
  count: number;
  state?: LabState;
}

export interface CosmosItemResponse {
  item: CosmosItem;
  state?: LabState;
}

export interface TableListResponse {
  entities: TableEntity[];
  state?: LabState;
}

export interface TableEntityResponse {
  entity: TableEntity;
  state?: LabState;
}

/* Azure SQL + Azure Cache for Redis payloads (SPEC §9). Exec endpoints return
   the payload below; `state` is optional: accepted when present so LabStore
   can avoid an extra refresh. */
export interface SqlExecResponse {
  columns: string[] | null;
  rows: Record<string, string>[] | null;
  affected: number;
  state?: LabState;
}

export interface RedisExecResponse {
  result: string;
  state?: LabState;
}

/* ------------------------------------------------------------ REAL bridge */
/* Payloads for /api/real/* (SPEC §10). Shapes are intentionally tolerant:
   list items carry extra emulator fields we pass through via the index
   signature, and server/queue/hub items are matched by `name` or `id`. */

export interface RealStatus {
  reachable: boolean;
  account?: string;
  endpoint?: string;
  uiUrl?: string;
  azCli?: string | boolean;
  version?: string;
  [key: string]: unknown;
}

export type RealMutationResponse = Record<string, unknown>;

export interface RealNamedInfo {
  name?: string;
  id?: string;
  [key: string]: unknown;
}

export interface RealBlobContainerInfo {
  name: string;
  lastModified?: string;
  [key: string]: unknown;
}

export interface RealBlobContainersResponse {
  containers: RealBlobContainerInfo[];
}

export interface RealBlobInfo {
  name: string;
  size?: number;
  lastModified?: string;
  [key: string]: unknown;
}

export interface RealBlobsResponse {
  blobs: RealBlobInfo[];
}

export interface RealBlobContentResponse {
  name: string;
  content: string;
  size?: number;
  lastModified?: string;
  [key: string]: unknown;
}

export interface RealTablesResponse {
  tables: RealNamedInfo[];
}

export interface RealTableEntityInfo {
  partitionKey: string;
  rowKey: string;
  properties: Record<string, unknown>;
  [key: string]: unknown;
}

export interface RealTableEntitiesResponse {
  entities: RealTableEntityInfo[];
}

export interface RealKvVaultsResponse {
  vaults: RealNamedInfo[];
}

export interface RealKvSecretsResponse {
  secrets: RealNamedInfo[];
}

export interface RealKvSecretResponse {
  name: string;
  value: string;
  [key: string]: unknown;
}

export interface RealCosmosDbInfo {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface RealCosmosDbsResponse {
  databases: RealCosmosDbInfo[];
}

export interface RealCosmosContainerInfo {
  id: string;
  name?: string;
  partitionKeyPath?: string;
  [key: string]: unknown;
}

export interface RealCosmosContainersResponse {
  containers: RealCosmosContainerInfo[];
}

export interface RealCosmosItemInfo {
  id: string;
  partitionKey?: string;
  body?: unknown;
  [key: string]: unknown;
}

export interface RealCosmosItemsResponse {
  items: RealCosmosItemInfo[];
  count: number;
}

export interface RealDeployResponse {
  steps: string[];
  invoked?: { status: number; body: string };
}

export interface RealInvokeResponse {
  status: number;
  body: string;
  [key: string]: unknown;
}

export interface RealDbServerInput {
  name: string;
  adminUser: string;
  adminPassword: string;
  version?: string;
}

export interface RealServersResponse {
  servers: RealNamedInfo[];
}

export interface RealConnectResponse {
  host?: string;
  port?: number | string;
  uri?: string;
  [key: string]: unknown;
}

export interface RealQueryResponse {
  raw?: string;
  columns?: string[];
  rows?: unknown;
  [key: string]: unknown;
}

export interface RealRedisCachesResponse {
  caches: RealNamedInfo[];
}

export interface RealRedisExecResponse {
  result: string;
}

export interface RealSbPeekMessage {
  sequenceNumber?: number | string;
  body: string;
  enqueuedAt?: string;
  deliveryCount?: number;
  [key: string]: unknown;
}

export interface RealSbReceived {
  lockToken?: string;
  body?: string;
  deliveryCount?: number;
  enqueuedAt?: string;
  sequenceNumber?: number | string;
  [key: string]: unknown;
}

/** Receive returns the locked message directly, wrapped, or null when empty. */
export type RealSbReceiveResponse = RealSbReceived | { message?: RealSbReceived | null } | null;

export interface RealSbPeekResponse {
  messages: RealSbPeekMessage[];
}

export interface RealSbQueuesResponse {
  queues: RealNamedInfo[];
}

export interface RealSbTopicInfo extends RealNamedInfo {
  subscriptions?: Array<RealNamedInfo | string>;
}

export interface RealSbTopicsResponse {
  topics: RealSbTopicInfo[];
}

export interface RealEhHubsResponse {
  hubs: RealNamedInfo[];
}

export interface RealEhEventInfo {
  partitionId?: number | string;
  offset?: number | string;
  sequenceNumber?: number | string;
  body: string;
  enqueuedAt?: string;
  [key: string]: unknown;
}

export interface RealEhEventsResponse {
  events: RealEhEventInfo[];
}

/** Wire shape for SQL exec. The brief specifies a flat payload
 *  `{columns, rows, affected}`, while the in-flight backend wraps it as
 *  `{result: {columns, rows, affected}, state}` — `sqlExec` normalizes both
 *  to `SqlExecResponse` (with `state` lifted to the top level). */
interface SqlExecWireResponse {
  columns?: string[] | null;
  rows?: Record<string, string>[] | null;
  affected?: number;
  result?: {
    columns: string[] | null;
    rows: Record<string, string>[] | null;
    affected: number;
  } | null;
  state?: LabState;
}

/** Typed wrapper around every endpoint in SPEC §3. All HTTP goes through here. */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private static readonly BASE = '/api';

  private async request<T>(promise: Promise<T>): Promise<T> {
    try {
      return await promise;
    } catch (err) {
      throw new Error(ApiService.message(err));
    }
  }

  private static message(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      const body = err.error as { error?: string | { message?: string }; message?: string } | null;
      if (typeof body?.error === 'string') return body.error;
      if (body?.error && typeof body.error === 'object' && body.error.message) return body.error.message;
      if (body?.message) return body.message;
      if (err.status === 0) return 'Cannot reach the API. Start it with `npm run api` (port 5080).';
      return `Request failed (HTTP ${err.status}).`;
    }
    return err instanceof Error ? err.message : 'Unexpected error.';
  }

  health(): Promise<boolean> {
    return firstValueFrom(this.http.get<{ ok: boolean }>(`${ApiService.BASE}/health`))
      .then((r) => r.ok)
      .catch(() => false);
  }

  getState(): Promise<LabState> {
    return this.request(firstValueFrom(this.http.get<LabState>(`${ApiService.BASE}/state`)));
  }

  reset(): Promise<LabState> {
    return this.request(firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/lab/reset`, {})));
  }

  setup(ops: SetupOp[]): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/lab/setup`, { ops })),
    );
  }

  createApp(draft: AppDraft): Promise<LabState> {
    return this.request(firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/apps`, draft)));
  }

  updateApp(name: string, patch: AppPatch): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.patch<LabState>(`${ApiService.BASE}/apps/${encodeURIComponent(name)}`, patch)),
    );
  }

  setSetting(app: string, key: string, value: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.put<LabState>(
          `${ApiService.BASE}/apps/${encodeURIComponent(app)}/settings/${encodeURIComponent(key)}`,
          { value },
        ),
      ),
    );
  }

  removeSetting(app: string, key: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.delete<LabState>(
          `${ApiService.BASE}/apps/${encodeURIComponent(app)}/settings/${encodeURIComponent(key)}`,
        ),
      ),
    );
  }

  deploy(app: string, slot = 'production'): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/apps/${encodeURIComponent(app)}/deploy`, { slot }),
      ),
    );
  }

  swap(app: string, source: string, target: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/apps/${encodeURIComponent(app)}/swap`, { source, target }),
      ),
    );
  }

  invoke(app: string, fn: string, name?: string, slot?: string): Promise<InvokeResponse> {
    let params = new HttpParams();
    if (name) params = params.set('name', name);
    if (slot) params = params.set('slot', slot);
    return this.request(
      firstValueFrom(
        this.http.get<InvokeResponse>(
          `${ApiService.BASE}/apps/${encodeURIComponent(app)}/invoke/${encodeURIComponent(fn)}`,
          { params },
        ),
      ),
    );
  }

  runPipeline(yaml: string): Promise<PipelineRunResponse> {
    return this.request(
      firstValueFrom(this.http.post<PipelineRunResponse>(`${ApiService.BASE}/pipeline/run`, { yaml })),
    );
  }

  check(checks: Check[], yaml: string): Promise<CheckResponse> {
    return this.request(
      firstValueFrom(this.http.post<CheckResponse>(`${ApiService.BASE}/check`, { checks, yaml })),
    );
  }

  cli(command: string): Promise<CliResult> {
    return this.request(firstValueFrom(this.http.post<CliResult>(`${ApiService.BASE}/cli`, { command })));
  }

  /* ---------------------------------------------------------- blob storage */

  createContainer(name: string, publicAccess?: 'off' | 'blob' | 'container'): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/storage/containers`, { name, publicAccess }),
      ),
    );
  }

  uploadBlob(container: string, name: string, content: string, contentType?: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/storage/containers/${encodeURIComponent(container)}/blobs`,
          { name, content, contentType },
        ),
      ),
    );
  }

  deleteBlob(container: string, blob: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.delete<LabState>(
          `${ApiService.BASE}/storage/containers/${encodeURIComponent(container)}/blobs/${encodeURIComponent(blob)}`,
        ),
      ),
    );
  }

  /* ------------------------------------------------------------- service bus */

  createSbQueue(name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/sb/queues`, { name })),
    );
  }

  createSbTopic(name: string, subscriptions?: string[]): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/sb/topics`, {
          name,
          subscriptions: subscriptions && subscriptions.length > 0 ? subscriptions : undefined,
        }),
      ),
    );
  }

  sbSendQueue(queue: string, body: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}/messages`,
          { body },
        ),
      ),
    );
  }

  sbReceiveQueue(queue: string, max?: number): Promise<SbReceiveResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<SbReceiveResponse>(
          `${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}/receive`,
          { max },
        ),
      ),
    );
  }

  sbCompleteQueue(queue: string, lockToken: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}/complete`,
          { lockToken },
        ),
      ),
    );
  }

  sbAbandonQueue(queue: string, lockToken: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}/abandon`,
          { lockToken },
        ),
      ),
    );
  }

  sbSendTopic(topic: string, body: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/messages`,
          { body },
        ),
      ),
    );
  }

  sbReceiveTopicSubscription(
    topic: string,
    subscription: string,
    max?: number,
  ): Promise<SbReceiveResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<SbReceiveResponse>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}/receive`,
          { max },
        ),
      ),
    );
  }

  sbCompleteTopicSubscription(topic: string, subscription: string, lockToken: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}/complete`,
          { lockToken },
        ),
      ),
    );
  }

  sbAbandonTopicSubscription(topic: string, subscription: string, lockToken: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}/abandon`,
          { lockToken },
        ),
      ),
    );
  }

  /* ------------------------------------------- service bus explorer extras */

  sbPurgeQueue(queue: string): Promise<SbPurgeResponse> {
    return this.request(
      firstValueFrom(this.http.post<SbPurgeResponse>(`${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}/purge`, {})),
    );
  }

  sbPurgeTopicSubscription(topic: string, subscription: string): Promise<SbPurgeResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<SbPurgeResponse>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}/purge`,
          {},
        ),
      ),
    );
  }

  sbResendDeadLetterQueue(queue: string, messageId: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}/deadletters/${encodeURIComponent(messageId)}/resend`,
          {},
        ),
      ),
    );
  }

  sbResendDeadLetterTopicSubscription(topic: string, subscription: string, messageId: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}/deadletters/${encodeURIComponent(messageId)}/resend`,
          {},
        ),
      ),
    );
  }

  sbCreateSubscription(topic: string, name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions`, { name }),
      ),
    );
  }

  sbDeleteQueue(queue: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.delete<LabState>(`${ApiService.BASE}/sb/queues/${encodeURIComponent(queue)}`)),
    );
  }

  sbDeleteTopic(topic: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.delete<LabState>(`${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}`)),
    );
  }

  sbDeleteTopicSubscription(topic: string, subscription: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.delete<LabState>(
          `${ApiService.BASE}/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}`,
        ),
      ),
    );
  }

  /* -------------------------------------------------------------- event hubs */

  createEventHub(name: string, partitions?: number): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/eh/hubs`, { name, partitions })),
    );
  }

  ehSend(hub: string, body: string, partitionKey?: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/eh/hubs/${encodeURIComponent(hub)}/events`, {
          body,
          partitionKey: partitionKey ? partitionKey : undefined,
        }),
      ),
    );
  }

  ehRead(hub: string, group?: string, count?: number): Promise<EhReadResponse> {
    let params = new HttpParams();
    if (group) params = params.set('group', group);
    if (count !== undefined && count !== null) params = params.set('count', String(count));
    return this.request(
      firstValueFrom(
        this.http.get<EhReadResponse>(`${ApiService.BASE}/eh/hubs/${encodeURIComponent(hub)}/events`, {
          params,
        }),
      ),
    );
  }

  /* --------------------------------------------------------------- key vault */

  createKeyVault(name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/keyvaults`, { name })),
    );
  }

  kvSetSecret(vault: string, secret: string, value: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.put<LabState>(
          `${ApiService.BASE}/keyvaults/${encodeURIComponent(vault)}/secrets/${encodeURIComponent(secret)}`,
          { value },
        ),
      ),
    );
  }

  kvShowSecret(vault: string, secret: string, principal?: string): Promise<KvSecretShowResponse> {
    let params = new HttpParams();
    if (principal) params = params.set('principal', principal);
    return this.request(
      firstValueFrom(
        this.http.get<KvSecretShowResponse>(
          `${ApiService.BASE}/keyvaults/${encodeURIComponent(vault)}/secrets/${encodeURIComponent(secret)}`,
          { params },
        ),
      ),
    );
  }

  kvGrant(vault: string, principal: string, permissions: string[]): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/keyvaults/${encodeURIComponent(vault)}/policies`,
          { principal, permissions },
        ),
      ),
    );
  }

  /* ------------------------------------------------------- function apps §7.5 */

  addFunction(app: string, name: string, trigger?: string, methods?: string[]): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/apps/${encodeURIComponent(app)}/functions`, {
          name,
          methods,
          trigger,
        }),
      ),
    );
  }

  assignIdentity(app: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/apps/${encodeURIComponent(app)}/identity/assign`, {}),
      ),
    );
  }

  fireTrigger(app: string, fn: string): Promise<TriggerFireResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<TriggerFireResponse>(
          `${ApiService.BASE}/apps/${encodeURIComponent(app)}/triggers/${encodeURIComponent(fn)}/fire`,
          {},
        ),
      ),
    );
  }

  /* ------------------------------------------------- cosmos db + tables (§8) */

  /**
   * Like `request`, but preserves the HTTP status on the thrown Error
   * (`(err as { status?: number }).status`) so LabStore can tell a 404
   * "not found — return null quietly" apart from a real failure. Only used
   * by the new single-item/entity GETs; existing methods keep `request`.
   */
  private async requestWithStatus<T>(promise: Promise<T>): Promise<T> {
    try {
      return await promise;
    } catch (err) {
      const wrapped = new Error(ApiService.message(err)) as Error & { status?: number };
      if (err instanceof HttpErrorResponse) wrapped.status = err.status;
      throw wrapped;
    }
  }

  cosmosCreateDb(name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/cosmos/dbs`, { name })),
    );
  }

  cosmosCreateContainer(db: string, name: string, partitionKeyPath?: string): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/cosmos/dbs/${encodeURIComponent(db)}/containers`, {
          name,
          partitionKeyPath: partitionKeyPath ? partitionKeyPath : undefined,
        }),
      ),
    );
  }

  cosmosCreateItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
    body: string,
    upsert?: boolean,
  ): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(
          `${ApiService.BASE}/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items`,
          { id, partitionKey, body, upsert: upsert ? true : undefined },
        ),
      ),
    );
  }

  cosmosGetItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
  ): Promise<CosmosItemResponse> {
    const params = new HttpParams().set('partitionKey', partitionKey);
    return this.requestWithStatus(
      firstValueFrom(
        this.http.get<CosmosItemResponse>(
          `${ApiService.BASE}/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/${encodeURIComponent(id)}`,
          { params },
        ),
      ),
    );
  }

  /** PUT replace/upsert: overwrites (creating when absent), 412 on stale ifMatch. */
  cosmosReplaceItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
    body: string,
    ifMatch?: string,
  ): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.put<LabState>(
          `${ApiService.BASE}/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/${encodeURIComponent(id)}`,
          { partitionKey, body, ifMatch: ifMatch ? ifMatch : undefined },
        ),
      ),
    );
  }

  cosmosDeleteItem(db: string, container: string, id: string, partitionKey: string): Promise<LabState> {
    const params = new HttpParams().set('partitionKey', partitionKey);
    return this.request(
      firstValueFrom(
        this.http.delete<LabState>(
          `${ApiService.BASE}/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/${encodeURIComponent(id)}`,
          { params },
        ),
      ),
    );
  }

  cosmosQuery(db: string, container: string, where?: string): Promise<CosmosQueryResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<CosmosQueryResponse>(
          `${ApiService.BASE}/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/query`,
          { where: where ? where : undefined },
        ),
      ),
    );
  }

  createTable(name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/tables`, { name })),
    );
  }

  tableUpsertEntity(
    table: string,
    partitionKey: string,
    rowKey: string,
    properties: Record<string, string>,
    upsert?: boolean,
    ifMatch?: string,
  ): Promise<LabState> {
    return this.request(
      firstValueFrom(
        this.http.post<LabState>(`${ApiService.BASE}/tables/${encodeURIComponent(table)}/entities`, {
          partitionKey,
          rowKey,
          properties,
          upsert: upsert ? true : undefined,
          ifMatch: ifMatch ? ifMatch : undefined,
        }),
      ),
    );
  }

  tableGetEntity(table: string, partitionKey: string, rowKey: string): Promise<TableEntityResponse> {
    const params = new HttpParams().set('partitionKey', partitionKey);
    return this.requestWithStatus(
      firstValueFrom(
        this.http.get<TableEntityResponse>(
          `${ApiService.BASE}/tables/${encodeURIComponent(table)}/entities/${encodeURIComponent(rowKey)}`,
          { params },
        ),
      ),
    );
  }

  tableDeleteEntity(table: string, partitionKey: string, rowKey: string): Promise<LabState> {
    const params = new HttpParams().set('partitionKey', partitionKey);
    return this.request(
      firstValueFrom(
        this.http.delete<LabState>(
          `${ApiService.BASE}/tables/${encodeURIComponent(table)}/entities/${encodeURIComponent(rowKey)}`,
          { params },
        ),
      ),
    );
  }

  tableListEntities(table: string, partitionKey?: string): Promise<TableListResponse> {
    let params = new HttpParams();
    if (partitionKey) params = params.set('partitionKey', partitionKey);
    return this.request(
      firstValueFrom(
        this.http.get<TableListResponse>(`${ApiService.BASE}/tables/${encodeURIComponent(table)}/entities`, {
          params,
        }),
      ),
    );
  }

  /* ------------------------------------------------ azure sql + redis (§9) */

  sqlCreateDb(name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/sql/dbs`, { name })),
    );
  }

  sqlExec(db: string, sql: string): Promise<SqlExecResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<SqlExecWireResponse>(`${ApiService.BASE}/sql/dbs/${encodeURIComponent(db)}/exec`, { sql }),
      ),
    ).then((raw) => {
      const inner = raw.result ?? raw;
      return {
        columns: inner.columns ?? null,
        rows: inner.rows ?? null,
        affected: inner.affected ?? 0,
        state: raw.state,
      };
    });
  }

  redisCreateCache(name: string): Promise<LabState> {
    return this.request(
      firstValueFrom(this.http.post<LabState>(`${ApiService.BASE}/redis/caches`, { name })),
    );
  }

  redisExec(cache: string, command: string): Promise<RedisExecResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RedisExecResponse>(
          `${ApiService.BASE}/redis/caches/${encodeURIComponent(cache)}/exec`,
          { command },
        ),
      ),
    );
  }

  /* ---------------------------------------------------------- REAL bridge */
  // Talks to the /api/real/* bridge on :5080, which forwards to the real
  // floci-az emulator on :4577. A 503 `{error}` (sidecar/env not enabled)
  // surfaces verbatim through `request()` — that message is informative.

  realStatus(): Promise<RealStatus> {
    return this.request(firstValueFrom(this.http.get<RealStatus>(`${ApiService.BASE}/real/status`)));
  }

  /* blob */
  realBlobContainers(): Promise<RealBlobContainersResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealBlobContainersResponse>(`${ApiService.BASE}/real/blob/containers`)),
    );
  }

  realCreateContainer(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/blob/containers`, { name })),
    );
  }

  realUploadBlob(container: string, name: string, content: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/blob/containers/${encodeURIComponent(container)}/upload`,
          { name, content },
        ),
      ),
    );
  }

  realListBlobs(container: string): Promise<RealBlobsResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealBlobsResponse>(
          `${ApiService.BASE}/real/blob/containers/${encodeURIComponent(container)}/blobs`,
        ),
      ),
    );
  }

  realReadBlob(container: string, blob: string): Promise<RealBlobContentResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealBlobContentResponse>(
          `${ApiService.BASE}/real/blob/containers/${encodeURIComponent(container)}/blobs/${encodeURIComponent(blob)}`,
        ),
      ),
    );
  }

  realDeleteBlob(container: string, blob: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.delete<RealMutationResponse>(
          `${ApiService.BASE}/real/blob/containers/${encodeURIComponent(container)}/blobs/${encodeURIComponent(blob)}`,
        ),
      ),
    );
  }

  realDeleteContainer(container: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.delete<RealMutationResponse>(
          `${ApiService.BASE}/real/blob/containers/${encodeURIComponent(container)}`,
        ),
      ),
    );
  }

  /* table */
  realListTables(): Promise<RealTablesResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealTablesResponse>(`${ApiService.BASE}/real/table/tables`)),
    );
  }

  realCreateTable(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/table/tables`, { name })),
    );
  }

  realUpsertTableEntity(
    table: string,
    partitionKey: string,
    rowKey: string,
    properties: Record<string, unknown>,
  ): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/table/tables/${encodeURIComponent(table)}/entities`,
          { partitionKey, rowKey, properties },
        ),
      ),
    );
  }

  realListTableEntities(table: string, pk?: string): Promise<RealTableEntitiesResponse> {
    let params = new HttpParams();
    if (pk) params = params.set('pk', pk);
    return this.request(
      firstValueFrom(
        this.http.get<RealTableEntitiesResponse>(
          `${ApiService.BASE}/real/table/tables/${encodeURIComponent(table)}/entities`,
          { params },
        ),
      ),
    );
  }

  realDeleteTableEntity(table: string, pk: string, rowKey: string): Promise<RealMutationResponse> {
    const params = new HttpParams().set('pk', pk);
    return this.request(
      firstValueFrom(
        this.http.delete<RealMutationResponse>(
          `${ApiService.BASE}/real/table/tables/${encodeURIComponent(table)}/entities/${encodeURIComponent(rowKey)}`,
          { params },
        ),
      ),
    );
  }

  /* key vault */
  realListKvVaults(): Promise<RealKvVaultsResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealKvVaultsResponse>(`${ApiService.BASE}/real/kv/vaults`)),
    );
  }

  realCreateKvVault(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/kv/vaults`, { name })),
    );
  }

  realSetKvSecret(vault: string, secret: string, value: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.put<RealMutationResponse>(
          `${ApiService.BASE}/real/kv/vaults/${encodeURIComponent(vault)}/secrets/${encodeURIComponent(secret)}`,
          { value },
        ),
      ),
    );
  }

  realGetKvSecret(vault: string, secret: string): Promise<RealKvSecretResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealKvSecretResponse>(
          `${ApiService.BASE}/real/kv/vaults/${encodeURIComponent(vault)}/secrets/${encodeURIComponent(secret)}`,
        ),
      ),
    );
  }

  realListKvSecrets(vault: string): Promise<RealKvSecretsResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealKvSecretsResponse>(
          `${ApiService.BASE}/real/kv/vaults/${encodeURIComponent(vault)}/secrets`,
        ),
      ),
    );
  }

  /* cosmos */
  realListCosmosDbs(): Promise<RealCosmosDbsResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealCosmosDbsResponse>(`${ApiService.BASE}/real/cosmos/dbs`)),
    );
  }

  realCreateCosmosDb(id: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/cosmos/dbs`, { id })),
    );
  }

  realListCosmosContainers(db: string): Promise<RealCosmosContainersResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealCosmosContainersResponse>(
          `${ApiService.BASE}/real/cosmos/dbs/${encodeURIComponent(db)}/containers`,
        ),
      ),
    );
  }

  realCreateCosmosContainer(
    db: string,
    id: string,
    partitionKeyPath?: string,
  ): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/cosmos/dbs/${encodeURIComponent(db)}/containers`,
          { id, partitionKeyPath: partitionKeyPath ? partitionKeyPath : undefined },
        ),
      ),
    );
  }

  realCreateCosmosItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
    body: string,
    upsert?: boolean,
  ): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items`,
          { id, partitionKey, body, upsert: upsert ? true : undefined },
        ),
      ),
    );
  }

  realGetCosmosItem(
    db: string,
    container: string,
    id: string,
    pk: string,
  ): Promise<RealCosmosItemInfo> {
    const params = new HttpParams().set('pk', pk);
    return this.request(
      firstValueFrom(
        this.http.get<RealCosmosItemInfo>(
          `${ApiService.BASE}/real/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/${encodeURIComponent(id)}`,
          { params },
        ),
      ),
    );
  }

  realDeleteCosmosItem(
    db: string,
    container: string,
    id: string,
    pk: string,
  ): Promise<RealMutationResponse> {
    const params = new HttpParams().set('pk', pk);
    return this.request(
      firstValueFrom(
        this.http.delete<RealMutationResponse>(
          `${ApiService.BASE}/real/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/${encodeURIComponent(id)}`,
          { params },
        ),
      ),
    );
  }

  realQueryCosmosItems(db: string, container: string, sql?: string): Promise<RealCosmosItemsResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealCosmosItemsResponse>(
          `${ApiService.BASE}/real/cosmos/dbs/${encodeURIComponent(db)}/containers/${encodeURIComponent(container)}/items/query`,
          { sql: sql ? sql : undefined },
        ),
      ),
    );
  }

  /* functions */
  realDeployFunction(appName: string): Promise<RealDeployResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealDeployResponse>(`${ApiService.BASE}/real/functions/deploy`, { appName }),
      ),
    );
  }

  realInvokeFunction(app: string, fn: string, name?: string): Promise<RealInvokeResponse> {
    let params = new HttpParams();
    if (name) params = params.set('name', name);
    return this.request(
      firstValueFrom(
        this.http.get<RealInvokeResponse>(
          `${ApiService.BASE}/real/functions/invoke/${encodeURIComponent(app)}/${encodeURIComponent(fn)}`,
          { params },
        ),
      ),
    );
  }

  /* postgres + mysql (same shape) */
  realCreatePostgresServer(input: RealDbServerInput): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/postgres/servers`, input)),
    );
  }

  realListPostgresServers(): Promise<RealServersResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealServersResponse>(`${ApiService.BASE}/real/postgres/servers`)),
    );
  }

  realPostgresConnect(name: string): Promise<RealConnectResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealConnectResponse>(
          `${ApiService.BASE}/real/postgres/servers/${encodeURIComponent(name)}/connect`,
        ),
      ),
    );
  }

  realPostgresQuery(name: string, sql: string, database?: string): Promise<RealQueryResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealQueryResponse>(
          `${ApiService.BASE}/real/postgres/servers/${encodeURIComponent(name)}/query`,
          { sql, database: database ? database : undefined },
        ),
      ),
    );
  }

  realCreateMysqlServer(input: RealDbServerInput): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/mysql/servers`, input)),
    );
  }

  realListMysqlServers(): Promise<RealServersResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealServersResponse>(`${ApiService.BASE}/real/mysql/servers`)),
    );
  }

  realMysqlConnect(name: string): Promise<RealConnectResponse> {
    return this.request(
      firstValueFrom(
        this.http.get<RealConnectResponse>(
          `${ApiService.BASE}/real/mysql/servers/${encodeURIComponent(name)}/connect`,
        ),
      ),
    );
  }

  realMysqlQuery(name: string, sql: string, database?: string): Promise<RealQueryResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealQueryResponse>(
          `${ApiService.BASE}/real/mysql/servers/${encodeURIComponent(name)}/query`,
          { sql, database: database ? database : undefined },
        ),
      ),
    );
  }

  /* azure sql */
  realCreateSqlServer(input: RealDbServerInput): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/sql/servers`, input)),
    );
  }

  realListSqlServers(): Promise<RealServersResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealServersResponse>(`${ApiService.BASE}/real/sql/servers`)),
    );
  }

  realCreateSqlDatabase(server: string, name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/sql/servers/${encodeURIComponent(server)}/databases`,
          { name },
        ),
      ),
    );
  }

  realSqlQuery(server: string, sql: string, database: string): Promise<RealQueryResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealQueryResponse>(
          `${ApiService.BASE}/real/sql/servers/${encodeURIComponent(server)}/query`,
          { sql, database },
        ),
      ),
    );
  }

  /* redis */
  realCreateRedisCache(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/redis/caches`, { name })),
    );
  }

  realListRedisCaches(): Promise<RealRedisCachesResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealRedisCachesResponse>(`${ApiService.BASE}/real/redis/caches`)),
    );
  }

  realRedisExec(cache: string, command: string): Promise<RealRedisExecResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealRedisExecResponse>(
          `${ApiService.BASE}/real/redis/caches/${encodeURIComponent(cache)}/exec`,
          { command },
        ),
      ),
    );
  }

  /* service bus */
  realListSbQueues(): Promise<RealSbQueuesResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealSbQueuesResponse>(`${ApiService.BASE}/real/sb/queues`)),
    );
  }

  realCreateSbQueue(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/sb/queues`, { name })),
    );
  }

  realSbSendQueue(queue: string, body: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/sb/queues/${encodeURIComponent(queue)}/send`,
          { body },
        ),
      ),
    );
  }

  realSbPeekQueue(queue: string, max?: number): Promise<RealSbPeekResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealSbPeekResponse>(
          `${ApiService.BASE}/real/sb/queues/${encodeURIComponent(queue)}/peek`,
          { max },
        ),
      ),
    );
  }

  realSbReceiveQueue(queue: string): Promise<RealSbReceiveResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealSbReceiveResponse>(
          `${ApiService.BASE}/real/sb/queues/${encodeURIComponent(queue)}/receive`,
          {},
        ),
      ),
    );
  }

  realSbCompleteQueue(queue: string, lockToken: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/sb/queues/${encodeURIComponent(queue)}/complete`,
          { lockToken },
        ),
      ),
    );
  }

  realSbAbandonQueue(queue: string, lockToken: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/sb/queues/${encodeURIComponent(queue)}/abandon`,
          { lockToken },
        ),
      ),
    );
  }

  realListSbTopics(): Promise<RealSbTopicsResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealSbTopicsResponse>(`${ApiService.BASE}/real/sb/topics`)),
    );
  }

  realCreateSbTopic(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/sb/topics`, { name })),
    );
  }

  realSbSendTopic(topic: string, body: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(
          `${ApiService.BASE}/real/sb/topics/${encodeURIComponent(topic)}/messages`,
          { body },
        ),
      ),
    );
  }

  private realSbSubscriptionBase(topic: string, subscription: string): string {
    return `${ApiService.BASE}/real/sb/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(subscription)}`;
  }

  realSbPeekSubscription(topic: string, subscription: string, max?: number): Promise<RealSbPeekResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealSbPeekResponse>(`${this.realSbSubscriptionBase(topic, subscription)}/peek`, { max })),
    );
  }

  realSbReceiveSubscription(topic: string, subscription: string): Promise<RealSbReceiveResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealSbReceiveResponse>(`${this.realSbSubscriptionBase(topic, subscription)}/receive`, {}),
      ),
    );
  }

  realSbCompleteSubscription(
    topic: string,
    subscription: string,
    lockToken: string,
  ): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(`${this.realSbSubscriptionBase(topic, subscription)}/complete`, { lockToken }),
      ),
    );
  }

  realSbAbandonSubscription(
    topic: string,
    subscription: string,
    lockToken: string,
  ): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(`${this.realSbSubscriptionBase(topic, subscription)}/abandon`, { lockToken }),
      ),
    );
  }

  /* event hubs */
  realListEhHubs(): Promise<RealEhHubsResponse> {
    return this.request(
      firstValueFrom(this.http.get<RealEhHubsResponse>(`${ApiService.BASE}/real/eh/hubs`)),
    );
  }

  realCreateEhHub(name: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/eh/hubs`, { name })),
    );
  }

  realEhSend(hub: string, body: string, partitionKey?: string): Promise<RealMutationResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealMutationResponse>(`${ApiService.BASE}/real/eh/hubs/${encodeURIComponent(hub)}/send`, {
          body,
          partitionKey: partitionKey ? partitionKey : undefined,
        }),
      ),
    );
  }

  realEhRead(hub: string, count?: number): Promise<RealEhEventsResponse> {
    return this.request(
      firstValueFrom(
        this.http.post<RealEhEventsResponse>(`${ApiService.BASE}/real/eh/hubs/${encodeURIComponent(hub)}/read`, {
          count,
        }),
      ),
    );
  }
}
