import { Injectable, inject, signal } from '@angular/core';
import {
  ApiService,
  KvSecretShowResponse,
  RealDbServerInput,
  SqlExecResponse,
  TriggerFireResponse,
} from './api.service';
import { ToastService } from './toast.service';
import {
  AppDraft,
  AppPatch,
  Check,
  CliResult,
  CosmosItem,
  EhEvent,
  InvokeResult,
  LabState,
  LogLine,
  LogLevel,
  PipelineRun,
  RunStage,
  RunStatus,
  RunStep,
  SbMessage,
  SetupOp,
  TableEntity,
  CheckResult,
} from './models';

const MAX_LOGS = 300;
const DEFAULT_YAML = `trigger: main
variables:
  appName: hello-lab
  functionName: HelloHttp
stages:
  - stage: Build
    displayName: Build & package
    steps:
      - checkout: self
      - script: dotnet publish MyFunctionApp -c Release -o publish
      - script: zip -qr fn.zip .
        workingDirectory: publish
  - stage: Deploy
    dependsOn: Build
    steps:
      - task: AzureFunctionApp@2
        inputs:
          appName: $(appName)
          package: fn.zip
          scriptRoot: /home/site/wwwroot/HelloHttp
      - task: AzureAppServiceSettings@1
        inputs:
          appName: $(appName)
          appSettings: |
            FUNCTIONS_WORKER_RUNTIME=dotnet-isolated
            AzureWebJobsStorage=$(STORAGE_CONNECTION_STRING)
  - stage: Smoke
    dependsOn: Deploy
    steps:
      - script: curl "http://localhost:4577/devstoreaccount1-functions/api/$(appName)/$(functionName)?name=CI"
`;

/**
 * Single source of truth for the lab. Components read signals and call
 * actions; they never mutate state directly. Every server mutation returns
 * the full LabState, which replaces the state signal.
 */
