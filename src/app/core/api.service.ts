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
}
