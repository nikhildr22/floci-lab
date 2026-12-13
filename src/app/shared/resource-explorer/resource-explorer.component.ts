import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
  WritableSignal,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import {
  AppResource,
  BlobContainer,
  CosmosItem,
  Deployment,
  EhEvent,
  RedisCache,
  RedisKey,
  SbMessage,
  StorageTable,
  TableEntity,
} from '../../core/models';
import { SqlExecResponse } from '../../core/api.service';
import { WorkspaceUi } from '../../core/workspace-ui.service';
import { IconComponent } from '../icon/icon.component';
import { StatusPillComponent } from '../status-pill/status-pill.component';
import { SbExplorerComponent } from '../sb-explorer/sb-explorer.component';

const STACKS = ['DOTNET-ISOLATED|10.0', 'DOTNET-ISOLATED|8.0', 'NODE|20', 'PYTHON|3.12'] as const;
const PUBLIC_ACCESS_OPTIONS = ['off', 'blob', 'container'] as const;
const TRIGGER_OPTIONS = ['http', 'timer', 'queue', 'blob'] as const;
const KV_PERMISSIONS = ['get', 'list', 'set'] as const;

interface KvShowDisplay {
  text: string;
  error: boolean;
}

function runtimeFor(stack: string): string {
  if (stack.startsWith('DOTNET')) return 'dotnet-isolated';
  if (stack.startsWith('NODE')) return 'node';
  if (stack.startsWith('PYTHON')) return 'python';
  return 'dotnet-isolated';
}