@Injectable({ providedIn: 'root' })
export class LabStore {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);

  private readonly _state = signal<LabState | null>(null);
  private readonly _yaml = signal<string>(DEFAULT_YAML);
  private readonly _run = signal<PipelineRun | null>(null);
  private readonly _logs = signal<LogLine[]>([]);
  private readonly _checkResults = signal<CheckResult[] | null>(null);
  private readonly _busy = signal(false);
  private readonly _running = signal(false);
  private readonly _apiOnline = signal<boolean | null>(null);

  readonly state = this._state.asReadonly();
  readonly yaml = this._yaml;
  readonly run = this._run.asReadonly();
  readonly logs = this._logs.asReadonly();
  readonly checkResults = this._checkResults.asReadonly();
  readonly busy = this._busy.asReadonly();
  readonly running = this._running.asReadonly();
  readonly apiOnline = this._apiOnline.asReadonly();

  private initialized = false;
  private runToken = 0;

  /* -------------------------------------------------------------- logging */

  log(level: LogLevel, text: string): void {
    const line: LogLine = { at: Date.now(), level, text };
    this._logs.update((logs) => {
      const next = [...logs, line];
      return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
    });
  }

  clearLogs(): void {
    this._logs.set([]);
  }

  private fail(context: string, err: unknown): Error {
    const message = err instanceof Error ? err.message : `${context} failed.`;
    this.log('error', message);
    this.toast.show(message, 'bad');
    return err instanceof Error ? err : new Error(message);
  }

  /* ----------------------------------------------------------------- init */

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const online = await this.api.health();
    this._apiOnline.set(online);
    if (!online) {
      this.log('warn', 'API not reachable on port 5080. Start it with `npm run api`.');
      return;
    }
    try {
      const state = await this.api.getState();
      this._state.set(state);
      this._run.set(state.lastRun);
      this.log('success', `Connected to Floci Lab API — account ${state.account}, ${state.apps.length} app(s).`);
    } catch (err) {
      this._apiOnline.set(false);
      this.fail('Connect', err);
    }
  }

  async refresh(): Promise<void> {
    try {
      const state = await this.api.getState();
      this._state.set(state);
      this._apiOnline.set(true);
    } catch (err) {
      this.fail('Refresh', err);
    }
  }

  /* -------------------------------------------------------------- lab ops */

  async setup(ops: SetupOp[], yaml?: string): Promise<void> {
    this.runToken++;
    this._running.set(false);
    await this.withBusy(async () => {
      const state = await this.api.setup(ops);
      this._state.set(state);
      if (yaml !== undefined) this._yaml.set(yaml);
      this._run.set(state.lastRun);
      this._checkResults.set(null);
      this.log('info', `Lab reset with ${ops.length} setup op(s).`);
    }, 'Apply setup');
  }

  async resetLab(): Promise<void> {
    this.runToken++;
    this._running.set(false);
    await this.withBusy(async () => {
      const state = await this.api.reset();
      this._state.set(state);
      this._yaml.set(DEFAULT_YAML);
      this._run.set(null);
      this._checkResults.set(null);
      this.log('info', 'Lab reset to the base environment.');
      this.toast.show('Lab reset.', 'info');
    }, 'Reset lab');
  }

  private async withBusy(fn: () => Promise<void>, context: string): Promise<boolean> {
    if (this._busy()) {
      /* Never swallow silently: a skipped action that looks successful is how
         "I clicked Abandon and nothing happened" bugs hide. Callers that care
         (SB settle, below) can check the boolean and refresh state. */
      this.log('warn', `${context} skipped — another lab operation is already in progress.`);
      return false;
    }
    this._busy.set(true);
    try {
      await fn();
      return true;
    } catch (err) {
      throw this.fail(context, err);
    } finally {
      this._busy.set(false);
    }
  }

  /** Best-effort state refresh after a failed/skipped settle, so the UI never
   *  keeps acting on a lock token the server has already expired or settled. */
  private async refreshQuietly(): Promise<void> {
    try {
      this.applyState(await this.api.getState());
    } catch {
      /* The original failure was already logged/toasted; stale state is acceptable. */
    }
  }

  private applyState(state: LabState): void {
    this._apiOnline.set(true);
    this._state.set(state);
  }

  /** Like withBusy, but returns the payload (receive / read / show operations). */
  private async withBusyValue<T>(fn: () => Promise<T>, context: string): Promise<T> {
    this._busy.set(true);
    try {
      return await fn();
    } catch (err) {
      throw this.fail(context, err);
    } finally {
      this._busy.set(false);
    }
  }

  /**
   * Payload-only mutating endpoints (receive, read, fire) do not return state
   * per the §7 contract; refresh from GET /state so counts stay live. A state
   * field on the payload, when present, is used instead.
   */
  private async applyOrRefresh(state: LabState | undefined): Promise<void> {
    if (state) {
      this.applyState(state);
      return;
    }
    try {
      this.applyState(await this.api.getState());
    } catch {
      /* The payload operation already succeeded; stale counts are acceptable. */
    }
  }

  /* -------------------------------------------------------------- app ops */

  async createApp(draft: AppDraft): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.createApp(draft);
      this.applyState(state);
      this.log('success', `Created app '${draft.name}' (${draft.stack}).`);
      this.toast.show(`App '${draft.name}' created.`, 'good');
    }, 'Create app');
  }

  async updateApp(name: string, patch: AppPatch): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.updateApp(name, patch);
      this.applyState(state);
      this.log('info', `Updated app '${name}'.`);
    }, 'Update app');
  }

  async setSetting(app: string, key: string, value: string): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.setSetting(app, key, value);
      this.applyState(state);
      this.log('info', `Set ${key} on '${app}'.`);
    }, 'Set setting');
  }

  async removeSetting(app: string, key: string): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.removeSetting(app, key);
      this.applyState(state);
      this.log('info', `Removed ${key} from '${app}'.`);
    }, 'Remove setting');
  }

  async deploy(app: string, slot = 'production'): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.deploy(app, slot);
      this.applyState(state);
      this.log('success', `Deployed to '${app}' (${slot}).`);
      this.toast.show(`Deployed to ${slot}.`, 'good');
    }, 'Deploy');
  }

  async swap(app: string, source: string, target: string): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.swap(app, source, target);
      this.applyState(state);
      const s = state.lastSwap;
      this.log('success', s ? `Swapped ${s.source} → ${s.target} (v${s.fromVersion ?? '∅'} → v${s.toVersion ?? '∅'}).` : 'Swap complete.');
      this.toast.show('Slots swapped.', 'good');
    }, 'Swap slots');
  }

  async invoke(app: string, fn: string, name?: string, slot?: string): Promise<InvokeResult | null> {
    this.log('command', `curl "${this.state()?.endpoint ?? 'http://localhost:4577'}/devstoreaccount1-functions/api/${app}/${fn}?name=${name ?? 'world'}${slot ? `&slot=${slot}` : ''}"`);
    try {
      const { result, state } = await this.api.invoke(app, fn, name, slot);
      this.applyState(state);
      const ok = result.status >= 200 && result.status < 300;
      this.log(ok ? 'success' : 'error', `HTTP ${result.status} — ${result.body}`);
      return result;
    } catch (err) {
      this.fail('Invoke', err);
      return null;
    }
  }

  /* ------------------------------------------------------- data plane (§7) */
  // All mutations go through withBusy/withBusyValue: state signal is replaced
  // with the returned LabState (or refreshed for payload-only endpoints),
  // failures are logged + toasted via fail(), and callers may catch to keep
  // their inline result display unchanged.

  async createContainer(name: string, publicAccess?: 'off' | 'blob' | 'container'): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.createContainer(name, publicAccess));
      this.log('success', `Created blob container '${name}' (publicAccess: ${publicAccess ?? 'off'}).`);
      this.toast.show(`Container '${name}' created.`, 'good');
    }, 'Create container');
  }

  async uploadBlob(container: string, name: string, content: string, contentType?: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.uploadBlob(container, name, content, contentType));
      this.log('success', `Uploaded blob '${name}' to container '${container}'.`);
    }, 'Upload blob');
  }

  async deleteBlob(container: string, blob: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.deleteBlob(container, blob));
      this.log('info', `Deleted blob '${blob}' from container '${container}'.`);
    }, 'Delete blob');
  }

  async createSbQueue(name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.createSbQueue(name));
      this.log('success', `Created Service Bus queue '${name}'.`);
      this.toast.show(`Queue '${name}' created.`, 'good');
    }, 'Create queue');
  }

  async createSbTopic(name: string, subscriptions?: string[]): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.createSbTopic(name, subscriptions));
      const subs = subscriptions && subscriptions.length > 0 ? subscriptions.join(', ') : 'no subscriptions';
      this.log('success', `Created Service Bus topic '${name}' (${subs}).`);
      this.toast.show(`Topic '${name}' created.`, 'good');
    }, 'Create topic');
  }

  async sbSendQueue(queue: string, body: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbSendQueue(queue, body));
      this.log('success', `Sent message to queue '${queue}': ${body}`);
    }, 'Send to queue');
  }

  async sbSendTopic(topic: string, body: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbSendTopic(topic, body));
      this.log('success', `Sent message to topic '${topic}': ${body}`);
    }, 'Send to topic');
  }

  async sbReceiveQueue(queue: string, max?: number): Promise<SbMessage[]> {
    try {
      return await this.withBusyValue(async () => {
        const res = await this.api.sbReceiveQueue(queue, max);
        await this.applyOrRefresh(res.state);
        this.log('info', `Received ${res.messages.length} message(s) from queue '${queue}'.`);
        return res.messages;
      }, 'Receive from queue');
    } catch (err) {
      await this.refreshQuietly();
      throw err;
    }
  }

  async sbReceiveTopicSubscription(topic: string, subscription: string, max?: number): Promise<SbMessage[]> {
    try {
      return await this.withBusyValue(async () => {
        const res = await this.api.sbReceiveTopicSubscription(topic, subscription, max);
        await this.applyOrRefresh(res.state);
        this.log('info', `Received ${res.messages.length} message(s) from '${topic}/${subscription}'.`);
        return res.messages;
      }, 'Receive from subscription');
    } catch (err) {
      await this.refreshQuietly();
      throw err;
    }
  }

  /* Settle (complete/abandon) is token-sensitive: if the token turned out to be
     stale/expired, or the call was skipped while busy, re-read server state so
     the UI drops the dead lock instead of offering it forever. */
  async sbCompleteQueue(queue: string, lockToken: string): Promise<void> {
    try {
      const ran = await this.withBusy(async () => {
        this.applyState(await this.api.sbCompleteQueue(queue, lockToken));
        this.log('success', `Completed message on queue '${queue}' (lock ${lockToken}).`);
      }, 'Complete message');
      if (!ran) await this.refreshQuietly();
    } catch (err) {
      await this.refreshQuietly();
      throw err;
    }
  }

  async sbAbandonQueue(queue: string, lockToken: string): Promise<void> {
    try {
      const ran = await this.withBusy(async () => {
        this.applyState(await this.api.sbAbandonQueue(queue, lockToken));
        this.log('info', `Abandoned message on queue '${queue}' (lock ${lockToken}).`);
      }, 'Abandon message');
      if (!ran) await this.refreshQuietly();
    } catch (err) {
      await this.refreshQuietly();
      throw err;
    }
  }

  async sbCompleteTopicSubscription(topic: string, subscription: string, lockToken: string): Promise<void> {
    try {
      const ran = await this.withBusy(async () => {
        this.applyState(await this.api.sbCompleteTopicSubscription(topic, subscription, lockToken));
        this.log('success', `Completed message on '${topic}/${subscription}' (lock ${lockToken}).`);
      }, 'Complete message');
      if (!ran) await this.refreshQuietly();
    } catch (err) {
      await this.refreshQuietly();
      throw err;
    }
  }

  async sbAbandonTopicSubscription(topic: string, subscription: string, lockToken: string): Promise<void> {
    try {
      const ran = await this.withBusy(async () => {
        this.applyState(await this.api.sbAbandonTopicSubscription(topic, subscription, lockToken));
        this.log('info', `Abandoned message on '${topic}/${subscription}' (lock ${lockToken}).`);
      }, 'Abandon message');
      if (!ran) await this.refreshQuietly();
    } catch (err) {
      await this.refreshQuietly();
      throw err;
    }
  }

  /* ------------------------------------------- service bus explorer extras */

  async sbPurgeQueue(queue: string): Promise<number> {
    return this.withBusyValue(async () => {
      const res = await this.api.sbPurgeQueue(queue);
      await this.applyOrRefresh(res.state);
      this.log('warn', `Purged ${res.purged} message(s) from queue '${queue}'.`);
      this.toast.show(`Purged ${res.purged} message(s) from '${queue}'.`, 'warn');
      return res.purged;
    }, 'Purge queue');
  }

  async sbPurgeTopicSubscription(topic: string, subscription: string): Promise<number> {
    return this.withBusyValue(async () => {
      const res = await this.api.sbPurgeTopicSubscription(topic, subscription);
      await this.applyOrRefresh(res.state);
      this.log('warn', `Purged ${res.purged} message(s) from '${topic}/${subscription}'.`);
      return res.purged;
    }, 'Purge subscription');
  }

  async sbResendDeadLetterQueue(queue: string, messageId: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbResendDeadLetterQueue(queue, messageId));
      this.log('success', `Resent dead-letter ${messageId} to queue '${queue}'.`);
    }, 'Resend dead letter');
  }

  async sbResendDeadLetterTopicSubscription(topic: string, subscription: string, messageId: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbResendDeadLetterTopicSubscription(topic, subscription, messageId));
      this.log('success', `Resent dead-letter ${messageId} to '${topic}/${subscription}'.`);
    }, 'Resend dead letter');
  }

  async sbCreateSubscription(topic: string, name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbCreateSubscription(topic, name));
      this.log('success', `Created subscription '${name}' on topic '${topic}'.`);
      this.toast.show(`Subscription '${name}' created.`, 'good');
    }, 'Create subscription');
  }

  async sbDeleteQueue(queue: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbDeleteQueue(queue));
      this.log('warn', `Deleted queue '${queue}'.`);
      this.toast.show(`Queue '${queue}' deleted.`, 'warn');
    }, 'Delete queue');
  }

  async sbDeleteTopic(topic: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbDeleteTopic(topic));
      this.log('warn', `Deleted topic '${topic}'.`);
      this.toast.show(`Topic '${topic}' deleted.`, 'warn');
    }, 'Delete topic');
  }

  async sbDeleteTopicSubscription(topic: string, subscription: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sbDeleteTopicSubscription(topic, subscription));
      this.log('warn', `Deleted subscription '${subscription}' on topic '${topic}'.`);
    }, 'Delete subscription');
  }

  async createEventHub(name: string, partitions?: number): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.createEventHub(name, partitions));
      this.log('success', `Created event hub '${name}'.`);
      this.toast.show(`Event hub '${name}' created.`, 'good');
    }, 'Create event hub');
  }

  async ehSend(hub: string, body: string, partitionKey?: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.ehSend(hub, body, partitionKey));
      this.log('success', `Sent event to hub '${hub}'${partitionKey ? ` (key ${partitionKey})` : ''}: ${body}`);
    }, 'Send event');
  }

  async ehRead(hub: string, group?: string, count?: number): Promise<EhEvent[]> {
    return this.withBusyValue(async () => {
      const res = await this.api.ehRead(hub, group, count);
      await this.applyOrRefresh(res.state);
      this.log('info', `Read ${res.events.length} event(s) from hub '${hub}' (group ${group ?? '$Default'}, nextOffset ${res.nextOffset}).`);
      return res.events;
    }, 'Read events');
  }

  async createKeyVault(name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.createKeyVault(name));
      this.log('success', `Created key vault '${name}'.`);
      this.toast.show(`Key vault '${name}' created.`, 'good');
    }, 'Create key vault');
  }

  async kvSetSecret(vault: string, secret: string, value: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.kvSetSecret(vault, secret, value));
      this.log('success', `Set secret '${secret}' in vault '${vault}'.`);
    }, 'Set vault secret');
  }

  /**
   * Returns the secret on success, or the API's denial message (e.g. a 403
   * without `get`) as a string so callers can show it inline. Never throws.
   */
  async kvShowSecret(vault: string, secret: string, principal?: string): Promise<KvSecretShowResponse | string> {
    this._busy.set(true);
    try {
      const res = await this.api.kvShowSecret(vault, secret, principal);
      this.log('success', `Showed secret '${secret}' in vault '${vault}' to '${principal ?? 'you'}' (v${res.version}).`);
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not show the secret.';
      this.log('warn', message);
      return message;
    } finally {
      this._busy.set(false);
    }
  }

  async kvGrant(vault: string, principal: string, permissions: string[]): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.kvGrant(vault, principal, permissions));
      this.log('success', `Granted ${permissions.join(', ')} on vault '${vault}' to '${principal}'.`);
    }, 'Grant vault access');
  }

  /* ---------------------------------------------- cosmos db + tables (§8) */

  /** True for a 404-shaped failure (status preserved by ApiService's
   *  requestWithStatus, with a message heuristic as fallback). */
  private isNotFoundError(err: unknown): boolean {
    const status = (err as { status?: unknown } | null)?.status;
    if (status === 404) return true;
    const message = err instanceof Error ? err.message : '';
    return /404|not found|no such|does not exist|missing/i.test(message);
  }

  async cosmosCreateDb(name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.cosmosCreateDb(name));
      this.log('success', `Created Cosmos DB database '${name}'.`);
      this.toast.show(`Cosmos database '${name}' created.`, 'good');
    }, 'Create Cosmos database');
  }

  async cosmosCreateContainer(db: string, name: string, partitionKeyPath?: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.cosmosCreateContainer(db, name, partitionKeyPath));
      this.log('success', `Created Cosmos container '${name}' in database '${db}' (pk ${partitionKeyPath ?? '/category'}).`);
      this.toast.show(`Container '${name}' created.`, 'good');
    }, 'Create Cosmos container');
  }

  async cosmosCreateItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
    body: string,
    upsert?: boolean,
  ): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.cosmosCreateItem(db, container, id, partitionKey, body, upsert));
      this.log('success', `${upsert ? 'Upserted' : 'Created'} Cosmos item '${id}' (pk ${partitionKey}) in '${db}/${container}'.`);
    }, 'Create Cosmos item');
  }

  /** PUT replace/upsert (supports an If-Match etag; 412 on a stale etag). */
  async cosmosUpsertItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
    body: string,
    ifMatch?: string,
  ): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.cosmosReplaceItem(db, container, id, partitionKey, body, ifMatch));
      this.log('success', `Upserted Cosmos item '${id}' (pk ${partitionKey}) in '${db}/${container}'${ifMatch ? ` (ifMatch ${ifMatch})` : ''}.`);
    }, 'Upsert Cosmos item');
  }

  /** Returns the item, or null when it does not exist (404 → warn log only,
   *  no toast — mirroring a point read you expect to probe). Never throws. */
  async cosmosGetItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
  ): Promise<CosmosItem | null> {
    this._busy.set(true);
    try {
      const res = await this.api.cosmosGetItem(db, container, id, partitionKey);
      if (res.state) this.applyState(res.state);
      this.log('success', `Read Cosmos item '${id}' (pk ${partitionKey}) from '${db}/${container}' (etag ${res.item.etag}).`);
      return res.item;
    } catch (err) {
      if (this.isNotFoundError(err)) {
        this.log('warn', `Cosmos item '${id}' (pk ${partitionKey}) not found in '${db}/${container}'.`);
        return null;
      }
      this.fail('Get Cosmos item', err);
      return null;
    } finally {
      this._busy.set(false);
    }
  }

  async cosmosDeleteItem(db: string, container: string, id: string, partitionKey: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.cosmosDeleteItem(db, container, id, partitionKey));
      this.log('warn', `Deleted Cosmos item '${id}' (pk ${partitionKey}) from '${db}/${container}'.`);
    }, 'Delete Cosmos item');
  }

  async cosmosQuery(db: string, container: string, where?: string): Promise<CosmosItem[]> {
    return this.withBusyValue(async () => {
      const res = await this.api.cosmosQuery(db, container, where);
      if (res.state) this.applyState(res.state);
      this.log('info', `Queried '${db}/${container}'${where ? ` where ${where}` : ''}: ${res.count} item(s).`);
      return res.items;
    }, 'Query Cosmos items');
  }

  async tableCreate(name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.createTable(name));
      this.log('success', `Created table '${name}'.`);
      this.toast.show(`Table '${name}' created.`, 'good');
    }, 'Create table');
  }

  async tableUpsertEntity(
    table: string,
    partitionKey: string,
    rowKey: string,
    properties: Record<string, string>,
    upsert?: boolean,
    ifMatch?: string,
  ): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.tableUpsertEntity(table, partitionKey, rowKey, properties, upsert, ifMatch));
      this.log('success', `Upserted entity (pk ${partitionKey}, rk ${rowKey}) in table '${table}'.`);
    }, 'Upsert table entity');
  }

  async tableDeleteEntity(table: string, partitionKey: string, rowKey: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.tableDeleteEntity(table, partitionKey, rowKey));
      this.log('warn', `Deleted entity (pk ${partitionKey}, rk ${rowKey}) from table '${table}'.`);
    }, 'Delete table entity');
  }

  async tableListEntities(table: string, partitionKey?: string): Promise<TableEntity[]> {
    return this.withBusyValue(async () => {
      const res = await this.api.tableListEntities(table, partitionKey);
      if (res.state) this.applyState(res.state);
      this.log('info', `Listed ${res.entities.length} entit${res.entities.length === 1 ? 'y' : 'ies'} in table '${table}'${partitionKey ? ` (pk ${partitionKey})` : ''}.`);
      return res.entities;
    }, 'List table entities');
  }

  /** Returns the entity, or null when it does not exist (404 → warn log only,
   *  no toast). Never throws. */
  async tableGetEntity(table: string, partitionKey: string, rowKey: string): Promise<TableEntity | null> {
    this._busy.set(true);
    try {
      const res = await this.api.tableGetEntity(table, partitionKey, rowKey);
      if (res.state) this.applyState(res.state);
      this.log('success', `Read entity (pk ${partitionKey}, rk ${rowKey}) from table '${table}' (etag ${res.entity.etag}).`);
      return res.entity;
    } catch (err) {
      if (this.isNotFoundError(err)) {
        this.log('warn', `Entity (pk ${partitionKey}, rk ${rowKey}) not found in table '${table}'.`);
        return null;
      }
      this.fail('Get table entity', err);
      return null;
    } finally {
      this._busy.set(false);
    }
  }

  /* ------------------------------------------- azure sql + redis (§9) */

  async sqlCreateDb(name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.sqlCreateDb(name));
      this.log('success', `Created Azure SQL database '${name}'.`);
      this.toast.show(`SQL database '${name}' created.`, 'good');
    }, 'Create SQL database');
  }

  /**
   * Runs one T-SQL statement. Returns the payload (columns/rows/affected) so
   * callers can render it inline; errors (400 {error}) propagate via fail()
   * (logged + toasted) for the caller to display. State is applied/refreshed
   * so DDL/DML is reflected in the explorer immediately.
   */
  async sqlExec(db: string, sql: string): Promise<SqlExecResponse> {
    return this.withBusyValue(async () => {
      this.log('command', sql.trim());
      const res = await this.api.sqlExec(db, sql);
      await this.applyOrRefresh(res.state);
      if (res.columns) {
        this.log('info', `SQL on '${db}': ${res.rows?.length ?? 0} row(s) returned (affected ${res.affected}).`);
      } else {
        this.log('success', `SQL on '${db}': ${res.affected} row(s) affected.`);
      }
      return res;
    }, 'Execute SQL');
  }

  async redisCreateCache(name: string): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.redisCreateCache(name));
      this.log('success', `Created Redis cache '${name}'.`);
      this.toast.show(`Redis cache '${name}' created.`, 'good');
    }, 'Create Redis cache');
  }

  /**
   * Runs one Redis command and returns its string result. Errors propagate
   * via fail() (logged + toasted) for the caller to display inline; state is
   * applied/refreshed so the key list stays current.
   */
  async redisExec(cache: string, command: string): Promise<string> {
    return this.withBusyValue(async () => {
      this.log('command', command.trim());
      const res = await this.api.redisExec(cache, command);
      await this.applyOrRefresh(res.state);
      this.log('info', `Redis on '${cache}': ${command.trim()} → ${res.result}`);
      return res.result;
    }, 'Redis command');
  }

  async addFunction(app: string, name: string, trigger?: string, methods?: string[]): Promise<void> {
    await this.withBusy(async () => {
      this.applyState(await this.api.addFunction(app, name, trigger, methods));
      this.log('success', `Added function '${name}'${trigger ? ` (${trigger})` : ''} to app '${app}'.`);
      this.toast.show(`Function '${name}' added.`, 'good');
    }, 'Add function');
  }

  async assignIdentity(app: string): Promise<void> {
    await this.withBusy(async () => {
      const state = await this.api.assignIdentity(app);
      this.applyState(state);
      const principal = state.apps.find((a) => a.name === app)?.identityPrincipalId;
      this.log('success', `Assigned managed identity to '${app}'${principal ? ` (principal ${principal})` : ''}.`);
      this.toast.show(`Managed identity assigned to '${app}'.`, 'good');
    }, 'Assign identity');
  }

  async fireTrigger(app: string, fn: string): Promise<TriggerFireResponse | null> {
    this.log('command', `Fire trigger ${app}/${fn}…`);
    this._busy.set(true);
    try {
      const res = await this.api.fireTrigger(app, fn);
      await this.applyOrRefresh(res.state);
      const ok = res.status >= 200 && res.status < 300;
      this.log(ok ? 'success' : 'error', `Trigger ${fn}: HTTP ${res.status} — ${res.body} (invocations: ${res.invocations})`);
      return res;
    } catch (err) {
      this.fail('Fire trigger', err);
      return null;
    } finally {
      this._busy.set(false);
    }
  }

  /* -------------------------------------------------------------- pipeline */

  async runPipeline(yaml?: string): Promise<PipelineRun | null> {
    if (this._running()) return null;
    const text = yaml ?? this._yaml();
    this._running.set(true);
    this._checkResults.set(null);
    const token = ++this.runToken;
    this.log('command', 'Pipeline run requested…');
    try {
      const { run, state } = await this.api.runPipeline(text);
      this._apiOnline.set(true);
      const animated = await this.animateRun(run, token);
      this.applyState(state);
      this.log(run.status === 'succeeded' ? 'success' : 'error', `Run ${run.id}: ${run.summary}`);
      if (animated) {
        this.toast.show(
          run.status === 'succeeded' ? 'Pipeline succeeded.' : `Pipeline failed: ${run.error ?? run.summary}`,
          run.status === 'succeeded' ? 'good' : 'bad',
        );
      }
      return run;
    } catch (err) {
      this.fail('Pipeline', err);
      return null;
    } finally {
      if (token === this.runToken) this._running.set(false);
    }
  }

  /**
   * Reveals the finished run stage-by-stage so the graph feels alive, then
   * settles on the real result. Cancelled if a newer run/reset supersedes it.
   */
  private async animateRun(run: PipelineRun, token: number): Promise<boolean> {
    if (typeof window === 'undefined') {
      this._run.set(run);
      return true;
    }
    const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const reveal = (stageIdx: number, stepIdx: number, status: RunStatus): PipelineRun => ({
      ...run,
      status: 'running',
      stages: run.stages.map((stage, i) => {
        if (i < stageIdx) return stage;
        if (i > stageIdx) return { ...stage, status: 'skipped' as RunStatus, steps: stage.steps.map((s) => ({ ...s, status: 'skipped' as RunStatus, logs: [] })) };
        const steps = stage.steps.map((s, j) => {
          if (j < stepIdx) return s;
          if (j === stepIdx) return { ...s, status, logs: s.logs };
          return { ...s, status: 'running' as RunStatus, logs: [] };
        });
        return { ...stage, status: i === stageIdx ? ('running' as RunStatus) : stage.status, steps };
      }),
    });

    for (let i = 0; i < run.stages.length; i++) {
      const stage: RunStage = run.stages[i]!;
      this._run.set(reveal(i, 0, 'running'));
      for (let j = 0; j < stage.steps.length; j++) {
        if (token !== this.runToken) return false;
        const step: RunStep = stage.steps[j]!;
        this._run.set(reveal(i, j, 'running'));
        for (const line of step.logs) this.log(step.status === 'failed' ? 'error' : 'info', line);
        await delay(step.status === 'failed' ? 240 : 130);
        if (token !== this.runToken) return false;
        this._run.set(reveal(i, j, step.status));
      }
      if (token !== this.runToken) return false;
      this._run.set({
        ...run,
        status: 'running',
        stages: run.stages.map((s, idx) => (idx <= i ? s : { ...s, status: 'skipped' as RunStatus })),
      });
      await delay(60);
    }
    if (token !== this.runToken) return false;
    this._run.set(run);
    return true;
  }

  /* ---------------------------------------------------------------- checks */

  async check(checks: Check[]): Promise<CheckResult[] | null> {
    try {
      const { results } = await this.api.check(checks, this._yaml());
      this._checkResults.set(results);
      return results;
    } catch (err) {
      this.fail('Check', err);
      return null;
    }
  }

  /* ---------------------------------------------------------- REAL mode */
  // Wrappers around ApiService's /api/real/* bridge methods. Real resources
  // are NOT mirrored into the LabState signal (the emulator is the source of
  // truth — SPEC §10); each wrapper returns the bridge payload for the
  // caller to render, logs a `REAL …` line to the terminal, and lets
  // failures propagate (logged + toasted by withBusyValue) so callers can
  // show the server's message verbatim inline (e.g. a 503 naming the env
  // var needed to enable a sidecar).

  private async realCall<T>(
    context: string,
    fn: () => Promise<T>,
    log?: (value: T) => string,
  ): Promise<T> {
    return this.withBusyValue(async () => {
      const value = await fn();
      const text = log?.(value);
      if (text) this.log('info', `REAL ${text}`);
      return value;
    }, `REAL ${context}`);
  }

  /* blob */
  async realBlobContainers() {
    return this.realCall('List blob containers', () => this.api.realBlobContainers(), (r) =>
      `Blob containers: ${r.containers?.length ?? 0}.`,
    );
  }

  async realCreateContainer(name: string) {
    return this.realCall('Create blob container', () => this.api.realCreateContainer(name), () =>
      this.toastLine(`Created blob container '${name}'.`),
    );
  }

  async realUploadBlob(container: string, name: string, content: string) {
    return this.realCall('Upload blob', () => this.api.realUploadBlob(container, name, content), () =>
      `Uploaded blob '${name}' to container '${container}'.`,
    );
  }

  async realListBlobs(container: string) {
    return this.realCall('List blobs', () => this.api.realListBlobs(container), (r) =>
      `Container '${container}': ${r.blobs?.length ?? 0} blob(s).`,
    );
  }

  async realReadBlob(container: string, blob: string) {
    return this.realCall('Read blob', () => this.api.realReadBlob(container, blob), () =>
      `Read blob '${blob}' from container '${container}'.`,
    );
  }

  async realDeleteBlob(container: string, blob: string) {
    return this.realCall('Delete blob', () => this.api.realDeleteBlob(container, blob), () =>
      `Deleted blob '${blob}' from container '${container}'.`,
    );
  }

  async realDeleteContainer(container: string) {
    return this.realCall('Delete blob container', () => this.api.realDeleteContainer(container), () =>
      `Deleted blob container '${container}'.`,
    );
  }

  /* table */
  async realListTables() {
    return this.realCall('List tables', () => this.api.realListTables(), (r) =>
      `Tables: ${r.tables?.length ?? 0}.`,
    );
  }

  async realCreateTable(name: string) {
    return this.realCall('Create table', () => this.api.realCreateTable(name), () =>
      this.toastLine(`Created table '${name}'.`),
    );
  }

  async realUpsertTableEntity(
    table: string,
    partitionKey: string,
    rowKey: string,
    properties: Record<string, unknown>,
  ) {
    return this.realCall(
      'Upsert table entity',
      () => this.api.realUpsertTableEntity(table, partitionKey, rowKey, properties),
      () => `Upserted entity (pk ${partitionKey}, rk ${rowKey}) in table '${table}'.`,
    );
  }

  async realListTableEntities(table: string, pk?: string) {
    return this.realCall('List table entities', () => this.api.realListTableEntities(table, pk), (r) =>
      `Table '${table}': ${r.entities?.length ?? 0} entit${r.entities?.length === 1 ? 'y' : 'ies'}.`,
    );
  }

  async realDeleteTableEntity(table: string, pk: string, rowKey: string) {
    return this.realCall('Delete table entity', () => this.api.realDeleteTableEntity(table, pk, rowKey), () =>
      `Deleted entity (pk ${pk}, rk ${rowKey}) from table '${table}'.`,
    );
  }

  /* key vault */
  async realListKvVaults() {
    return this.realCall('List key vaults', () => this.api.realListKvVaults(), (r) =>
      `Key vaults: ${r.vaults?.length ?? 0}.`,
    );
  }

  /* Short alias mirroring the list-containers naming. */
  async realKvVaults() {
    return this.realListKvVaults();
  }

  async realCreateKvVault(name: string) {
    return this.realCall('Create key vault', () => this.api.realCreateKvVault(name), () =>
      this.toastLine(`Created key vault '${name}'.`),
    );
  }

  async realSetKvSecret(vault: string, secret: string, value: string) {
    return this.realCall('Set vault secret', () => this.api.realSetKvSecret(vault, secret, value), () =>
      `Set secret '${secret}' in vault '${vault}'.`,
    );
  }

  async realShowKvSecret(vault: string, secret: string) {
    return this.realCall('Show vault secret', () => this.api.realGetKvSecret(vault, secret), () =>
      `Showed secret '${secret}' in vault '${vault}'.`,
    );
  }

  async realGetKvSecret(vault: string, secret: string) {
    return this.realShowKvSecret(vault, secret);
  }

  async realListKvSecrets(vault: string) {
    return this.realCall('List vault secrets', () => this.api.realListKvSecrets(vault), (r) =>
      `Vault '${vault}': ${r.secrets?.length ?? 0} secret(s).`,
    );
  }

  /* cosmos */
  async realListCosmosDbs() {
    return this.realCall('List Cosmos databases', () => this.api.realListCosmosDbs(), (r) =>
      `Cosmos databases: ${r.databases?.length ?? 0}.`,
    );
  }

  async realCreateCosmosDb(id: string) {
    return this.realCall('Create Cosmos database', () => this.api.realCreateCosmosDb(id), () =>
      this.toastLine(`Created Cosmos database '${id}'.`),
    );
  }

  async realListCosmosContainers(db: string) {
    return this.realCall('List Cosmos containers', () => this.api.realListCosmosContainers(db), (r) =>
      `Cosmos database '${db}': ${r.containers?.length ?? 0} container(s).`,
    );
  }

  async realCreateCosmosContainer(db: string, id: string, partitionKeyPath?: string) {
    return this.realCall(
      'Create Cosmos container',
      () => this.api.realCreateCosmosContainer(db, id, partitionKeyPath),
      () => `Created Cosmos container '${id}' in database '${db}'.`,
    );
  }

  async realCreateCosmosItem(
    db: string,
    container: string,
    id: string,
    partitionKey: string,
    body: string,
    upsert?: boolean,
  ) {
    return this.realCall(
      'Create Cosmos item',
      () => this.api.realCreateCosmosItem(db, container, id, partitionKey, body, upsert),
      () => `${upsert ? 'Upserted' : 'Created'} Cosmos item '${id}' (pk ${partitionKey}) in '${db}/${container}'.`,
    );
  }

  async realGetCosmosItem(db: string, container: string, id: string, pk: string) {
    return this.realCall('Read Cosmos item', () => this.api.realGetCosmosItem(db, container, id, pk), () =>
      `Read Cosmos item '${id}' (pk ${pk}) from '${db}/${container}'.`,
    );
  }

  async realDeleteCosmosItem(db: string, container: string, id: string, pk: string) {
    return this.realCall('Delete Cosmos item', () => this.api.realDeleteCosmosItem(db, container, id, pk), () =>
      `Deleted Cosmos item '${id}' (pk ${pk}) from '${db}/${container}'.`,
    );
  }

  async realQueryCosmosItems(db: string, container: string, sql?: string) {
    return this.realCall('Query Cosmos items', () => this.api.realQueryCosmosItems(db, container, sql), (r) =>
      `Queried '${db}/${container}': ${r.count ?? r.items?.length ?? 0} item(s).`,
    );
  }

  /* functions */
  async realDeployFunction(appName: string): Promise<string[]> {
    return this.withBusyValue(async () => {
      const res = await this.api.realDeployFunction(appName);
      for (const step of res.steps ?? []) this.log('info', `REAL Deploy: ${step}`);
      if (res.invoked) {
        const ok = res.invoked.status >= 200 && res.invoked.status < 300;
        this.log(ok ? 'success' : 'warn', `REAL Invoke after deploy: HTTP ${res.invoked.status} — ${res.invoked.body}`);
      }
      this.log('success', `REAL Deployed function app '${appName}'.`);
      this.toast.show(`Function app '${appName}' deployed (REAL).`, 'good');
      return res.steps ?? [];
    }, 'REAL Deploy function');
  }

  async realInvokeFunction(app: string, fn: string, name?: string) {
    return this.realCall('Invoke function', () => this.api.realInvokeFunction(app, fn, name), (r) =>
      `Invoke ${app}/${fn}: HTTP ${r.status} — ${r.body}`,
    );
  }

  /* postgres */
  async realCreatePostgresServer(input: RealDbServerInput) {
    return this.realCall('Create PostgreSQL server', () => this.api.realCreatePostgresServer(input), () =>
      this.toastLine(`Created PostgreSQL server '${input.name}'.`),
    );
  }

  async realListPostgresServers() {
    return this.realCall('List PostgreSQL servers', () => this.api.realListPostgresServers(), (r) =>
      `PostgreSQL servers: ${r.servers?.length ?? 0}.`,
    );
  }

  async realPostgresConnect(name: string) {
    return this.realCall('PostgreSQL connect info', () => this.api.realPostgresConnect(name), () =>
      `PostgreSQL connect info for '${name}'.`,
    );
  }

  async realPostgresQuery(name: string, sql: string, database?: string) {
    return this.realCall('Query PostgreSQL', () => this.api.realPostgresQuery(name, sql, database), () =>
      `PostgreSQL '${name}': ${sql.trim()}`,
    );
  }

  /* mysql */
  async realCreateMysqlServer(input: RealDbServerInput) {
    return this.realCall('Create MySQL server', () => this.api.realCreateMysqlServer(input), () =>
      this.toastLine(`Created MySQL server '${input.name}'.`),
    );
  }

  async realListMysqlServers() {
    return this.realCall('List MySQL servers', () => this.api.realListMysqlServers(), (r) =>
      `MySQL servers: ${r.servers?.length ?? 0}.`,
    );
  }

  async realMysqlConnect(name: string) {
    return this.realCall('MySQL connect info', () => this.api.realMysqlConnect(name), () =>
      `MySQL connect info for '${name}'.`,
    );
  }

  async realMysqlQuery(name: string, sql: string, database?: string) {
    return this.realCall('Query MySQL', () => this.api.realMysqlQuery(name, sql, database), () =>
      `MySQL '${name}': ${sql.trim()}`,
    );
  }

  /* azure sql */
  async realCreateSqlServer(input: RealDbServerInput) {
    return this.realCall('Create SQL server', () => this.api.realCreateSqlServer(input), () =>
      this.toastLine(`Created SQL server '${input.name}'.`),
    );
  }

  async realListSqlServers() {
    return this.realCall('List SQL servers', () => this.api.realListSqlServers(), (r) =>
      `SQL servers: ${r.servers?.length ?? 0}.`,
    );
  }

  async realCreateSqlDatabase(server: string, name: string) {
    return this.realCall('Create SQL database', () => this.api.realCreateSqlDatabase(server, name), () =>
      `Created database '${name}' on SQL server '${server}'.`,
    );
  }

  async realSqlQuery(server: string, sql: string, database: string) {
    return this.realCall('Query SQL', () => this.api.realSqlQuery(server, sql, database), () =>
      `SQL '${server}' (${database}): ${sql.trim()}`,
    );
  }

  /* redis */
  async realCreateRedisCache(name: string) {
    return this.realCall('Create Redis cache', () => this.api.realCreateRedisCache(name), () =>
      this.toastLine(`Created Redis cache '${name}'.`),
    );
  }

  async realListRedisCaches() {
    return this.realCall('List Redis caches', () => this.api.realListRedisCaches(), (r) =>
      `Redis caches: ${r.caches?.length ?? 0}.`,
    );
  }

  async realRedisExec(cache: string, command: string) {
    return this.realCall('Redis command', () => this.api.realRedisExec(cache, command), (r) =>
      `Redis '${cache}': ${command.trim()} → ${r.result}`,
    );
  }

  /* service bus */
  async realListSbQueues() {
    return this.realCall('List SB queues', () => this.api.realListSbQueues(), (r) =>
      `Service Bus queues: ${r.queues?.length ?? 0}.`,
    );
  }

  async realCreateSbQueue(name: string) {
    return this.realCall('Create SB queue', () => this.api.realCreateSbQueue(name), () =>
      this.toastLine(`Created Service Bus queue '${name}'.`),
    );
  }

  async realSbSendQueue(queue: string, body: string) {
    return this.realCall('Send to SB queue', () => this.api.realSbSendQueue(queue, body), () =>
      `Sent message to queue '${queue}': ${body}`,
    );
  }

  async realSbPeekQueue(queue: string, max?: number) {
    return this.realCall('Peek SB queue', () => this.api.realSbPeekQueue(queue, max), (r) =>
      `Peeked queue '${queue}': ${r.messages?.length ?? 0} message(s).`,
    );
  }

  async realSbReceiveQueue(queue: string) {
    return this.realCall('Receive from SB queue', () => this.api.realSbReceiveQueue(queue), (r) =>
      r && !('message' in r) && (r as { body?: string }).body !== undefined
        ? `Received message from queue '${queue}': ${(r as { body?: string }).body}`
        : `Received from queue '${queue}' (see panel for the lock token).`,
    );
  }

  async realSbCompleteQueue(queue: string, lockToken: string) {
    return this.realCall('Complete SB queue message', () => this.api.realSbCompleteQueue(queue, lockToken), () =>
      `Completed message on queue '${queue}' (lock ${lockToken}).`,
    );
  }

  async realSbAbandonQueue(queue: string, lockToken: string) {
    return this.realCall('Abandon SB queue message', () => this.api.realSbAbandonQueue(queue, lockToken), () =>
      `Abandoned message on queue '${queue}' (lock ${lockToken}).`,
    );
  }

  async realListSbTopics() {
    return this.realCall('List SB topics', () => this.api.realListSbTopics(), (r) =>
      `Service Bus topics: ${r.topics?.length ?? 0}.`,
    );
  }

  async realCreateSbTopic(name: string) {
    return this.realCall('Create SB topic', () => this.api.realCreateSbTopic(name), () =>
      this.toastLine(`Created Service Bus topic '${name}'.`),
    );
  }

  async realSbSendTopic(topic: string, body: string) {
    return this.realCall('Send to SB topic', () => this.api.realSbSendTopic(topic, body), () =>
      `Sent message to topic '${topic}': ${body}`,
    );
  }

  async realSbPeekSubscription(topic: string, subscription: string, max?: number) {
    return this.realCall(
      'Peek SB subscription',
      () => this.api.realSbPeekSubscription(topic, subscription, max),
      (r) => `Peeked '${topic}/${subscription}': ${r.messages?.length ?? 0} message(s).`,
    );
  }

  async realSbReceiveSubscription(topic: string, subscription: string) {
    return this.realCall(
      'Receive from SB subscription',
      () => this.api.realSbReceiveSubscription(topic, subscription),
      () => `Received from '${topic}/${subscription}' (see panel for the lock token).`,
    );
  }

  async realSbCompleteSubscription(topic: string, subscription: string, lockToken: string) {
    return this.realCall(
      'Complete SB subscription message',
      () => this.api.realSbCompleteSubscription(topic, subscription, lockToken),
      () => `Completed message on '${topic}/${subscription}' (lock ${lockToken}).`,
    );
  }

  async realSbAbandonSubscription(topic: string, subscription: string, lockToken: string) {
    return this.realCall(
      'Abandon SB subscription message',
      () => this.api.realSbAbandonSubscription(topic, subscription, lockToken),
      () => `Abandoned message on '${topic}/${subscription}' (lock ${lockToken}).`,
    );
  }

  /* event hubs */
  async realListEhHubs() {
    return this.realCall('List event hubs', () => this.api.realListEhHubs(), (r) =>
      `Event hubs: ${r.hubs?.length ?? 0}.`,
    );
  }

  async realCreateEhHub(name: string) {
    return this.realCall('Create event hub', () => this.api.realCreateEhHub(name), () =>
      this.toastLine(`Created event hub '${name}'.`),
    );
  }

  async realEhSend(hub: string, body: string, partitionKey?: string) {
    return this.realCall('Send event', () => this.api.realEhSend(hub, body, partitionKey), () =>
      `Sent event to hub '${hub}': ${body}`,
    );
  }

  async realEhRead(hub: string, count?: number) {
    return this.realCall('Read events', () => this.api.realEhRead(hub, count), (r) =>
      `Read ${r.events?.length ?? 0} event(s) from hub '${hub}'.`,
    );
  }

  /** Toast a creation success and return the same line for the REAL log. */
  private toastLine(text: string): string {
    this.toast.show(text, 'good');
    return text;
  }

  /* ------------------------------------------------------------------- cli */

  async cli(command: string): Promise<{ lines: string[]; exitCode: number }> {
    this.log('command', command);
    try {
      const result: CliResult = await this.api.cli(command);
      this.applyState(result.state);
      for (const line of result.lines) {
        this.log(result.exitCode === 0 ? 'info' : 'error', line);
      }
      return { lines: result.lines, exitCode: result.exitCode };
    } catch (err) {
      this.fail('CLI', err);
      return { lines: [], exitCode: 1 };
    }
  }
}