@Component({
  selector: 'app-resource-explorer',
  imports: [IconComponent, StatusPillComponent, SbExplorerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.state(); as state) {
      <div class="stack">
        <app-sb-explorer [open]="sbExplorerOpen()" (closed)="sbExplorerOpen.set(false)" />
        <!-- ------------------------------------------------------ account -->
        <section class="card pad" aria-label="Account">
          <div class="card-head">
            <span class="section-label"><app-icon name="cloud" /> Account</span>
            <span class="spacer"></span>
            <span class="badge accent mono">{{ state.account }}</span>
          </div>
          <dl class="kv-grid">
            <div class="kv">
              <dt>Endpoint</dt>
              <dd class="mono trunc" [title]="state.endpoint">{{ state.endpoint }}</dd>
            </div>
            <div class="kv">
              <dt>Region</dt>
              <dd class="mono">{{ state.region }}</dd>
            </div>
            <div class="kv">
              <dt>Resource group</dt>
              <dd>
                @for (g of state.groups; track g.name) {
                  <span class="badge mono">{{ g.name }} · {{ g.location }}</span>
                } @empty {
                  <span class="muted">—</span>
                }
              </dd>
            </div>
            <div class="kv">
              <dt>Storage</dt>
              <dd class="stack-inline">
                @for (s of state.storage; track s.name) {
                  <span class="badge mono" [title]="s.services.join(', ')">
                    {{ s.name }} ({{ s.kind }}) · {{ s.services.join(', ') }}
                  </span>
                } @empty {
                  <span class="muted">—</span>
                }
              </dd>
            </div>
            <div class="kv">
              <dt>Repo</dt>
              <dd class="mono">
                {{ state.repo.projectDir }} · {{ state.repo.framework }} ·
                {{ state.repo.functionName }}
              </dd>
            </div>
            <div class="kv">
              <dt>Roll-forward</dt>
              <dd>
                <app-status-pill
                  [status]="state.repo.hasRollForward ? 'pass' : 'fail'"
                  [labelOverride]="state.repo.hasRollForward ? 'enabled' : 'missing'"
                />
              </dd>
            </div>
          </dl>
          @if (state.secrets.length > 0) {
            <p class="section-label sub-label"><app-icon name="key" /> Secrets</p>
            <ul class="plain-list">
              @for (secret of state.secrets; track secret.name) {
                <li class="secret-row">
                  <span class="mono secret-name">{{ secret.name }}</span>
                  <span class="mono muted trunc" [title]="secret.preview">{{ secret.preview }}</span>
                </li>
              }
            </ul>
          }
        </section>

        <!-- ------------------------------------------------------ artifact -->
        <section class="card pad" aria-label="Artifact">
          <div class="card-head">
            <span class="section-label"><app-icon name="package" /> Artifact</span>
            <span class="spacer"></span>
            @if (state.artifact; as art) {
              <span class="badge accent mono">{{ art.id }}</span>
            }
          </div>
          @if (state.artifact; as art) {
            <div class="row wrap-gap">
              <app-status-pill
                [status]="art.published ? 'pass' : 'fail'"
                [labelOverride]="art.published ? 'published' : 'not published'"
              />
              <app-status-pill
                [status]="art.packaged ? 'pass' : 'fail'"
                [labelOverride]="art.packaged ? 'packaged' : 'not packaged'"
              />
              <app-status-pill
                [status]="art.rootValid ? 'pass' : 'fail'"
                [labelOverride]="art.rootValid ? 'root valid' : 'root invalid'"
              />
            </div>
            @if (art.files.length > 0) {
              <ul class="plain-list files">
                @for (file of art.files; track file + $index) {
                  <li class="mono tiny trunc" [title]="file">{{ file }}</li>
                }
              </ul>
            } @else {
              <p class="muted small">No files recorded for this artifact.</p>
            }
            @if (!art.rootValid) {
              <p class="callout warn small-callout">
                <strong>Archive root is wrong.</strong> The zip does not contain
                <code class="mono">.azurefunctions/</code> at its root — zip from inside
                <code class="mono">publish/</code> (<code class="mono">workingDirectory: publish</code>)
                so the host can start.
              </p>
            }
          } @else {
            <p class="callout info small-callout">
              No artifact yet. Run the pipeline: <code class="mono">dotnet publish</code> then zip
              the contents of <code class="mono">publish/</code>.
            </p>
          }
        </section>

        <!-- ------------------------------------------------------ create app -->
        <section class="card pad" aria-label="Create app">
          <div class="card-head">
            <span class="section-label"><app-icon name="plus" /> Create app</span>
          </div>
          <form class="form-grid" (submit)="createApp($event)">
            <label class="field">
              <span class="field-label">Name</span>
              <input
                class="input mono"
                type="text"
                placeholder="hello-lab"
                autocomplete="off"
                [value]="newName()"
                (input)="onNewName($event)"
              />
            </label>
            <label class="field">
              <span class="field-label">Stack</span>
              <select class="select mono" [value]="newStack()" (change)="onNewStack($event)">
                @for (stack of stacks; track stack) {
                  <option [value]="stack">{{ stack }}</option>
                }
              </select>
            </label>
            <label class="field">
              <span class="field-label">Worker runtime (derived)</span>
              <input class="input mono" type="text" readonly [value]="inferredRuntime()" aria-label="Derived worker runtime" />
            </label>
            <label class="field">
              <span class="field-label">Script root (optional)</span>
              <input
                class="input mono"
                type="text"
                placeholder="/home/site/wwwroot/HelloHttp"
                autocomplete="off"
                [value]="newScriptRoot()"
                (input)="onNewScriptRoot($event)"
              />
            </label>
            <div class="wide form-actions">
              <button class="btn primary small" type="submit" [disabled]="store.busy() || !newName().trim()">
                <app-icon name="plus" /> Create app
              </button>
              <span class="muted tiny">
                Sets <code class="mono">FUNCTIONS_WORKER_RUNTIME={{ inferredRuntime() }}</code> automatically.
              </span>
            </div>
          </form>
        </section>

        <!-- ------------------------------------------------------ apps list -->
        <section class="card pad" aria-label="Apps">
          <div class="card-head">
            <span class="section-label"><app-icon name="cube" /> Apps</span>
            <span class="badge mono">{{ state.apps.length }}</span>
          </div>
          @if (state.apps.length === 0) {
            <p class="callout info small-callout">No apps yet — create one above, or use the CLI.</p>
          } @else {
            <ul class="plain-list app-list">
              @for (app of state.apps; track app.name) {
                <li>
                  <button
                    type="button"
                    class="app-row"
                    [class.is-selected]="selectedApp()?.name === app.name"
                    [attr.aria-pressed]="(selectedApp()?.name === app.name) + ''"
                    (click)="ui.selectApp(app.name)"
                  >
                    <app-icon name="cube" />
                    <span class="app-name">{{ app.name }}</span>
                    <span class="badge mono">{{ app.stack }}</span>
                    <span class="spacer"></span>
                    <span class="badge mono" [class.good]="slotDeployment(app, 'production') !== null">
                      prod {{ slotVersionLabel(app, 'production') }}
                    </span>
                    <span class="badge mono" [class.good]="slotDeployment(app, 'staging') !== null">
                      staging {{ slotVersionLabel(app, 'staging') }}
                    </span>
                    <app-status-pill
                      [status]="app.status === 'running' ? 'running' : 'skip'"
                      [labelOverride]="app.status"
                    />
                  </button>
                </li>
              }
            </ul>
          }
        </section>

        <!-- ------------------------------------------------------ selected app -->
        @if (selectedApp(); as app) {
          <section class="card pad detail" aria-label="Selected app detail">
            <div class="card-head">
              <span class="section-label"><app-icon name="settings" /> Selected app</span>
              <span class="detail-name">{{ app.name }}</span>
              <span class="badge mono">{{ app.runtime }}</span>
              <span class="badge mono" title="Hosting plan (read-only here; set at create time via CLI)">{{ app.plan ?? 'Consumption' }}</span>
              <span class="spacer"></span>
              <app-status-pill
                [status]="app.status === 'running' ? 'running' : 'skip'"
                [labelOverride]="app.status"
              />
            </div>

            <form class="inline-form" (submit)="saveStack($event, app.name)">
              <label class="field grow">
                <span class="field-label">Stack</span>
                <select class="select mono" [value]="editStack()" (change)="onEditStack($event)">
                  @for (stack of stacks; track stack) {
                    <option [value]="stack">{{ stack }}</option>
                  }
                </select>
              </label>
              <button class="btn small" type="submit" [disabled]="store.busy()">Save stack</button>
            </form>

            <form class="inline-form" (submit)="saveScriptRoot($event, app.name)">
              <label class="field grow">
                <span class="field-label">Script root</span>
                <input
                  class="input mono"
                  type="text"
                  placeholder="/home/site/wwwroot/HelloHttp"
                  autocomplete="off"
                  [value]="editScriptRoot()"
                  (input)="onEditScriptRoot($event)"
                />
              </label>
              <button class="btn small" type="submit" [disabled]="store.busy()">Save script root</button>
            </form>
            <p class="muted tiny hint-line">
              Effective: <code class="mono">{{ effectiveScriptRoot(app) }}</code>
              @if (app.scriptRoot) {
                <span> · from app scriptRoot</span>
              } @else if (app.settings['AzureWebJobsScriptRoot']) {
                <span> · from setting <code class="mono">AzureWebJobsScriptRoot</code></span>
              } @else {
                <span> · not set — invocation will fail to start the host</span>
              }
            </p>

            <div class="status-row">
              @if (app.status === 'running') {
                <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="setStatus(app.name, 'stopped')">
                  <app-icon name="stop" /> Stop app
                </button>
              } @else {
                <button class="btn primary small" type="button" [disabled]="store.busy()" (click)="setStatus(app.name, 'running')">
                  <app-icon name="play" /> Start app
                </button>
              }
              <span class="muted tiny">A stopped app deploys fine but every invocation fails.</span>
            </div>

            <hr class="sep" />
            <p class="section-label sub-label"><app-icon name="settings" /> Plan &amp; identity</p>
            <div class="row wrap-gap">
              <span class="badge mono" title="Hosting plan">plan: {{ app.plan ?? 'Consumption' }}</span>
              @if (app.identityPrincipalId) {
                <span class="badge good mono" title="System-assigned managed identity principal">
                  <app-icon name="shield" /> {{ app.identityPrincipalId }}
                </span>
              } @else {
                <span class="badge mono">no managed identity</span>
                <button
                  class="btn ghost small"
                  type="button"
                  [disabled]="store.busy()"
                  (click)="assignIdentity(app.name)"
                >
                  <app-icon name="shield" /> Assign managed identity
                </button>
              }
            </div>
            <p class="muted tiny hint-line">
              Plan is read-only in this panel (no plan endpoint in the API contract) — set it at
              create time, e.g. <code class="mono">az functionapp create --plan Premium</code>.
              The assigned principal can be granted Key Vault access below.
            </p>

            <hr class="sep" />
            <p class="section-label sub-label"><app-icon name="layers" /> Slots</p>
            <div class="slot-grid">
              @for (slot of app.slots; track slot.name) {
                <div class="slot-box">
                  <div class="row wrap-gap">
                    <strong class="slot-name">{{ slot.name }}</strong>
                    @if (slot.deployment; as dep) {
                      <span class="badge accent mono">v{{ dep.version }}</span>
                    } @else {
                      <span class="badge mono">empty</span>
                    }
                    <span class="spacer"></span>
                    <button
                      class="btn small"
                      type="button"
                      [disabled]="store.busy()"
                      (click)="deployTo(app.name, slot.name)"
                    >
                      <app-icon name="rocket" /> Deploy
                    </button>
                  </div>
                  @if (slot.deployment; as dep) {
                    <dl class="slot-kv">
                      <div><dt>Artifact</dt><dd class="mono">{{ dep.artifactId }}</dd></div>
                      <div>
                        <dt>Compatible</dt>
                        <dd>
                          <app-status-pill
                            [status]="dep.compatible ? 'pass' : 'fail'"
                            [labelOverride]="dep.compatible ? 'compatible' : 'incompatible'"
                          />
                        </dd>
                      </div>
                      <div><dt>Source</dt><dd class="mono">{{ dep.source }}</dd></div>
                      <div><dt>Metadata</dt><dd class="mono">{{ dep.hasMetadata ? 'yes' : 'no' }}</dd></div>
                    </dl>
                  } @else {
                    <p class="muted tiny">Nothing deployed to this slot yet.</p>
                  }
                </div>
              }
            </div>
            <div class="row wrap-gap swap-row">
              <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="swapSlots(app.name, 'staging', 'production')">
                <app-icon name="swap" /> Swap staging → production
              </button>
              <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="swapSlots(app.name, 'production', 'staging')">
                <app-icon name="swap" /> Swap production → staging
              </button>
            </div>

            <hr class="sep" />
            <p class="section-label sub-label"><app-icon name="settings" /> App settings</p>
            @if (settingList(app).length === 0) {
              <p class="muted small">No settings on this app yet.</p>
            } @else {
              <div class="settings-table" role="table" aria-label="App settings">
                @for (entry of settingList(app); track entry.key) {
                  <div class="settings-row" role="row">
                    <span class="mono setting-key" [title]="entry.key">{{ entry.key }}</span>
                    <span class="mono muted trunc" [title]="entry.value">{{ entry.value }}</span>
                    <button
                      class="icon-btn small-icon"
                      type="button"
                      [disabled]="store.busy()"
                      [attr.aria-label]="'Remove setting ' + entry.key"
                      [title]="'Remove ' + entry.key"
                      (click)="removeSetting(app.name, entry.key)"
                    >
                      <app-icon name="trash" />
                    </button>
                  </div>
                }
              </div>
            }
            <form class="inline-form" (submit)="addSetting($event, app.name)">
              <label class="field grow">
                <span class="field-label">Key</span>
                <input
                  class="input mono"
                  type="text"
                  placeholder="FUNCTIONS_WORKER_RUNTIME"
                  autocomplete="off"
                  [value]="settingKey()"
                  (input)="onSettingKey($event)"
                />
              </label>
              <label class="field grow">
                <span class="field-label">Value</span>
                <input
                  class="input mono"
                  type="text"
                  placeholder="dotnet-isolated"
                  autocomplete="off"
                  [value]="settingValue()"
                  (input)="onSettingValue($event)"
                />
              </label>
              <button
                class="btn small"
                type="submit"
                [disabled]="store.busy() || !settingKey().trim() || !settingValue().trim()"
              >
                <app-icon name="plus" /> Add setting
              </button>
            </form>

            <hr class="sep" />
            <p class="section-label sub-label"><app-icon name="terminal" /> Functions</p>
            @if (app.functions.length === 0) {
              <p class="muted small">No functions exposed on this app.</p>
            } @else {
              <ul class="plain-list">
                @for (fn of app.functions; track fn.name) {
                  <li class="fn-row">
                    <span class="row wrap-gap fn-head">
                      <strong>{{ fn.name }}</strong>
                      @for (method of fn.methods; track method) {
                        <span class="badge mono">{{ method }}</span>
                      }
                      <span class="badge accent mono">{{ fn.trigger ?? 'http' }}</span>
                      @if (fn.invocations !== undefined) {
                        <span class="badge mono">{{ fn.invocations }} invocation(s)</span>
                      }
                      <span class="spacer"></span>
                      @if ((fn.trigger ?? 'http') === 'timer') {
                        <button
                          class="btn small"
                          type="button"
                          [disabled]="store.busy()"
                          (click)="fireFunction(app.name, fn.name)"
                        >
                          <app-icon name="play" /> Fire
                        </button>
                      }
                    </span>
                    <span class="mono tiny muted trunc" [title]="fn.endpoint">{{ fn.endpoint }}</span>
                    @if (fireResultFor(app.name, fn.name); as fireText) {
                      <span class="mono tiny trunc" [title]="fireText">{{ fireText }}</span>
                    }
                  </li>
                }
              </ul>
            }
            <form class="inline-form" (submit)="addFunction($event, app.name)">
              <label class="field grow">
                <span class="field-label">New function name</span>
                <input
                  class="input mono"
                  type="text"
                  placeholder="TimerFn"
                  autocomplete="off"
                  [value]="newFunctionName()"
                  (input)="onNewFunctionName($event)"
                />
              </label>
              <label class="field grow">
                <span class="field-label">Trigger</span>
                <select class="select mono" [value]="newFunctionTrigger()" (change)="onNewFunctionTrigger($event)">
                  @for (trigger of triggerOptions; track trigger) {
                    <option [value]="trigger">{{ trigger }}</option>
                  }
                </select>
              </label>
              <button class="btn small" type="submit" [disabled]="store.busy() || !newFunctionName().trim()">
                <app-icon name="plus" /> Add function
              </button>
            </form>
          </section>
        } @else {
          <p class="callout info">No app selected. Create one above or pick an app from the list.</p>
        }

        <!-- ------------------------------------------------------ blob storage -->
        <section class="card pad" aria-label="Blob storage">
          <div class="card-head">
            <span class="section-label"><app-icon name="package" /> Blob storage</span>
            <span class="badge mono">{{ state.containers.length }} container(s)</span>
          </div>
          <form class="inline-form first-form" (submit)="createContainer($event)">
            <label class="field grow">
              <span class="field-label">Container name</span>
              <input
                class="input mono"
                type="text"
                placeholder="uploads"
                autocomplete="off"
                [value]="newContainerName()"
                (input)="onNewContainerName($event)"
              />
            </label>
            <label class="field grow">
              <span class="field-label">Public access</span>
              <select class="select mono" [value]="newContainerAccess()" (change)="onNewContainerAccess($event)">
                @for (access of publicAccessOptions; track access) {
                  <option [value]="access">{{ access }}</option>
                }
              </select>
            </label>
            <button class="btn primary small" type="submit" [disabled]="store.busy() || !newContainerName().trim()">
              <app-icon name="plus" /> Create container
            </button>
          </form>
          @if (newContainerAccess() !== 'off') {
            <p class="callout warn small-callout">
              <app-icon name="alert" /> <strong>Public access '{{ newContainerAccess() }}'.</strong>
              Blobs in this container would be readable without a key — fine for a local lab demo,
              never for real data.
            </p>
          }
          @if (state.containers.length === 0) {
            <p class="callout info small-callout">No containers yet — create one above.</p>
          } @else {
            @for (container of state.containers; track container.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ container.name }}</strong>
                  <span class="badge mono" [class.warn]="container.publicAccess !== 'off'" [class.good]="container.publicAccess === 'off'">
                    publicAccess: {{ container.publicAccess }}
                  </span>
                  <span class="badge mono">{{ container.blobs.length }} blob(s)</span>
                  <span class="badge mono">{{ formatBytes(containerSize(container)) }}</span>
                </div>
                @if (container.publicAccess !== 'off') {
                  <p class="callout warn small-callout">
                    <app-icon name="alert" /> Public access is <strong>{{ container.publicAccess }}</strong> —
                    anyone with the URL can read blobs here. Demo only.
                  </p>
                }
                @if (container.blobs.length === 0) {
                  <p class="muted tiny hint-line">No blobs in this container yet.</p>
                } @else {
                  <div class="data-table" role="table" [attr.aria-label]="'Blobs in ' + container.name">
                    <div class="data-row data-head" role="row">
                      <span>Name</span><span>Size</span><span>Content type</span><span>Modified</span><span></span>
                    </div>
                    @for (blob of container.blobs; track blob.name) {
                      <div class="data-row" role="row">
                        <span class="mono trunc" [title]="blob.name">{{ blob.name }}</span>
                        <span class="mono">{{ formatBytes(blob.size) }}</span>
                        <span class="mono muted trunc" [title]="blob.contentType">{{ blob.contentType }}</span>
                        <span class="mono muted trunc" [title]="blob.lastModified">{{ blob.lastModified }}</span>
                        <button
                          class="icon-btn small-icon"
                          type="button"
                          [disabled]="store.busy()"
                          [attr.aria-label]="'Delete blob ' + blob.name"
                          [title]="'Delete ' + blob.name"
                          (click)="deleteBlob(container.name, blob.name)"
                        >
                          <app-icon name="trash" />
                        </button>
                      </div>
                    }
                  </div>
                }
                <form class="upload-form" (submit)="uploadBlob($event, container.name)">
                  <label class="field grow">
                    <span class="field-label">Blob name</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="hello.txt"
                      autocomplete="off"
                      [value]="uploadNameFor(container.name)"
                      (input)="onUploadName(container.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Content</span>
                    <textarea
                      class="textarea mono"
                      rows="2"
                      placeholder="Blob content…"
                      [value]="uploadContentFor(container.name)"
                      (input)="onUploadContent(container.name, $event)"
                    ></textarea>
                  </label>
                  <button
                    class="btn small"
                    type="submit"
                    [disabled]="store.busy() || !uploadNameFor(container.name).trim()"
                  >
                    <app-icon name="arrow" /> Upload
                  </button>
                </form>
              </div>
            }
          }
        </section>

        <!-- ------------------------------------------------------ service bus -->
        <section class="card pad" aria-label="Service Bus">
          <div class="card-head">
            <span class="section-label"><app-icon name="layers" /> Service Bus</span>
            <span class="badge accent mono">{{ state.serviceBus.namespace }}</span>
            <span class="spacer"></span>
            <button class="btn small" type="button" (click)="sbExplorerOpen.set(true)">
              <app-icon name="layers" /> Service Bus Explorer
            </button>
          </div>

          <form class="inline-form first-form" (submit)="createSbQueue($event)">
            <label class="field grow">
              <span class="field-label">Queue name</span>
              <input
                class="input mono"
                type="text"
                placeholder="jobs"
                autocomplete="off"
                [value]="newQueueName()"
                (input)="onNewQueueName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newQueueName().trim()">
              <app-icon name="plus" /> Create queue
            </button>
          </form>

          @if (state.serviceBus.queues.length === 0) {
            <p class="muted tiny hint-line">No queues yet.</p>
          } @else {
            @for (queue of state.serviceBus.queues; track queue.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ queue.name }}</strong>
                  <span class="badge mono">active {{ queue.messages.length }}</span>
                  <span class="badge mono" [class.warn]="queue.deadLetters.length > 0">DLQ {{ queue.deadLetters.length }}</span>
                  <span class="badge mono">queue</span>
                </div>
                <form class="inline-form" (submit)="sendToQueue($event, queue.name)">
                  <label class="field grow">
                    <span class="field-label">Message body</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="Hello queue"
                      autocomplete="off"
                      [value]="queueBodyFor(queue.name)"
                      (input)="onQueueBody(queue.name, $event)"
                    />
                  </label>
                  <button class="btn small" type="submit" [disabled]="store.busy() || !queueBodyFor(queue.name).trim()">
                    <app-icon name="arrow" /> Send
                  </button>
                  <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="receiveFromQueue(queue.name)">
                    <app-icon name="refresh" /> Receive
                  </button>
                </form>
                @for (msg of queueReceivedFor(queue.name); track msg.id + msg.lockToken) {
                  <div class="received-box">
                    <span class="mono trunc" [title]="msg.body">{{ msg.body }}</span>
                    <span class="badge mono">delivery {{ msg.deliveryCount }}</span>
                    <span class="mono tiny muted trunc" [title]="msg.lockToken ?? ''">lock {{ msg.lockToken ?? '—' }}</span>
                    @if (msg.lockedUntilUtc) { <span class="mono tiny muted">expires {{ lockExpiryLabel(msg.lockedUntilUtc) }}</span> }
                    <span class="spacer"></span>
                    @if (msg.lockToken) {
                      <button class="btn small" type="button" [disabled]="store.busy()" (click)="completeQueueMessage(queue.name, msg)">
                        <app-icon name="check" /> Complete
                      </button>
                      <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="abandonQueueMessage(queue.name, msg)">
                        <app-icon name="x" /> Abandon
                      </button>
                    }
                  </div>
                }
              </div>
            }
          }

          <form class="inline-form" (submit)="createSbTopic($event)">
            <label class="field grow">
              <span class="field-label">Topic name</span>
              <input
                class="input mono"
                type="text"
                placeholder="orders"
                autocomplete="off"
                [value]="newTopicName()"
                (input)="onNewTopicName($event)"
              />
            </label>
            <label class="field grow">
              <span class="field-label">Subscription (optional)</span>
              <input
                class="input mono"
                type="text"
                placeholder="billing"
                autocomplete="off"
                [value]="newTopicSubName()"
                (input)="onNewTopicSubName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newTopicName().trim()">
              <app-icon name="plus" /> Create topic
            </button>
          </form>

          @if (state.serviceBus.topics.length === 0) {
            <p class="muted tiny hint-line">No topics yet.</p>
          } @else {
            @for (topic of state.serviceBus.topics; track topic.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ topic.name }}</strong>
                  <span class="badge mono">topic · {{ topic.subscriptions.length }} subscription(s)</span>
                </div>
                <form class="inline-form" (submit)="sendToTopic($event, topic.name)">
                  <label class="field grow">
                    <span class="field-label">Message body (fans out to every subscription)</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="Order placed"
                      autocomplete="off"
                      [value]="topicBodyFor(topic.name)"
                      (input)="onTopicBody(topic.name, $event)"
                    />
                  </label>
                  <button class="btn small" type="submit" [disabled]="store.busy() || !topicBodyFor(topic.name).trim()">
                    <app-icon name="arrow" /> Send to topic
                  </button>
                </form>
                @if (topic.subscriptions.length === 0) {
                  <p class="muted tiny hint-line">No subscriptions — messages sent here go nowhere.</p>
                }
                @for (sub of topic.subscriptions; track sub.name) {
                  <div class="sub-box">
                    <div class="row wrap-gap">
                      <span class="mono">{{ sub.name }}</span>
                      <span class="badge mono">active {{ sub.messages.length }}</span>
                      <span class="badge mono" [class.warn]="sub.deadLetters.length > 0">DLQ {{ sub.deadLetters.length }}</span>
                      <span class="spacer"></span>
                      <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="receiveFromSubscription(topic.name, sub.name)">
                        <app-icon name="refresh" /> Receive
                      </button>
                    </div>
                    @for (msg of subReceivedFor(topic.name, sub.name); track msg.id + msg.lockToken) {
                      <div class="received-box">
                        <span class="mono trunc" [title]="msg.body">{{ msg.body }}</span>
                        <span class="badge mono">delivery {{ msg.deliveryCount }}</span>
                        <span class="mono tiny muted trunc" [title]="msg.lockToken ?? ''">lock {{ msg.lockToken ?? '—' }}</span>
                    @if (msg.lockedUntilUtc) { <span class="mono tiny muted">expires {{ lockExpiryLabel(msg.lockedUntilUtc) }}</span> }
                        <span class="spacer"></span>
                        @if (msg.lockToken) {
                          <button class="btn small" type="button" [disabled]="store.busy()" (click)="completeSubMessage(topic.name, sub.name, msg)">
                            <app-icon name="check" /> Complete
                          </button>
                          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="abandonSubMessage(topic.name, sub.name, msg)">
                            <app-icon name="x" /> Abandon
                          </button>
                        }
                      </div>
                    }
                  </div>
                }
              </div>
            }
          }
        </section>

        <!-- ------------------------------------------------------ event hubs -->
        <section class="card pad" aria-label="Event Hubs">
          <div class="card-head">
            <span class="section-label"><app-icon name="layers" /> Event Hubs</span>
            <span class="badge accent mono">{{ state.eventHubs.namespace }}</span>
          </div>
          <form class="inline-form first-form" (submit)="createEventHub($event)">
            <label class="field grow">
              <span class="field-label">Hub name</span>
              <input
                class="input mono"
                type="text"
                placeholder="telemetry"
                autocomplete="off"
                [value]="newHubName()"
                (input)="onNewHubName($event)"
              />
            </label>
            <label class="field grow">
              <span class="field-label">Partitions</span>
              <input
                class="input mono"
                type="number"
                min="1"
                step="1"
                autocomplete="off"
                [value]="newHubPartitions()"
                (input)="onNewHubPartitions($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newHubName().trim()">
              <app-icon name="plus" /> Create hub
            </button>
          </form>
          @if (state.eventHubs.hubs.length === 0) {
            <p class="callout info small-callout">No hubs yet — create one above.</p>
          } @else {
            @for (hub of state.eventHubs.hubs; track hub.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ hub.name }}</strong>
                  <span class="badge mono">{{ hub.partitions }} partition(s)</span>
                  <span class="badge mono">{{ hub.events.length }} event(s)</span>
                </div>
                <form class="inline-form" (submit)="sendEvent($event, hub.name)">
                  <label class="field grow">
                    <span class="field-label">Event body</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="sensor reading"
                      autocomplete="off"
                      [value]="hubBodyFor(hub.name)"
                      (input)="onHubBody(hub.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Partition key (optional)</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="device-42"
                      autocomplete="off"
                      [value]="hubKeyFor(hub.name)"
                      (input)="onHubKey(hub.name, $event)"
                    />
                  </label>
                  <button class="btn small" type="submit" [disabled]="store.busy() || !hubBodyFor(hub.name).trim()">
                    <app-icon name="arrow" /> Send
                  </button>
                </form>
                <div class="inline-form">
                  <label class="field grow">
                    <span class="field-label">Consumer group</span>
                    <input
                      class="input mono"
                      type="text"
                      autocomplete="off"
                      [value]="hubGroupFor(hub.name)"
                      (input)="onHubGroup(hub.name, $event)"
                    />
                  </label>
                  <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="readEvents(hub.name)">
                    <app-icon name="refresh" /> Read
                  </button>
                </div>
                @if (hubReadFor(hub.name); as readEventsList) {
                  <p class="section-label sub-label"><app-icon name="list" /> Last read</p>
                  @if (readEventsList.length === 0) {
                    <p class="muted tiny">No new events for this group.</p>
                  } @else {
                    <div class="data-table">
                      @for (evt of readEventsList; track evt.partition + '/' + evt.offset + '/' + $index) {
                        <div class="event-row mono">
                          <span class="badge mono">p{{ evt.partition }}</span>
                          <span class="badge mono">&#64;{{ evt.offset }}</span>
                          <span class="trunc" [title]="evt.body">{{ evt.body }}</span>
                        </div>
                      }
                    </div>
                  }
                }
              </div>
            }
          }
        </section>

        <!-- ------------------------------------------------------ cosmos db -->
        <section class="card pad" aria-label="Cosmos DB">
          <div class="card-head">
            <span class="section-label"><app-icon name="layers" /> Cosmos DB</span>
            <span class="badge accent mono">{{ state.cosmos.account }}</span>
            <span class="badge mono">{{ state.cosmos.databases.length }} database(s)</span>
          </div>
          <form class="inline-form first-form" (submit)="createCosmosDb($event)">
            <label class="field grow">
              <span class="field-label">Database name</span>
              <input
                class="input mono"
                type="text"
                placeholder="catalog"
                autocomplete="off"
                [value]="newCosmosDbName()"
                (input)="onNewCosmosDbName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newCosmosDbName().trim()">
              <app-icon name="plus" /> Create database
            </button>
          </form>
          @if (state.cosmos.databases.length === 0) {
            <p class="callout info small-callout">No databases yet — create one above.</p>
          } @else {
            @for (db of state.cosmos.databases; track db.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ db.name }}</strong>
                  <span class="badge mono">{{ db.containers.length }} container(s)</span>
                </div>
                <form class="inline-form" (submit)="createCosmosContainer($event, db.name)">
                  <label class="field grow">
                    <span class="field-label">Container name</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="items"
                      autocomplete="off"
                      [value]="cosmosContainerNameFor(db.name)"
                      (input)="onCosmosContainerName(db.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Partition key path</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="/category"
                      autocomplete="off"
                      [value]="cosmosContainerPkFor(db.name)"
                      (input)="onCosmosContainerPk(db.name, $event)"
                    />
                  </label>
                  <button
                    class="btn small"
                    type="submit"
                    [disabled]="store.busy() || !cosmosContainerNameFor(db.name).trim()"
                  >
                    <app-icon name="plus" /> Create container
                  </button>
                </form>
                @if (db.containers.length === 0) {
                  <p class="muted tiny hint-line">No containers in this database yet.</p>
                }
                @for (container of db.containers; track container.name) {
                  <div class="sub-box">
                    <div class="row wrap-gap">
                      <strong class="mono">{{ container.name }}</strong>
                      <span class="badge mono">pk: {{ container.partitionKeyPath }}</span>
                      <span class="badge mono">{{ container.items.length }} item(s)</span>
                    </div>
                    @if (container.items.length === 0) {
                      <p class="muted tiny hint-line">No items in this container yet.</p>
                    } @else {
                      <div class="data-table" role="table" [attr.aria-label]="'Items in ' + container.name">
                        <div class="data-row data-head" role="row">
                          <span>Id</span><span>Partition key</span><span>Etag</span><span>Size</span><span></span>
                        </div>
                        @for (item of container.items; track item.id + '::' + item.partitionKey) {
                          <div class="data-row" role="row">
                            <span class="mono trunc" [title]="item.id">{{ item.id }}</span>
                            <span class="mono trunc" [title]="item.partitionKey">{{ item.partitionKey }}</span>
                            <span class="mono muted trunc" [title]="item.etag">{{ etagShort(item.etag) }}</span>
                            <span class="mono">{{ formatBytes(item.body.length) }}</span>
                            <button
                              class="icon-btn small-icon"
                              type="button"
                              [disabled]="store.busy()"
                              [attr.aria-label]="'Delete item ' + item.id"
                              [title]="'Delete ' + item.id"
                              (click)="deleteCosmosItem(db.name, container.name, item.id, item.partitionKey)"
                            >
                              <app-icon name="trash" />
                            </button>
                          </div>
                        }
                      </div>
                    }
                    <form class="upload-form" (submit)="createCosmosItem($event, db.name, container.name)">
                      <label class="field grow">
                        <span class="field-label">Item id</span>
                        <input
                          class="input mono"
                          type="text"
                          placeholder="item-1"
                          autocomplete="off"
                          [value]="cosmosItemIdFor(db.name, container.name)"
                          (input)="onCosmosItemId(db.name, container.name, $event)"
                        />
                      </label>
                      <label class="field grow">
                        <span class="field-label">Partition key</span>
                        <input
                          class="input mono"
                          type="text"
                          placeholder="books"
                          autocomplete="off"
                          [value]="cosmosItemPkFor(db.name, container.name)"
                          (input)="onCosmosItemPk(db.name, container.name, $event)"
                        />
                      </label>
                      <label class="field grow">
                        <span class="field-label">Body (JSON)</span>
                        <textarea
                          class="textarea mono"
                          rows="2"
                          placeholder="JSON body…"
                          [value]="cosmosItemBodyFor(db.name, container.name)"
                          (input)="onCosmosItemBody(db.name, container.name, $event)"
                        ></textarea>
                      </label>
                      <label class="perm-check">
                        <input
                          type="checkbox"
                          [checked]="cosmosItemUpsertFor(db.name, container.name)"
                          (change)="onCosmosItemUpsert(db.name, container.name, $event)"
                        />
                        <span class="mono">upsert</span>
                      </label>
                      <button
                        class="btn small"
                        type="submit"
                        [disabled]="store.busy() || !cosmosItemIdFor(db.name, container.name).trim()"
                      >
                        <app-icon name="plus" /> Create item
                      </button>
                    </form>
                    <p class="muted tiny hint-line">
                      Identity is (id, partition key) — the same id in two partitions coexists.
                      Without <code class="mono">upsert</code>, a duplicate fails 409.
                    </p>
                    <div class="inline-form">
                      <label class="field grow">
                        <span class="field-label">Query WHERE (optional)</span>
                        <input
                          class="input mono"
                          type="text"
                          placeholder="c.category='books'"
                          autocomplete="off"
                          [value]="cosmosQueryWhereFor(db.name, container.name)"
                          (input)="onCosmosQueryWhere(db.name, container.name, $event)"
                        />
                      </label>
                      <button
                        class="btn ghost small"
                        type="button"
                        [disabled]="store.busy()"
                        (click)="runCosmosQuery(db.name, container.name)"
                      >
                        <app-icon name="search" /> Run query
                      </button>
                    </div>
                    @if (cosmosQueryResultFor(db.name, container.name); as queryItems) {
                      <p class="section-label sub-label">
                        <app-icon name="list" /> Query result
                        <span class="badge mono">{{ queryItems.length }} item(s)</span>
                      </p>
                      @if (queryItems.length === 0) {
                        <p class="muted tiny">Query matched no items.</p>
                      } @else {
                        <ul class="plain-list">
                          @for (hit of queryItems; track hit.id + '::' + hit.partitionKey) {
                            <li class="mono tiny trunc" [title]="hit.body">{{ hit.body }}</li>
                          }
                        </ul>
                      }
                    }
                  </div>
                }
              </div>
            }
          }
        </section>

        <!-- ------------------------------------------------------ table storage -->
        <section class="card pad" aria-label="Table Storage">
          <div class="card-head">
            <span class="section-label"><app-icon name="list" /> Table Storage</span>
            <span class="badge mono">{{ state.tables.length }} table(s)</span>
          </div>
          <form class="inline-form first-form" (submit)="createTable($event)">
            <label class="field grow">
              <span class="field-label">Table name</span>
              <input
                class="input mono"
                type="text"
                placeholder="customers"
                autocomplete="off"
                [value]="newTableName()"
                (input)="onNewTableName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newTableName().trim()">
              <app-icon name="plus" /> Create table
            </button>
          </form>
          @if (state.tables.length === 0) {
            <p class="callout info small-callout">No tables yet — create one above.</p>
          } @else {
            @for (table of state.tables; track table.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ table.name }}</strong>
                  <span class="badge mono">{{ table.entities.length }} entit{{ table.entities.length === 1 ? 'y' : 'ies' }}</span>
                  @if (tableAppliedFilterFor(table.name)) {
                    <span class="badge mono">
                      pk = {{ tableAppliedFilterFor(table.name) }}: {{ filteredEntities(table).length }} match(es)
                    </span>
                  }
                </div>
                <div class="inline-form">
                  <label class="field grow">
                    <span class="field-label">Partition key filter (optional)</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="customers"
                      autocomplete="off"
                      [value]="tableFilterFor(table.name)"
                      (input)="onTableFilter(table.name, $event)"
                    />
                  </label>
                  <button
                    class="btn ghost small"
                    type="button"
                    [disabled]="store.busy()"
                    (click)="applyTableFilter(table.name)"
                  >
                    <app-icon name="list" /> List
                  </button>
                </div>
                @if (filteredEntities(table).length === 0) {
                  <p class="muted tiny hint-line">
                    No entities{{ tableAppliedFilterFor(table.name) ? ' for this partition key' : '' }} yet.
                  </p>
                } @else {
                  <div class="data-table" role="table" [attr.aria-label]="'Entities in ' + table.name">
                    <div class="data-row data-head" role="row">
                      <span>Partition key</span><span>Row key</span><span>Properties</span><span>Etag</span><span></span>
                    </div>
                    @for (entity of filteredEntities(table); track entity.partitionKey + '::' + entity.rowKey) {
                      <div class="data-row" role="row">
                        <span class="mono trunc" [title]="entity.partitionKey">{{ entity.partitionKey }}</span>
                        <span class="mono trunc" [title]="entity.rowKey">{{ entity.rowKey }}</span>
                        <span class="mono muted trunc" [title]="propertiesSummary(entity)">{{ propertiesSummary(entity) }}</span>
                        <span class="mono muted trunc" [title]="entity.etag">{{ etagShort(entity.etag) }}</span>
                        <button
                          class="icon-btn small-icon"
                          type="button"
                          [disabled]="store.busy()"
                          [attr.aria-label]="'Delete entity ' + entity.rowKey"
                          [title]="'Delete ' + entity.rowKey"
                          (click)="deleteTableEntity(table.name, entity.partitionKey, entity.rowKey)"
                        >
                          <app-icon name="trash" />
                        </button>
                      </div>
                    }
                  </div>
                }
                <form class="inline-form" (submit)="upsertTableEntity($event, table.name)">
                  <label class="field grow">
                    <span class="field-label">Partition key</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="customers"
                      autocomplete="off"
                      [value]="tableUpsertPkFor(table.name)"
                      (input)="onTableUpsertPk(table.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Row key</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="ada-1"
                      autocomplete="off"
                      [value]="tableUpsertRkFor(table.name)"
                      (input)="onTableUpsertRk(table.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Properties</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="name=Ada,city=London"
                      autocomplete="off"
                      [value]="tableUpsertPropsFor(table.name)"
                      (input)="onTableUpsertProps(table.name, $event)"
                    />
                  </label>
                  <button
                    class="btn small"
                    type="submit"
                    [disabled]="store.busy() || !tableUpsertPkFor(table.name).trim() || !tableUpsertRkFor(table.name).trim()"
                  >
                    <app-icon name="plus" /> Upsert entity
                  </button>
                </form>
                <p class="muted tiny hint-line">
                  Properties parse as comma-separated <code class="mono">name=value</code> pairs,
                  e.g. <code class="mono">name=Ada,city=London</code>.
                </p>
              </div>
            }
          }
        </section>

        <!-- ------------------------------------------------------ azure sql -->
        <section class="card pad" aria-label="Azure SQL">
          <div class="card-head">
            <span class="section-label"><app-icon name="terminal" /> Azure SQL</span>
            <span class="badge accent mono">{{ state.sql.server }}</span>
            <span class="badge mono">{{ state.sql.databases.length }} database(s)</span>
          </div>
          <form class="inline-form first-form" (submit)="createSqlDb($event)">
            <label class="field grow">
              <span class="field-label">Database name</span>
              <input
                class="input mono"
                type="text"
                placeholder="shop"
                autocomplete="off"
                [value]="newSqlDbName()"
                (input)="onNewSqlDbName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newSqlDbName().trim()">
              <app-icon name="plus" /> Create database
            </button>
          </form>
          @if (state.sql.databases.length === 0) {
            <p class="callout info small-callout">
              No databases yet — create one above, then run T-SQL below
              (<code class="mono">CREATE TABLE</code>, <code class="mono">INSERT</code>,
              <code class="mono">SELECT</code> …).
            </p>
          } @else {
            @for (db of state.sql.databases; track db.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ db.name }}</strong>
                  <span class="badge mono">{{ db.tables.length }} table(s)</span>
                </div>
                @if (db.tables.length === 0) {
                  <p class="muted tiny hint-line">
                    No tables in this database yet — <code class="mono">CREATE TABLE …</code> via the SQL box below.
                  </p>
                } @else {
                  @for (table of db.tables; track table.name) {
                    <button
                      type="button"
                      class="app-row sql-table-row"
                      [class.is-selected]="isSelectedSqlTable(db.name, table.name)"
                      [attr.aria-pressed]="isSelectedSqlTable(db.name, table.name) + ''"
                      (click)="selectSqlTable(db.name, table.name)"
                    >
                      <app-icon name="list" />
                      <span class="mono app-name sql-table-name" [title]="table.name">{{ table.name }}</span>
                      <span class="badge mono">{{ table.columns.length }} col(s)</span>
                      <span class="badge mono">{{ table.rows.length }} row(s)</span>
                    </button>
                    @if (isSelectedSqlTable(db.name, table.name)) {
                      <div class="sub-box">
                        <div class="row wrap-gap">
                          <span class="section-label sub-label-inline"><app-icon name="layers" /> {{ table.name }}</span>
                          <span class="badge mono">{{ table.rows.length }} row(s)</span>
                        </div>
                        @if (table.columns.length > 0) {
                          <div class="schema-chips" aria-label="Schema">
                            @for (column of table.columns; track column.name) {
                              <span class="badge mono">{{ column.name }}:{{ column.type }}</span>
                            }
                          </div>
                        }
                        @if (table.rows.length === 0) {
                          <p class="muted tiny hint-line">No rows yet.</p>
                        } @else {
                          <div class="sql-grid-wrap">
                            <table class="sql-grid" [attr.aria-label]="'Rows in ' + table.name">
                              <thead>
                                <tr>
                                  @for (column of table.columns; track column.name) {
                                    <th class="mono">{{ column.name }}</th>
                                  }
                                </tr>
                              </thead>
                              <tbody>
                                @for (row of table.rows; track $index) {
                                  <tr>
                                    @for (column of table.columns; track column.name) {
                                      <td class="mono" [title]="row.values[column.name] ?? ''">{{ row.values[column.name] ?? '' }}</td>
                                    }
                                  </tr>
                                }
                              </tbody>
                            </table>
                          </div>
                        }
                      </div>
                    }
                  }
                }
              </div>
            }

            <hr class="sep" />
            <p class="section-label sub-label"><app-icon name="terminal" /> Run SQL</p>
            <form (submit)="runSqlExec($event)">
              <div class="inline-form sql-exec-form">
                <label class="field grow">
                  <span class="field-label">Database</span>
                  <select class="select mono" [value]="sqlExecDbEffective()" (change)="onSqlExecDb($event)">
                    @for (db of state.sql.databases; track db.name) {
                      <option [value]="db.name">{{ db.name }}</option>
                    }
                  </select>
                </label>
              </div>
              <label class="field sql-text-field">
                <span class="field-label">SQL (one statement)</span>
                <textarea
                  class="textarea mono"
                  rows="4"
                  placeholder="CREATE TABLE products (id INT, name VARCHAR(100)); INSERT INTO products VALUES (1, 'Widget'); SELECT * FROM products"
                  [value]="sqlText()"
                  (input)="onSqlText($event)"
                ></textarea>
              </label>
              <div class="row wrap-gap sql-run-row">
                <button
                  class="btn primary small"
                  type="submit"
                  [disabled]="store.busy() || !sqlText().trim() || !sqlExecDbEffective()"
                >
                  <app-icon name="play" /> Run SQL
                </button>
                <span class="muted tiny">CREATE TABLE … · INSERT INTO … VALUES … · SELECT * FROM … WHERE …</span>
              </div>
            </form>
            @if (sqlError()) {
              <p class="callout bad small-callout" role="alert">
                <app-icon name="alert" /> <span class="mono">{{ sqlError() }}</span>
              </p>
            } @else if (sqlResult(); as res) {
              @if (res.columns; as columns) {
                @if (res.rows; as rows) {
                  <p class="section-label sub-label">
                    <app-icon name="list" /> Result
                    <span class="badge mono">{{ rows.length }} row(s)</span>
                  </p>
                  <div class="sql-grid-wrap">
                    <table class="sql-grid" aria-label="SQL result">
                      <thead>
                        <tr>
                          @for (column of columns; track column) {
                            <th class="mono">{{ column }}</th>
                          }
                        </tr>
                      </thead>
                      <tbody>
                        @for (row of rows; track $index) {
                          <tr>
                            @for (column of columns; track column) {
                              <td class="mono" [title]="row[column] ?? ''">{{ row[column] ?? '' }}</td>
                            }
                          </tr>
                        }
                      </tbody>
                    </table>
                  </div>
                  @if (rows.length === 0) {
                    <p class="muted tiny hint-line">Query returned no rows.</p>
                  }
                } @else {
                  <p class="callout good small-callout">
                    <app-icon name="check" /> <span class="mono">{{ res.affected }} row(s) affected</span>
                  </p>
                }
              } @else {
                <p class="callout good small-callout">
                  <app-icon name="check" /> <span class="mono">{{ res.affected }} row(s) affected</span>
                </p>
              }
            }
          }
        </section>

        <!-- ------------------------------------------------------ redis -->
        <section class="card pad" aria-label="Azure Cache for Redis">
          <div class="card-head">
            <span class="section-label"><app-icon name="key" /> Azure Cache for Redis</span>
            <span class="badge mono">{{ state.caches.length }} cache(s)</span>
          </div>
          <form class="inline-form first-form" (submit)="createRedisCache($event)">
            <label class="field grow">
              <span class="field-label">Cache name</span>
              <input
                class="input mono"
                type="text"
                placeholder="session-cache"
                autocomplete="off"
                [value]="newRedisCacheName()"
                (input)="onNewRedisCacheName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newRedisCacheName().trim()">
              <app-icon name="plus" /> Create cache
            </button>
          </form>
          @if (state.caches.length === 0) {
            <p class="callout info small-callout">No caches yet — create one above.</p>
          } @else if (selectedRedisCache(); as cache) {
            <div class="inline-form">
              <label class="field grow">
                <span class="field-label">Cache</span>
                <select class="select mono" [value]="cache.name" (change)="onRedisCacheSelect($event)">
                  @for (c of state.caches; track c.name) {
                    <option [value]="c.name">{{ c.name }}</option>
                  }
                </select>
              </label>
              <span class="badge mono">{{ cache.keys.length }} key(s)</span>
            </div>

            <div class="entity-box">
              <div class="row wrap-gap">
                <strong class="mono">{{ cache.name }}</strong>
                <span class="badge mono">{{ cache.keys.length }} key(s)</span>
              </div>
              @if (cache.keys.length === 0) {
                <p class="muted tiny hint-line">
                  No keys yet — try <code class="mono">SET session:42 "abc" EX 60</code> below.
                </p>
              } @else {
                <div class="data-table" role="table" [attr.aria-label]="'Keys in ' + cache.name">
                  <div class="data-row redis-row data-head" role="row">
                    <span>Key</span><span>Type</span><span>TTL</span><span>Value</span><span></span>
                  </div>
                  @for (entry of cache.keys; track entry.key) {
                    <div class="data-row redis-row" role="row">
                      <span class="mono trunc" [title]="entry.key">{{ entry.key }}</span>
                      <span><span class="badge mono">{{ entry.type }}</span></span>
                      <span class="mono" [title]="entry.expiresAtUtc ?? 'persist'">{{ redisTtlLabel(entry) }}</span>
                      <span class="mono muted trunc" [title]="redisValuePreview(entry)">{{ redisValuePreview(entry) }}</span>
                      <button
                        class="icon-btn small-icon"
                        type="button"
                        [disabled]="store.busy()"
                        [attr.aria-label]="'Delete key ' + entry.key"
                        [title]="'DEL ' + entry.key"
                        (click)="deleteRedisKey(cache.name, entry.key)"
                      >
                        <app-icon name="x" />
                      </button>
                    </div>
                  }
                </div>
              }
            </div>

            <hr class="sep" />
            <p class="section-label sub-label"><app-icon name="terminal" /> Redis commands</p>
            <div class="quick-chips" role="group" aria-label="Quick Redis commands">
              <button class="btn ghost small mono" type="button" [disabled]="store.busy()" (click)="quickRedis('PING')">
                PING
              </button>
              <button class="btn ghost small mono" type="button" [disabled]="store.busy()" (click)="quickRedis('KEYS *')">
                KEYS *
              </button>
              <button class="btn ghost small mono" type="button" [disabled]="store.busy()" (click)="quickRedis('FLUSHDB')">
                FLUSHDB
              </button>
            </div>
            @if (redisFlushArmed()) {
              <p class="callout warn small-callout">
                <app-icon name="alert" /> <strong>Flush all keys in '{{ cache.name }}'?</strong>
                This deletes every key in this cache.
                <span class="row wrap-gap flush-actions">
                  <button class="btn small" type="button" [disabled]="store.busy()" (click)="confirmFlushRedis(cache.name)">
                    <app-icon name="trash" /> Flush FLUSHDB
                  </button>
                  <button class="btn ghost small" type="button" (click)="cancelFlushRedis()">
                    <app-icon name="x" /> Cancel
                  </button>
                </span>
              </p>
            }
            <form class="inline-form" (submit)="runRedisForm($event)">
              <label class="field grow">
                <span class="field-label">Command</span>
                <input
                  class="input mono"
                  type="text"
                  placeholder='SET session:42 "abc" EX 60'
                  autocomplete="off"
                  [value]="redisCommand()"
                  (input)="onRedisCommand($event)"
                />
              </label>
              <button class="btn primary small" type="submit" [disabled]="store.busy() || !redisCommand().trim()">
                <app-icon name="play" /> Run
              </button>
            </form>
            @if (redisResult(); as resultLine) {
              <p class="callout small-callout" [class.bad]="resultLine.error" [class.good]="!resultLine.error">
                <span class="mono">{{ resultLine.text }}</span>
              </p>
            }
            @if (redisTranscript().length > 0) {
              <p class="section-label sub-label"><app-icon name="list" /> Recent results</p>
              <ul class="plain-list redis-transcript">
                @for (line of redisTranscript(); track $index) {
                  <li class="mono tiny trunc" [title]="line">{{ line }}</li>
                }
              </ul>
            }
          }
        </section>

        <!-- ------------------------------------------------------ key vault -->
        <section class="card pad" aria-label="Key Vault">
          <div class="card-head">
            <span class="section-label"><app-icon name="lock" /> Key Vault</span>
            <span class="badge mono">{{ state.keyVaults.length }} vault(s)</span>
          </div>
          <form class="inline-form first-form" (submit)="createKeyVault($event)">
            <label class="field grow">
              <span class="field-label">Vault name</span>
              <input
                class="input mono"
                type="text"
                placeholder="lab-kv"
                autocomplete="off"
                [value]="newVaultName()"
                (input)="onNewVaultName($event)"
              />
            </label>
            <button class="btn small" type="submit" [disabled]="store.busy() || !newVaultName().trim()">
              <app-icon name="plus" /> Create vault
            </button>
          </form>
          @if (state.keyVaults.length === 0) {
            <p class="callout info small-callout">No vaults yet — create one above.</p>
          } @else {
            @for (vault of state.keyVaults; track vault.name) {
              <div class="entity-box">
                <div class="row wrap-gap">
                  <strong class="mono">{{ vault.name }}</strong>
                  <span class="mono tiny muted trunc" [title]="vault.vaultUri">{{ vault.vaultUri }}</span>
                  <span class="badge mono">{{ vault.secrets.length }} secret(s)</span>
                </div>
                @if (vault.accessPolicies.length > 0) {
                  <div class="row wrap-gap hint-line">
                    @for (policy of vault.accessPolicies; track policy.principal + $index) {
                      <span class="badge mono" [title]="policy.permissions.join(', ')">
                        <app-icon name="shield" /> {{ policy.principal }}: {{ policy.permissions.join(', ') }}
                      </span>
                    }
                  </div>
                } @else {
                  <p class="muted tiny hint-line">No access policies — nobody can show secrets yet.</p>
                }

                @if (vault.secrets.length === 0) {
                  <p class="muted tiny hint-line">No secrets in this vault yet.</p>
                } @else {
                  <div class="data-table" role="table" [attr.aria-label]="'Secrets in ' + vault.name">
                    <div class="data-row kv-row data-head" role="row">
                      <span>Name</span><span>Preview</span><span>Version</span><span>Enabled</span>
                    </div>
                    @for (secret of vault.secrets; track secret.name) {
                      <div class="data-row kv-row" role="row">
                        <span class="mono trunc" [title]="secret.name">{{ secret.name }}</span>
                        <span class="mono muted trunc" [title]="secret.preview">{{ secret.preview }}</span>
                        <span class="mono">v{{ secret.version }}</span>
                        <app-status-pill
                          [status]="secret.enabled ? 'pass' : 'fail'"
                          [labelOverride]="secret.enabled ? 'enabled' : 'disabled'"
                        />
                      </div>
                    }
                  </div>
                }

                <form class="inline-form" (submit)="setVaultSecret($event, vault.name)">
                  <label class="field grow">
                    <span class="field-label">Secret name</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="api-key"
                      autocomplete="off"
                      [value]="vaultSecretNameFor(vault.name)"
                      (input)="onVaultSecretName(vault.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Value</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="s3cr3t"
                      autocomplete="off"
                      [value]="vaultSecretValueFor(vault.name)"
                      (input)="onVaultSecretValue(vault.name, $event)"
                    />
                  </label>
                  <button
                    class="btn small"
                    type="submit"
                    [disabled]="store.busy() || !vaultSecretNameFor(vault.name).trim() || !vaultSecretValueFor(vault.name).trim()"
                  >
                    <app-icon name="key" /> Set secret
                  </button>
                </form>

                <form class="inline-form" (submit)="showVaultSecret($event, vault.name)">
                  <label class="field grow">
                    <span class="field-label">Show secret name</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="api-key"
                      autocomplete="off"
                      [value]="vaultShowNameFor(vault.name)"
                      (input)="onVaultShowName(vault.name, $event)"
                    />
                  </label>
                  <label class="field grow">
                    <span class="field-label">Principal</span>
                    <input
                      class="input mono"
                      type="text"
                      autocomplete="off"
                      [value]="vaultShowPrincipalFor(vault.name)"
                      (input)="onVaultShowPrincipal(vault.name, $event)"
                    />
                  </label>
                  <button class="btn ghost small" type="submit" [disabled]="store.busy() || !vaultShowNameFor(vault.name).trim()">
                    <app-icon name="lock" /> Show secret
                  </button>
                </form>
                @if (vaultShowResultFor(vault.name); as shown) {
                  <p class="callout small-callout" [class.bad]="shown.error" [class.good]="!shown.error">
                    <span class="mono">{{ shown.text }}</span>
                  </p>
                }

                <form class="inline-form" (submit)="grantVaultAccess($event, vault.name)">
                  <label class="field grow">
                    <span class="field-label">Grant to principal</span>
                    <input
                      class="input mono"
                      type="text"
                      placeholder="you"
                      autocomplete="off"
                      [value]="vaultGrantPrincipalFor(vault.name)"
                      (input)="onVaultGrantPrincipal(vault.name, $event)"
                    />
                  </label>
                  <span class="perm-group" role="group" [attr.aria-label]="'Permissions for ' + vault.name">
                    @for (perm of kvPermissions; track perm) {
                      <label class="perm-check">
                        <input
                          type="checkbox"
                          [checked]="grantPermSelected(vault.name, perm)"
                          (change)="onGrantPerm(vault.name, perm, $event)"
                        />
                        <span class="mono">{{ perm }}</span>
                      </label>
                    }
                  </span>
                  <button
                    class="btn small"
                    type="submit"
                    [disabled]="store.busy() || !vaultGrantPrincipalFor(vault.name).trim() || vaultGrantPermsFor(vault.name).length === 0"
                  >
                    <app-icon name="shield" /> Grant
                  </button>
                </form>
              </div>
            }
          }
        </section>
      </div>
    } @else {
      <div class="callout warn" role="alert">
        <strong>Lab is offline or still loading.</strong>
        Start the API with <code class="mono">npm run api</code> (port 5080), then reload. Account,
        apps and settings will appear here once the emulator answers.
      </div>
    }
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .pad { padding: 14px; }
      .card-head { display: flex; align-items: center; gap: 9px; margin-bottom: 11px; flex-wrap: wrap; }
      .card-head .section-label { display: inline-flex; align-items: center; gap: 6px; }
      .sub-label { display: flex; align-items: center; gap: 6px; margin: 12px 0 8px; }
      .kv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 18px; margin: 0; }
      .kv dt { font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted-2); margin-bottom: 3px; }
      .kv dd { margin: 0; font-size: 12.5px; color: var(--text-soft); overflow-wrap: anywhere; }
      .stack-inline { display: flex; flex-wrap: wrap; gap: 5px; }
      .plain-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
      .secret-row { display: flex; gap: 10px; align-items: baseline; min-width: 0; }
      .secret-name { font-size: 12px; color: var(--text-soft); flex: 0 0 auto; }
      .trunc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .files li { padding: 2px 0; color: var(--muted); }
      .small-callout { margin-top: 10px; }
      .form-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .wrap-gap { gap: 7px; }
      .app-list li { margin: 0; }
      .app-row {
        display: flex; align-items: center; gap: 9px; width: 100%; flex-wrap: wrap;
        padding: 9px 11px; border-radius: var(--radius-sm); cursor: pointer; text-align: left;
        border: 1px solid var(--line); background: rgba(255, 255, 255, 0.02); color: var(--text-soft);
      }
      .app-row:hover { border-color: var(--line-strong); background: rgba(255, 255, 255, 0.045); }
      .app-row.is-selected { border-color: var(--accent-line); background: var(--accent-soft); }
      .app-name { font-weight: 700; font-size: 13px; color: var(--text); }
      .detail-name { font-size: 15px; font-weight: 750; color: var(--text); }
      .inline-form { display: flex; align-items: flex-end; gap: 9px; flex-wrap: wrap; margin-top: 10px; }
      .inline-form .grow { flex: 1 1 170px; }
      .hint-line { margin: 6px 0 0; }
      .status-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 14px; }
      .sep { margin: 16px 0 2px; }
      .slot-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .slot-box { border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 11px; background: rgba(255, 255, 255, 0.02); min-width: 0; }
      .slot-name { font-size: 13.5px; text-transform: capitalize; }
      .slot-kv { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 14px; margin: 10px 0 0; }
      .slot-kv dt { font-size: 9.5px; font-weight: 700; letter-spacing: 0.11em; text-transform: uppercase; color: var(--muted-2); }
      .slot-kv dd { margin: 2px 0 0; font-size: 12px; color: var(--text-soft); }
      .swap-row { margin-top: 10px; }
      .settings-table { border: 1px solid var(--line); border-radius: var(--radius-sm); overflow: hidden; }
      .settings-row {
        display: grid; grid-template-columns: minmax(130px, 1fr) minmax(0, 1.4fr) auto;
        align-items: center; gap: 10px; padding: 7px 10px; font-size: 12px;
      }
      .settings-row + .settings-row { border-top: 1px solid var(--line); }
      .setting-key { color: var(--text-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .small-icon { width: 30px; height: 30px; }
      .fn-row { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 1px solid var(--line); border-radius: var(--radius-sm); min-width: 0; }
      .fn-head { gap: 6px; }
      .first-form { margin-top: 0; }
      .entity-box { border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 11px; margin-top: 10px; background: rgba(255, 255, 255, 0.02); min-width: 0; display: flex; flex-direction: column; gap: 8px; }
      .sub-box { border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 9px; background: rgba(255, 255, 255, 0.015); min-width: 0; display: flex; flex-direction: column; gap: 7px; }
      .data-table { border: 1px solid var(--line); border-radius: var(--radius-sm); overflow: hidden; }
      .data-row { display: grid; grid-template-columns: minmax(110px, 1.4fr) 70px minmax(90px, 1fr) minmax(110px, 1fr) auto; align-items: center; gap: 9px; padding: 6px 10px; font-size: 12px; min-width: 0; }
      .data-row + .data-row { border-top: 1px solid var(--line); }
      .kv-row { grid-template-columns: minmax(110px, 1.2fr) minmax(90px, 1fr) 52px auto; }
      .data-head { font-size: 9.5px; font-weight: 700; letter-spacing: 0.11em; text-transform: uppercase; color: var(--muted-2); }
      .event-row { display: flex; align-items: center; gap: 7px; padding: 5px 10px; font-size: 12px; min-width: 0; }
      .event-row + .event-row { border-top: 1px solid var(--line); }
      .received-box { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 7px 10px; border: 1px solid var(--accent-line); background: var(--accent-soft); border-radius: var(--radius-sm); font-size: 12px; min-width: 0; }
      .upload-form { display: flex; align-items: flex-end; gap: 9px; flex-wrap: wrap; }
      .upload-form .grow { flex: 1 1 160px; }
      .perm-group { display: inline-flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .perm-check { display: inline-flex; gap: 5px; align-items: center; font-size: 12px; color: var(--text-soft); cursor: pointer; }
      .sql-table-row { margin-top: 0; }
      .sub-label-inline { display: inline-flex; align-items: center; gap: 6px; margin: 0; }
      .schema-chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .sql-grid-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius-sm); min-width: 0; }
      .sql-grid { border-collapse: collapse; width: 100%; font-size: 12px; }
      .sql-grid th, .sql-grid td { padding: 6px 9px; text-align: left; border-top: 1px solid var(--line); white-space: nowrap; }
      .sql-grid thead th { border-top: 0; font-size: 9.5px; font-weight: 700; letter-spacing: 0.11em; text-transform: uppercase; color: var(--muted-2); }
      .sql-grid tbody tr:first-child td { border-top-color: var(--line-strong); }
      .sql-exec-form { margin-top: 0; }
      .sql-text-field { display: flex; flex-direction: column; gap: 5px; margin-top: 10px; }
      .sql-run-row { margin-top: 10px; align-items: center; }
      .redis-row { grid-template-columns: minmax(110px, 1.3fr) 72px 62px minmax(120px, 2fr) auto; }
      .quick-chips { display: flex; gap: 7px; flex-wrap: wrap; }
      .flush-actions { margin-top: 8px; }
      .redis-transcript li { padding: 3px 0; color: var(--muted); }
      @media (max-width: 620px) {
        .kv-grid, .slot-grid { grid-template-columns: 1fr; }
        .settings-row { grid-template-columns: minmax(0, 1fr) auto; }
        .settings-row .trunc { display: none; }
        .data-row { grid-template-columns: minmax(0, 1.3fr) 62px auto; }
        .data-row > :nth-child(3), .data-row > :nth-child(4) { display: none; }
        .kv-row { grid-template-columns: minmax(0, 1.2fr) 52px auto; }
        .kv-row > :nth-child(2) { display: none; }
        .redis-row { grid-template-columns: minmax(0, 1.3fr) 62px auto; }
        .redis-row > :nth-child(2), .redis-row > :nth-child(3) { display: none; }
      }
    `,
  ],
})
export class ResourceExplorerComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);

  protected readonly stacks: readonly string[] = STACKS;
  protected readonly publicAccessOptions: readonly string[] = PUBLIC_ACCESS_OPTIONS;
  protected readonly triggerOptions: readonly string[] = TRIGGER_OPTIONS;
  protected readonly kvPermissions: readonly string[] = KV_PERMISSIONS;

  protected readonly newName = signal('');
  protected readonly sbExplorerOpen = signal(false);
  protected readonly newStack = signal<string>('DOTNET-ISOLATED|10.0');
  protected readonly newScriptRoot = signal('');

  protected readonly inferredRuntime = computed(() => runtimeFor(this.newStack()));

  protected readonly editStack = signal<string>('DOTNET-ISOLATED|10.0');
  protected readonly editScriptRoot = signal('');

  protected readonly settingKey = signal('');
  protected readonly settingValue = signal('');

  /* App extras: functions / identity */
  protected readonly newFunctionName = signal('');
  protected readonly newFunctionTrigger = signal<string>('timer');
  protected readonly fireResults = signal<Record<string, string>>({});

  /* Blob storage */
  protected readonly newContainerName = signal('');
  protected readonly newContainerAccess = signal<'off' | 'blob' | 'container'>('off');
  protected readonly blobUploadNames = signal<Record<string, string>>({});
  protected readonly blobUploadContents = signal<Record<string, string>>({});

  /* Service Bus */
  protected readonly newQueueName = signal('');
  protected readonly newTopicName = signal('');
  protected readonly newTopicSubName = signal('');
  protected readonly queueBodies = signal<Record<string, string>>({});
  protected readonly topicBodies = signal<Record<string, string>>({});
  /* No local "received" copies: locked messages are derived from live state
     (see queueReceivedFor), so tokens can never go stale here. */

  /* Event Hubs */
  protected readonly newHubName = signal('');
  protected readonly newHubPartitions = signal('4');
  protected readonly hubBodies = signal<Record<string, string>>({});
  protected readonly hubKeys = signal<Record<string, string>>({});
  protected readonly hubGroups = signal<Record<string, string>>({});
  protected readonly hubReadResults = signal<Record<string, EhEvent[]>>({});

  /* Key Vault */
  protected readonly newVaultName = signal('');
  protected readonly vaultSecretNames = signal<Record<string, string>>({});
  protected readonly vaultSecretValues = signal<Record<string, string>>({});
  protected readonly vaultShowNames = signal<Record<string, string>>({});
  protected readonly vaultShowPrincipals = signal<Record<string, string>>({});
  protected readonly vaultShowResults = signal<Record<string, KvShowDisplay>>({});
  protected readonly vaultGrantPrincipals = signal<Record<string, string>>({});
  protected readonly vaultGrantPerms = signal<Record<string, string[]>>({});

  /* Cosmos DB (per-container drafts keyed by db::container) */
  protected readonly newCosmosDbName = signal('');
  protected readonly cosmosContainerNames = signal<Record<string, string>>({});
  protected readonly cosmosContainerPkPaths = signal<Record<string, string>>({});
  protected readonly cosmosItemIds = signal<Record<string, string>>({});
  protected readonly cosmosItemPks = signal<Record<string, string>>({});
  protected readonly cosmosItemBodies = signal<Record<string, string>>({});
  protected readonly cosmosItemUpserts = signal<Record<string, boolean>>({});
  protected readonly cosmosQueryWheres = signal<Record<string, string>>({});
  protected readonly cosmosQueryResults = signal<Record<string, CosmosItem[]>>({});

  /* Table Storage (per-table drafts; the partition filter is applied
     client-side against state via tableAppliedFilters) */
  protected readonly newTableName = signal('');
  protected readonly tableUpsertPks = signal<Record<string, string>>({});
  protected readonly tableUpsertRks = signal<Record<string, string>>({});
  protected readonly tableUpsertProps = signal<Record<string, string>>({});
  protected readonly tableFilterInputs = signal<Record<string, string>>({});
  protected readonly tableAppliedFilters = signal<Record<string, string>>({});

  /* Azure SQL (§9) */
  protected readonly newSqlDbName = signal('');
  protected readonly selectedSqlTableKey = signal('');
  protected readonly sqlExecDb = signal('');
  protected readonly sqlText = signal('');
  protected readonly sqlResult = signal<SqlExecResponse | null>(null);
  protected readonly sqlError = signal('');

  /** Db for the SQL box: explicit selection, else the db of the selected
   *  table, else the first database. */
  protected readonly sqlExecDbEffective = computed(() => {
    const dbs = this.store.state()?.sql?.databases ?? [];
    if (dbs.length === 0) return '';
    const manual = this.sqlExecDb();
    if (manual && dbs.some((d) => d.name === manual)) return manual;
    const selectedDb = this.selectedSqlTableKey().split('::')[0];
    if (selectedDb && dbs.some((d) => d.name === selectedDb)) return selectedDb;
    return dbs[0]?.name ?? '';
  });

  /* Azure Cache for Redis (§9) */
  protected readonly newRedisCacheName = signal('');
  protected readonly redisCacheSelection = signal('');
  protected readonly redisCommand = signal('');
  protected readonly redisResult = signal<{ text: string; error: boolean } | null>(null);
  protected readonly redisTranscript = signal<string[]>([]);
  protected readonly redisFlushArmed = signal(false);

  protected readonly selectedRedisCache = computed<RedisCache | null>(() => {
    const caches = this.store.state()?.caches ?? [];
    if (caches.length === 0) return null;
    const wanted = this.redisCacheSelection();
    return caches.find((c) => c.name === wanted) ?? caches[0] ?? null;
  });

  private syncedAppName = '';

  protected readonly selectedApp = computed<AppResource | null>(() => {
    const apps = this.store.state()?.apps ?? [];
    if (apps.length === 0) return null;
    const wanted = this.ui.selectedApp();
    return apps.find((a) => a.name === wanted) ?? apps[0] ?? null;
  });

  constructor() {
    effect(() => {
      const app = this.selectedApp();
      if (!app || app.name === this.syncedAppName) return;
      this.syncedAppName = app.name;
      untracked(() => {
        this.editStack.set(app.stack);
        this.editScriptRoot.set(app.scriptRoot ?? '');
        this.settingKey.set('');
        this.settingValue.set('');
        this.newFunctionName.set('');
        this.newFunctionTrigger.set('timer');
        this.fireResults.set({});
      });
    });
  }

  /* -------------------------------------------------------------- helpers */

  protected slotDeployment(app: AppResource, slotName: string): Deployment | null {
    return app.slots.find((s) => s.name === slotName)?.deployment ?? null;
  }

  protected slotVersionLabel(app: AppResource, slotName: string): string {
    const dep = this.slotDeployment(app, slotName);
    return dep ? `v${dep.version}` : '—';
  }

  protected settingList(app: AppResource): { key: string; value: string }[] {
    return Object.entries(app.settings)
      .map(([key, value]) => ({ key, value }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  protected effectiveScriptRoot(app: AppResource): string {
    return (
      app.scriptRoot ??
      app.settings['AzureWebJobsScriptRoot'] ??
      'not set'
    );
  }

  /* Per-entity form fields are kept in a Record keyed by container/queue/
     hub/vault name, so each card row owns its inputs without extra components. */
  private textFor(value: WritableSignal<Record<string, string>>, key: string): string {
    return value()[key] ?? '';
  }

  private setText(value: WritableSignal<Record<string, string>>, key: string, text: string): void {
    value.update((map) => ({ ...map, [key]: text }));
  }

  private inputValue(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected containerSize(container: BlobContainer): number {
    return (container.blobs ?? []).reduce((sum, blob) => sum + (blob.size ?? 0), 0);
  }

  protected formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  protected fireKey(app: string, fn: string): string {
    return `${app}::${fn}`;
  }

  protected fireResultFor(app: string, fn: string): string | undefined {
    return this.fireResults()[this.fireKey(app, fn)];
  }

  protected uploadNameFor(container: string): string {
    return this.textFor(this.blobUploadNames, container);
  }

  protected uploadContentFor(container: string): string {
    return this.textFor(this.blobUploadContents, container);
  }

  protected queueBodyFor(queue: string): string {
    return this.textFor(this.queueBodies, queue);
  }

  protected topicBodyFor(topic: string): string {
    return this.textFor(this.topicBodies, topic);
  }

  /**
   * Locked messages for this card, derived from live state rather than a
   * component-local copy taken at receive time. A local copy goes stale the
   * moment the lock is settled elsewhere (Explorer, CLI) or expires: its
   * Complete/Abandon buttons would keep firing a dead token and fail, and a
   * second Receive would orphan the first lock. State-derived rows always
   * carry the current token and disappear as soon as the lock is gone.
   */
  protected queueReceivedFor(queue: string): SbMessage[] {
    const messages = this.store.state()?.serviceBus.queues.find((q) => q.name === queue)?.messages ?? [];
    return messages.filter((m) => m.lockToken);
  }

  protected subReceivedFor(topic: string, subscription: string): SbMessage[] {
    const messages =
      this.store
        .state()
        ?.serviceBus.topics.find((t) => t.name === topic)
        ?.subscriptions.find((s) => s.name === subscription)?.messages ?? [];
    return messages.filter((m) => m.lockToken);
  }

  /** Current lock token for a message id in live state (never a stale copy). */
  private currentLockToken(messages: SbMessage[] | undefined, id: string): string | null {
    return messages?.find((m) => m.id === id)?.lockToken ?? null;
  }

  protected lockExpiryLabel(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  protected hubBodyFor(hub: string): string {
    return this.textFor(this.hubBodies, hub);
  }

  protected hubKeyFor(hub: string): string {
    return this.textFor(this.hubKeys, hub);
  }

  protected hubGroupFor(hub: string): string {
    return this.hubGroups()[hub] ?? '$Default';
  }

  protected hubReadFor(hub: string): EhEvent[] | undefined {
    return this.hubReadResults()[hub];
  }

  protected vaultSecretNameFor(vault: string): string {
    return this.textFor(this.vaultSecretNames, vault);
  }

  protected vaultSecretValueFor(vault: string): string {
    return this.textFor(this.vaultSecretValues, vault);
  }

  protected vaultShowNameFor(vault: string): string {
    return this.textFor(this.vaultShowNames, vault);
  }

  protected vaultShowPrincipalFor(vault: string): string {
    return this.vaultShowPrincipals()[vault] ?? 'you';
  }

  protected vaultShowResultFor(vault: string): KvShowDisplay | undefined {
    return this.vaultShowResults()[vault];
  }

  protected vaultGrantPrincipalFor(vault: string): string {
    return this.textFor(this.vaultGrantPrincipals, vault);
  }

  protected vaultGrantPermsFor(vault: string): string[] {
    return this.vaultGrantPerms()[vault] ?? [];
  }

  protected grantPermSelected(vault: string, perm: string): boolean {
    return this.vaultGrantPermsFor(vault).includes(perm);
  }

  /* Cosmos DB + Table Storage drafts/helpers */
  protected cosmosKey(db: string, container: string): string {
    return `${db}::${container}`;
  }

  protected cosmosContainerNameFor(db: string): string {
    return this.textFor(this.cosmosContainerNames, db);
  }

  protected cosmosContainerPkFor(db: string): string {
    return this.cosmosContainerPkPaths()[db] || '/category';
  }

  protected cosmosItemIdFor(db: string, container: string): string {
    return this.textFor(this.cosmosItemIds, this.cosmosKey(db, container));
  }

  protected cosmosItemPkFor(db: string, container: string): string {
    return this.textFor(this.cosmosItemPks, this.cosmosKey(db, container));
  }

  protected cosmosItemBodyFor(db: string, container: string): string {
    return this.textFor(this.cosmosItemBodies, this.cosmosKey(db, container));
  }

  protected cosmosItemUpsertFor(db: string, container: string): boolean {
    return this.cosmosItemUpserts()[this.cosmosKey(db, container)] ?? false;
  }

  protected cosmosQueryWhereFor(db: string, container: string): string {
    return this.textFor(this.cosmosQueryWheres, this.cosmosKey(db, container));
  }

  protected cosmosQueryResultFor(db: string, container: string): CosmosItem[] | undefined {
    return this.cosmosQueryResults()[this.cosmosKey(db, container)];
  }

  protected etagShort(etag: string): string {
    return etag.length > 12 ? `${etag.slice(0, 12)}…` : etag;
  }

  protected tableUpsertPkFor(table: string): string {
    return this.textFor(this.tableUpsertPks, table);
  }

  protected tableUpsertRkFor(table: string): string {
    return this.textFor(this.tableUpsertRks, table);
  }

  protected tableUpsertPropsFor(table: string): string {
    return this.textFor(this.tableUpsertProps, table);
  }

  protected tableFilterFor(table: string): string {
    return this.textFor(this.tableFilterInputs, table);
  }

  protected tableAppliedFilterFor(table: string): string {
    return this.textFor(this.tableAppliedFilters, table);
  }

  /** Entities after the applied partition filter (client-side; state already
   *  carries every entity, so List needs no extra API call). */
  protected filteredEntities(table: StorageTable): TableEntity[] {
    const all = table.entities ?? [];
    const pk = this.tableAppliedFilterFor(table.name).trim();
    return pk ? all.filter((e) => e.partitionKey === pk) : all;
  }

  protected propertiesSummary(entity: TableEntity): string {
    const entries = Object.entries(entity.properties ?? {});
    return entries.length > 0 ? entries.map(([key, value]) => `${key}=${value}`).join(', ') : '—';
  }

  private parseTableProps(text: string): Record<string, string> {
    const props: Record<string, string> = {};
    for (const part of text.split(',')) {
      const eq = part.indexOf('=');
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (key) props[key] = value;
    }
    return props;
  }

  /* Azure SQL + Redis helpers (§9) */
  protected sqlKey(db: string, table: string): string {
    return `${db}::${table}`;
  }

  protected isSelectedSqlTable(db: string, table: string): boolean {
    return this.selectedSqlTableKey() === this.sqlKey(db, table);
  }

  protected redisTtlLabel(entry: RedisKey): string {
    if (!entry.expiresAtUtc) return 'persist';
    const ms = new Date(entry.expiresAtUtc).getTime() - Date.now();
    if (!Number.isFinite(ms)) return 'persist';
    return `${Math.max(0, Math.round(ms / 1000))}s`;
  }

  protected redisValuePreview(entry: RedisKey): string {
    switch (entry.type) {
      case 'hash': {
        const pairs = Object.entries(entry.hashValue ?? {}).map(([field, value]) => `${field}=${value}`);
        return this.truncateText(pairs.length > 0 ? pairs.join(' · ') : '(empty hash)', 64);
      }
      case 'list':
        return this.truncateText(`[${(entry.listValue ?? []).join(', ')}]`, 64);
      case 'set':
        return this.truncateText(`{${(entry.setValue ?? []).join(', ')}}`, 64);
      case 'string':
      default:
        return this.truncateText(entry.stringValue ?? '', 48);
    }
  }

  private truncateText(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  /* -------------------------------------------------------------- inputs */

  protected onNewName(event: Event): void {
    this.newName.set((event.target as HTMLInputElement).value);
  }

  protected onNewStack(event: Event): void {
    this.newStack.set((event.target as HTMLSelectElement).value);
  }

  protected onNewScriptRoot(event: Event): void {
    this.newScriptRoot.set((event.target as HTMLInputElement).value);
  }

  protected onEditStack(event: Event): void {
    this.editStack.set((event.target as HTMLSelectElement).value);
  }

  protected onEditScriptRoot(event: Event): void {
    this.editScriptRoot.set((event.target as HTMLInputElement).value);
  }

  protected onSettingKey(event: Event): void {
    this.settingKey.set((event.target as HTMLInputElement).value);
  }

  protected onSettingValue(event: Event): void {
    this.settingValue.set((event.target as HTMLInputElement).value);
  }

  protected onNewFunctionName(event: Event): void {
    this.newFunctionName.set(this.inputValue(event));
  }

  protected onNewFunctionTrigger(event: Event): void {
    this.newFunctionTrigger.set((event.target as HTMLSelectElement).value);
  }

  protected onNewContainerName(event: Event): void {
    this.newContainerName.set(this.inputValue(event));
  }

  protected onNewContainerAccess(event: Event): void {
    this.newContainerAccess.set((event.target as HTMLSelectElement).value as 'off' | 'blob' | 'container');
  }

  protected onUploadName(container: string, event: Event): void {
    this.setText(this.blobUploadNames, container, this.inputValue(event));
  }

  protected onUploadContent(container: string, event: Event): void {
    this.setText(this.blobUploadContents, container, (event.target as HTMLTextAreaElement).value);
  }

  protected onNewQueueName(event: Event): void {
    this.newQueueName.set(this.inputValue(event));
  }

  protected onNewTopicName(event: Event): void {
    this.newTopicName.set(this.inputValue(event));
  }

  protected onNewTopicSubName(event: Event): void {
    this.newTopicSubName.set(this.inputValue(event));
  }

  protected onQueueBody(queue: string, event: Event): void {
    this.setText(this.queueBodies, queue, this.inputValue(event));
  }

  protected onTopicBody(topic: string, event: Event): void {
    this.setText(this.topicBodies, topic, this.inputValue(event));
  }

  protected onNewHubName(event: Event): void {
    this.newHubName.set(this.inputValue(event));
  }

  protected onNewHubPartitions(event: Event): void {
    this.newHubPartitions.set(this.inputValue(event));
  }

  protected onHubBody(hub: string, event: Event): void {
    this.setText(this.hubBodies, hub, this.inputValue(event));
  }

  protected onHubKey(hub: string, event: Event): void {
    this.setText(this.hubKeys, hub, this.inputValue(event));
  }

  protected onHubGroup(hub: string, event: Event): void {
    this.setText(this.hubGroups, hub, this.inputValue(event));
  }

  protected onNewVaultName(event: Event): void {
    this.newVaultName.set(this.inputValue(event));
  }

  protected onVaultSecretName(vault: string, event: Event): void {
    this.setText(this.vaultSecretNames, vault, this.inputValue(event));
  }

  protected onVaultSecretValue(vault: string, event: Event): void {
    this.setText(this.vaultSecretValues, vault, this.inputValue(event));
  }

  protected onVaultShowName(vault: string, event: Event): void {
    this.setText(this.vaultShowNames, vault, this.inputValue(event));
  }

  protected onVaultShowPrincipal(vault: string, event: Event): void {
    this.setText(this.vaultShowPrincipals, vault, this.inputValue(event));
  }

  protected onVaultGrantPrincipal(vault: string, event: Event): void {
    this.setText(this.vaultGrantPrincipals, vault, this.inputValue(event));
  }

  protected onGrantPerm(vault: string, perm: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.vaultGrantPerms.update((map) => {
      const current = map[vault] ?? [];
      const next = checked ? [...current, perm] : current.filter((p) => p !== perm);
      return { ...map, [vault]: next };
    });
  }

  protected onNewCosmosDbName(event: Event): void {
    this.newCosmosDbName.set(this.inputValue(event));
  }

  protected onCosmosContainerName(db: string, event: Event): void {
    this.setText(this.cosmosContainerNames, db, this.inputValue(event));
  }

  protected onCosmosContainerPk(db: string, event: Event): void {
    this.setText(this.cosmosContainerPkPaths, db, this.inputValue(event));
  }

  protected onCosmosItemId(db: string, container: string, event: Event): void {
    this.setText(this.cosmosItemIds, this.cosmosKey(db, container), this.inputValue(event));
  }

  protected onCosmosItemPk(db: string, container: string, event: Event): void {
    this.setText(this.cosmosItemPks, this.cosmosKey(db, container), this.inputValue(event));
  }

  protected onCosmosItemBody(db: string, container: string, event: Event): void {
    this.setText(this.cosmosItemBodies, this.cosmosKey(db, container), (event.target as HTMLTextAreaElement).value);
  }

  protected onCosmosItemUpsert(db: string, container: string, event: Event): void {
    const key = this.cosmosKey(db, container);
    const checked = (event.target as HTMLInputElement).checked;
    this.cosmosItemUpserts.update((map) => ({ ...map, [key]: checked }));
  }

  protected onCosmosQueryWhere(db: string, container: string, event: Event): void {
    this.setText(this.cosmosQueryWheres, this.cosmosKey(db, container), this.inputValue(event));
  }

  protected onNewTableName(event: Event): void {
    this.newTableName.set(this.inputValue(event));
  }

  protected onTableUpsertPk(table: string, event: Event): void {
    this.setText(this.tableUpsertPks, table, this.inputValue(event));
  }

  protected onTableUpsertRk(table: string, event: Event): void {
    this.setText(this.tableUpsertRks, table, this.inputValue(event));
  }

  protected onTableUpsertProps(table: string, event: Event): void {
    this.setText(this.tableUpsertProps, table, this.inputValue(event));
  }

  protected onTableFilter(table: string, event: Event): void {
    this.setText(this.tableFilterInputs, table, this.inputValue(event));
  }

  protected onNewSqlDbName(event: Event): void {
    this.newSqlDbName.set(this.inputValue(event));
  }

  protected onSqlExecDb(event: Event): void {
    this.sqlExecDb.set((event.target as HTMLSelectElement).value);
  }

  protected onSqlText(event: Event): void {
    this.sqlText.set((event.target as HTMLTextAreaElement).value);
  }

  protected selectSqlTable(db: string, table: string): void {
    this.selectedSqlTableKey.set(this.sqlKey(db, table));
    this.sqlExecDb.set(db);
  }

  protected onNewRedisCacheName(event: Event): void {
    this.newRedisCacheName.set(this.inputValue(event));
  }

  protected onRedisCacheSelect(event: Event): void {
    this.redisCacheSelection.set((event.target as HTMLSelectElement).value);
    this.redisFlushArmed.set(false);
  }

  protected onRedisCommand(event: Event): void {
    this.redisCommand.set(this.inputValue(event));
  }

  /* -------------------------------------------------------------- actions */

  protected async createApp(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newName().trim();
    if (!name || this.store.busy()) return;
    const scriptRoot = this.newScriptRoot().trim();
    try {
      await this.store.createApp({
        name,
        stack: this.newStack(),
        scriptRoot: scriptRoot ? scriptRoot : undefined,
        settings: { FUNCTIONS_WORKER_RUNTIME: this.inferredRuntime() },
      });
      this.ui.selectApp(name);
      this.newName.set('');
      this.newScriptRoot.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async saveStack(event: Event, appName: string): Promise<void> {
    event.preventDefault();
    try {
      await this.store.updateApp(appName, { stack: this.editStack() });
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async saveScriptRoot(event: Event, appName: string): Promise<void> {
    event.preventDefault();
    const scriptRoot = this.editScriptRoot().trim();
    try {
      await this.store.updateApp(appName, { scriptRoot: scriptRoot ? scriptRoot : null });
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async setStatus(appName: string, status: 'running' | 'stopped'): Promise<void> {
    try {
      await this.store.updateApp(appName, { status });
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async deployTo(appName: string, slot: string): Promise<void> {
    try {
      await this.store.deploy(appName, slot);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async swapSlots(appName: string, source: string, target: string): Promise<void> {
    try {
      await this.store.swap(appName, source, target);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async removeSetting(appName: string, key: string): Promise<void> {
    try {
      await this.store.removeSetting(appName, key);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async addSetting(event: Event, appName: string): Promise<void> {
    event.preventDefault();
    const key = this.settingKey().trim();
    const value = this.settingValue().trim();
    if (!key || !value || this.store.busy()) return;
    try {
      await this.store.setSetting(appName, key, value);
      this.settingKey.set('');
      this.settingValue.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /* ---------------------------------------------------------- app extras */

  protected async assignIdentity(appName: string): Promise<void> {
    try {
      await this.store.assignIdentity(appName);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async addFunction(event: Event, appName: string): Promise<void> {
    event.preventDefault();
    const name = this.newFunctionName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.addFunction(appName, name, this.newFunctionTrigger());
      this.newFunctionName.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async fireFunction(appName: string, fnName: string): Promise<void> {
    const result = await this.store.fireTrigger(appName, fnName);
    if (result) {
      this.fireResults.update((map) => ({
        ...map,
        [this.fireKey(appName, fnName)]: `HTTP ${result.status} — ${result.body} (invocations: ${result.invocations})`,
      }));
    }
  }

  /* ---------------------------------------------------------- blob storage */

  protected async createContainer(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newContainerName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.createContainer(name, this.newContainerAccess());
      this.newContainerName.set('');
      this.newContainerAccess.set('off');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async uploadBlob(event: Event, container: string): Promise<void> {
    event.preventDefault();
    const name = this.uploadNameFor(container).trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.uploadBlob(container, name, this.uploadContentFor(container));
      this.setText(this.blobUploadNames, container, '');
      this.setText(this.blobUploadContents, container, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async deleteBlob(container: string, blob: string): Promise<void> {
    try {
      await this.store.deleteBlob(container, blob);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /* ------------------------------------------------------------- service bus */

  protected async createSbQueue(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newQueueName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.createSbQueue(name);
      this.newQueueName.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async createSbTopic(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newTopicName().trim();
    if (!name || this.store.busy()) return;
    const sub = this.newTopicSubName().trim();
    try {
      await this.store.createSbTopic(name, sub ? [sub] : undefined);
      this.newTopicName.set('');
      this.newTopicSubName.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async sendToQueue(event: Event, queue: string): Promise<void> {
    event.preventDefault();
    const body = this.queueBodyFor(queue).trim();
    if (!body || this.store.busy()) return;
    try {
      await this.store.sbSendQueue(queue, body);
      this.setText(this.queueBodies, queue, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async sendToTopic(event: Event, topic: string): Promise<void> {
    event.preventDefault();
    const body = this.topicBodyFor(topic).trim();
    if (!body || this.store.busy()) return;
    try {
      await this.store.sbSendTopic(topic, body);
      this.setText(this.topicBodies, topic, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async receiveFromQueue(queue: string): Promise<void> {
    try {
      /* LabStore refreshes state from the server, and queueReceivedFor derives
         the locked row from that state — nothing local to keep in sync. */
      await this.store.sbReceiveQueue(queue);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async receiveFromSubscription(topic: string, subscription: string): Promise<void> {
    try {
      await this.store.sbReceiveTopicSubscription(topic, subscription);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async completeQueueMessage(queue: string, msg: SbMessage): Promise<void> {
    const messages = this.store.state()?.serviceBus.queues.find((q) => q.name === queue)?.messages;
    const lockToken = this.currentLockToken(messages, msg.id);
    if (!lockToken) return;
    try {
      await this.store.sbCompleteQueue(queue, lockToken);
    } catch {
      /* LabStore already logged + toasted the failure (and refreshed state). */
    }
  }

  protected async abandonQueueMessage(queue: string, msg: SbMessage): Promise<void> {
    const messages = this.store.state()?.serviceBus.queues.find((q) => q.name === queue)?.messages;
    const lockToken = this.currentLockToken(messages, msg.id);
    if (!lockToken) return;
    try {
      await this.store.sbAbandonQueue(queue, lockToken);
    } catch {
      /* LabStore already logged + toasted the failure (and refreshed state). */
    }
  }

  protected async completeSubMessage(topic: string, subscription: string, msg: SbMessage): Promise<void> {
    const messages = this.store
      .state()
      ?.serviceBus.topics.find((t) => t.name === topic)
      ?.subscriptions.find((s) => s.name === subscription)?.messages;
    const lockToken = this.currentLockToken(messages, msg.id);
    if (!lockToken) return;
    try {
      await this.store.sbCompleteTopicSubscription(topic, subscription, lockToken);
    } catch {
      /* LabStore already logged + toasted the failure (and refreshed state). */
    }
  }

  protected async abandonSubMessage(topic: string, subscription: string, msg: SbMessage): Promise<void> {
    const messages = this.store
      .state()
      ?.serviceBus.topics.find((t) => t.name === topic)
      ?.subscriptions.find((s) => s.name === subscription)?.messages;
    const lockToken = this.currentLockToken(messages, msg.id);
    if (!lockToken) return;
    try {
      await this.store.sbAbandonTopicSubscription(topic, subscription, lockToken);
    } catch {
      /* LabStore already logged + toasted the failure (and refreshed state). */
    }
  }

  /* -------------------------------------------------------------- event hubs */

  protected async createEventHub(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newHubName().trim();
    if (!name || this.store.busy()) return;
    const parsed = Number.parseInt(this.newHubPartitions().trim(), 10);
    try {
      await this.store.createEventHub(name, Number.isFinite(parsed) && parsed > 0 ? parsed : undefined);
      this.newHubName.set('');
      this.newHubPartitions.set('4');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async sendEvent(event: Event, hub: string): Promise<void> {
    event.preventDefault();
    const body = this.hubBodyFor(hub).trim();
    if (!body || this.store.busy()) return;
    const partitionKey = this.hubKeyFor(hub).trim();
    try {
      await this.store.ehSend(hub, body, partitionKey ? partitionKey : undefined);
      this.setText(this.hubBodies, hub, '');
      this.setText(this.hubKeys, hub, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async readEvents(hub: string): Promise<void> {
    const group = this.hubGroupFor(hub).trim() || '$Default';
    try {
      const events = await this.store.ehRead(hub, group);
      this.hubReadResults.update((map) => ({ ...map, [hub]: events }));
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /* --------------------------------------------------------------- key vault */

  protected async createKeyVault(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newVaultName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.createKeyVault(name);
      this.newVaultName.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async setVaultSecret(event: Event, vault: string): Promise<void> {
    event.preventDefault();
    const name = this.vaultSecretNameFor(vault).trim();
    const value = this.vaultSecretValueFor(vault);
    if (!name || !value.trim() || this.store.busy()) return;
    try {
      await this.store.kvSetSecret(vault, name, value);
      this.setText(this.vaultSecretValues, vault, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async showVaultSecret(event: Event, vault: string): Promise<void> {
    event.preventDefault();
    const name = this.vaultShowNameFor(vault).trim();
    if (!name || this.store.busy()) return;
    const principal = this.vaultShowPrincipalFor(vault).trim() || 'you';
    const result = await this.store.kvShowSecret(vault, name, principal);
    const display: KvShowDisplay =
      typeof result === 'string'
        ? { text: result, error: true }
        : {
            text: `${result.name}: ${result.value} · v${result.version} · ${result.enabled ? 'enabled' : 'disabled'}`,
            error: false,
          };
    this.vaultShowResults.update((map) => ({ ...map, [vault]: display }));
  }

  protected async grantVaultAccess(event: Event, vault: string): Promise<void> {
    event.preventDefault();
    const principal = this.vaultGrantPrincipalFor(vault).trim();
    const permissions = [...this.vaultGrantPermsFor(vault)];
    if (!principal || permissions.length === 0 || this.store.busy()) return;
    try {
      await this.store.kvGrant(vault, principal, permissions);
      this.setText(this.vaultGrantPrincipals, vault, '');
      this.vaultGrantPerms.update((map) => ({ ...map, [vault]: [] }));
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /* -------------------------------------------------------------- cosmos db */

  protected async createCosmosDb(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newCosmosDbName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.cosmosCreateDb(name);
      this.newCosmosDbName.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async createCosmosContainer(event: Event, db: string): Promise<void> {
    event.preventDefault();
    const name = this.cosmosContainerNameFor(db).trim();
    if (!name || this.store.busy()) return;
    const partitionKeyPath = this.cosmosContainerPkFor(db).trim();
    try {
      await this.store.cosmosCreateContainer(db, name, partitionKeyPath ? partitionKeyPath : undefined);
      this.setText(this.cosmosContainerNames, db, '');
      this.setText(this.cosmosContainerPkPaths, db, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async createCosmosItem(event: Event, db: string, container: string): Promise<void> {
    event.preventDefault();
    const key = this.cosmosKey(db, container);
    const id = this.cosmosItemIdFor(db, container).trim();
    if (!id || this.store.busy()) return;
    try {
      await this.store.cosmosCreateItem(
        db,
        container,
        id,
        this.cosmosItemPkFor(db, container),
        this.cosmosItemBodyFor(db, container),
        this.cosmosItemUpsertFor(db, container),
      );
      this.setText(this.cosmosItemIds, key, '');
      this.setText(this.cosmosItemPks, key, '');
      this.setText(this.cosmosItemBodies, key, '');
      this.cosmosItemUpserts.update((map) => ({ ...map, [key]: false }));
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async deleteCosmosItem(db: string, container: string, id: string, partitionKey: string): Promise<void> {
    try {
      await this.store.cosmosDeleteItem(db, container, id, partitionKey);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async runCosmosQuery(db: string, container: string): Promise<void> {
    const where = this.cosmosQueryWhereFor(db, container).trim();
    try {
      const items = await this.store.cosmosQuery(db, container, where ? where : undefined);
      this.cosmosQueryResults.update((map) => ({ ...map, [this.cosmosKey(db, container)]: items }));
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /* ----------------------------------------------------------- table storage */

  protected async createTable(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newTableName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.tableCreate(name);
      this.newTableName.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async upsertTableEntity(event: Event, table: string): Promise<void> {
    event.preventDefault();
    const partitionKey = this.tableUpsertPkFor(table).trim();
    const rowKey = this.tableUpsertRkFor(table).trim();
    if (!partitionKey || !rowKey || this.store.busy()) return;
    try {
      await this.store.tableUpsertEntity(
        table,
        partitionKey,
        rowKey,
        this.parseTableProps(this.tableUpsertPropsFor(table)),
        true,
      );
      this.setText(this.tableUpsertPks, table, '');
      this.setText(this.tableUpsertRks, table, '');
      this.setText(this.tableUpsertProps, table, '');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async deleteTableEntity(table: string, partitionKey: string, rowKey: string): Promise<void> {
    try {
      await this.store.tableDeleteEntity(table, partitionKey, rowKey);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /** Applies the partition-key filter client-side (state already holds every
   *  entity) — no API call; the table re-renders from the applied signal. */
  protected applyTableFilter(table: string): void {
    this.setText(this.tableAppliedFilters, table, this.tableFilterFor(table).trim());
  }

  /* ------------------------------------------------------ azure sql + redis */

  protected async createSqlDb(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newSqlDbName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.sqlCreateDb(name);
      this.newSqlDbName.set('');
      this.sqlExecDb.set(name);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async runSqlExec(event: Event): Promise<void> {
    event.preventDefault();
    const db = this.sqlExecDbEffective();
    const sql = this.sqlText().trim();
    if (!db || !sql || this.store.busy()) return;
    this.sqlError.set('');
    this.sqlResult.set(null);
    try {
      const res = await this.store.sqlExec(db, sql);
      this.sqlResult.set(res);
    } catch (err) {
      /* LabStore already logged + toasted the failure; also show it inline. */
      this.sqlResult.set(null);
      this.sqlError.set(err instanceof Error ? err.message : 'SQL execution failed.');
    }
  }

  protected async createRedisCache(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newRedisCacheName().trim();
    if (!name || this.store.busy()) return;
    try {
      await this.store.redisCreateCache(name);
      this.newRedisCacheName.set('');
      this.redisCacheSelection.set(name);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  /** Shared Redis runner: updates the result line + ~5-entry transcript.
   *  Returns true on success (HTTP result) so the form can clear its draft. */
  private async executeRedisCommand(cache: string, command: string): Promise<boolean> {
    const trimmed = command.trim();
    if (!trimmed || this.store.busy()) return false;
    try {
      const result = await this.store.redisExec(cache, trimmed);
      this.redisResult.set({ text: result, error: false });
      this.redisTranscript.update((lines) => [`${trimmed} → ${result}`, ...lines].slice(0, 5));
      this.redisFlushArmed.set(false);
      return true;
    } catch (err) {
      /* LabStore already logged + toasted the failure; also show it inline. */
      const message = err instanceof Error ? err.message : 'Redis command failed.';
      this.redisResult.set({ text: message, error: true });
      this.redisTranscript.update((lines) => [`${trimmed} → ${message}`, ...lines].slice(0, 5));
      this.redisFlushArmed.set(false);
      return false;
    }
  }

  protected async runRedisForm(event: Event): Promise<void> {
    event.preventDefault();
    const cache = this.selectedRedisCache()?.name;
    const command = this.redisCommand().trim();
    if (!cache || !command || this.store.busy()) return;
    /* FLUSHDB via the box follows the same two-step confirm as the chip. */
    if (/^FLUSHDB\b/i.test(command) && !this.redisFlushArmed()) {
      this.redisFlushArmed.set(true);
      this.redisResult.set({
        text: `FLUSHDB will delete all keys in '${cache}'. Confirm below to continue.`,
        error: false,
      });
      return;
    }
    const ok = await this.executeRedisCommand(cache, command);
    if (ok) this.redisCommand.set('');
  }

  protected async quickRedis(command: string): Promise<void> {
    const cache = this.selectedRedisCache()?.name;
    if (!cache || this.store.busy()) return;
    if (command === 'FLUSHDB') {
      this.redisFlushArmed.set(true);
      this.redisResult.set({
        text: `FLUSHDB will delete all keys in '${cache}'. Confirm below to continue.`,
        error: false,
      });
      return;
    }
    await this.executeRedisCommand(cache, command);
  }

  protected async confirmFlushRedis(cache: string): Promise<void> {
    if (this.store.busy()) return;
    this.redisFlushArmed.set(false);
    await this.executeRedisCommand(cache, 'FLUSHDB');
  }

  protected cancelFlushRedis(): void {
    this.redisFlushArmed.set(false);
  }

  protected async deleteRedisKey(cache: string, key: string): Promise<void> {
    if (this.store.busy()) return;
    await this.executeRedisCommand(cache, `DEL ${key}`);
  }
}
