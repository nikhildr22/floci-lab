import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
  WritableSignal,
} from '@angular/core';
import {
  ApiService,
  RealBlobContainerInfo,
  RealBlobInfo,
  RealCosmosContainerInfo,
  RealCosmosDbInfo,
  RealNamedInfo,
  RealQueryResponse,
  RealSbReceived,
  RealSbReceiveResponse,
  RealSbTopicInfo,
  RealStatus,
  RealTableEntityInfo,
} from '../../core/api.service';
import { LabStore } from '../../core/lab-store.service';
import { IconComponent } from '../icon/icon.component';

const DEFAULT_UI_URL = 'http://localhost:4500';

/**
 * REAL-mode panel: drives the real floci-az emulator (:4577) through the
 * /api/real bridge on :5080. The emulator is the source of truth — lists are
 * fetched on demand (Refresh buttons / after a create), never mirrored into
 * LabState. A 503 `{error}` from the bridge (sidecar/env not enabled) is
 * shown verbatim in that card's warn callout.
 */
@Component({
  selector: 'app-real-explorer',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="stack">
      <!-- ---------------------------------------------------------- status -->
      <section class="card pad" aria-label="Real emulator status">
        <div class="card-head">
          <span class="section-label"><app-icon name="cloud" /> Real emulator</span>
          <span class="badge accent mono">REAL · floci-az :4577</span>
          <span class="spacer"></span>
          <a
            class="btn primary small floci-link"
            [href]="flociUiUrl()"
            target="_blank"
            rel="noopener"
            title="Open the standard Floci UI dashboard"
          >
            Open Floci UI :4500 ↗
          </a>
          <button
            class="btn ghost small"
            type="button"
            [disabled]="statusLoading() || store.busy()"
            (click)="refreshStatus()"
          >
            <app-icon name="refresh" /> Status
          </button>
        </div>
        @if (statusError()) {
          <p class="callout warn small-callout" role="alert">
            <app-icon name="alert" /> <strong>floci-az unreachable.</strong>
            <span class="mono">{{ statusError() }}</span>
          </p>
          <p class="muted tiny hint-line">
            Start the emulator with <code class="mono">floci az start</code>, then Refresh.
          </p>
        } @else if (status(); as s) {
          <div class="row wrap-gap">
            <span class="badge mono" [class.good]="s.reachable" [class.bad]="!s.reachable">
              {{ s.reachable ? 'reachable' : 'unreachable' }}
            </span>
            @if (s.account) {
              <span class="badge accent mono">{{ s.account }}</span>
            }
            @if (s.endpoint) {
              <span class="badge mono" [title]="s.endpoint">{{ s.endpoint }}</span>
            }
            @if (s.version) {
              <span class="badge mono">version {{ s.version }}</span>
            }
            @if (s.azCli !== undefined && s.azCli !== null && s.azCli !== '') {
              <span class="badge mono" title="az CLI reported by the bridge">azCli: {{ azText(s.azCli) }}</span>
            }
          </div>
          @if (!s.reachable) {
            <p class="callout warn small-callout" role="alert">
              <app-icon name="alert" /> The bridge answered but floci-az is not reachable.
              Start it with <code class="mono">floci az start</code> (endpoint
              <span class="mono">{{ s.endpoint ?? 'http://localhost:4577' }}</span>), then Refresh.
            </p>
          }
        } @else {
          <p class="muted small">Checking floci-az status…</p>
        }
        <p class="muted tiny hint-line">
          Real resources live in the emulator, not in the simulator state — switching back to
          SIMULATOR restores the in-memory lab untouched.
        </p>
      </section>

      <!-- ------------------------------------------------------- functions -->
      <section class="card pad" aria-label="Real Functions">
        <div class="card-head">
          <span class="section-label"><app-icon name="rocket" /> Functions</span>
          <span class="badge accent mono">real deploy</span>
        </div>
        <div class="inline-form first-form">
          <label class="field grow">
            <span class="field-label">Function app name</span>
            <input class="input mono" type="text" placeholder="hello-lab" autocomplete="off"
              [value]="fnApp()" (input)="fnApp.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !fnApp().trim()" (click)="deployFunction()">
            <app-icon name="rocket" /> Deploy
          </button>
        </div>
        @if (fnSteps().length > 0) {
          <pre class="out mono" aria-label="Deploy steps">{{ fnSteps().join('\n') }}</pre>
        }
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Function</span>
            <input class="input mono" type="text" placeholder="HelloHttp" autocomplete="off"
              [value]="fnName()" (input)="fnName.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Invoke ?name=</span>
            <input class="input mono" type="text" placeholder="CI" autocomplete="off"
              [value]="fnInvokeName()" (input)="fnInvokeName.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !fnApp().trim() || !fnName().trim()" (click)="invokeFunction()">
            <app-icon name="play" /> Invoke test
          </button>
        </div>
        @if (fnErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ fnErr() }}</span></p>
        }
        @if (fnOut()) {
          <pre class="out mono">{{ fnOut() }}</pre>
        }
      </section>

      <!-- ------------------------------------------------------------ blob -->
      <section class="card pad" aria-label="Real Blob Storage">
        <div class="card-head">
          <span class="section-label"><app-icon name="package" /> Blob Storage</span>
          <span class="badge mono">{{ blobContainers().length }} container(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshBlobContainers()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (c of blobContainers(); track c.name) {
            <button type="button" class="badge mono pick" [title]="'Use container ' + c.name"
              (click)="blobTarget.set(c.name)">{{ c.name }}@if (c.lastModified) { <span class="muted">· {{ c.lastModified }}</span> }</button>
          } @empty {
            <span class="muted tiny">No containers loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New container name</span>
            <input class="input mono" type="text" placeholder="uploads" autocomplete="off"
              [value]="newBlobContainer()" (input)="newBlobContainer.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newBlobContainer().trim()" (click)="createBlobContainer()">
            <app-icon name="plus" /> Create container
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Container</span>
            <input class="input mono" type="text" placeholder="uploads" autocomplete="off"
              [value]="blobTarget()" (input)="blobTarget.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !blobTarget().trim()" (click)="refreshBlobs()">
            <app-icon name="list" /> List blobs
          </button>
          <button class="btn danger small" type="button" [disabled]="store.busy() || !blobTarget().trim()" (click)="deleteBlobContainer()">
            <app-icon name="trash" /> Delete container
          </button>
        </div>
        @if (blobs().length > 0) {
          <div class="rows" role="table" aria-label="Real blobs">
            @for (b of blobs(); track b.name) {
              <div class="rowline mono" role="row">
                <span class="trunc" [title]="b.name">{{ b.name }}</span>
                <span class="muted">{{ formatBytes(b.size ?? 0) }}</span>
                <span class="muted trunc" [title]="b.lastModified ?? ''">{{ b.lastModified ?? '' }}</span>
                <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="readBlob(b.name)">Read</button>
                <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="deleteBlob(b.name)">
                  <app-icon name="trash" />
                </button>
              </div>
            }
          </div>
        }
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Blob name</span>
            <input class="input mono" type="text" placeholder="hello.txt" autocomplete="off"
              [value]="blobName()" (input)="blobName.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Content</span>
            <textarea class="textarea mono" rows="2" placeholder="Blob content…"
              [value]="blobContent()" (input)="blobContent.set(val($event))"></textarea>
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !blobTarget().trim() || !blobName().trim()" (click)="uploadBlob()">
            <app-icon name="arrow" /> Upload
          </button>
        </div>
        @if (blobErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ blobErr() }}</span></p>
        }
        @if (blobOut()) {
          <pre class="out mono" aria-label="Blob result">{{ blobOut() }}</pre>
        }
      </section>

      <!-- ----------------------------------------------------------- table -->
      <section class="card pad" aria-label="Real Table Storage">
        <div class="card-head">
          <span class="section-label"><app-icon name="list" /> Table Storage</span>
          <span class="badge mono">{{ tables().length }} table(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshTables()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (t of tables(); track nameOf(t)) {
            <button type="button" class="badge mono pick" (click)="tableTarget.set(nameOf(t))">{{ nameOf(t) }}</button>
          } @empty {
            <span class="muted tiny">No tables loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New table name</span>
            <input class="input mono" type="text" placeholder="customers" autocomplete="off"
              [value]="newTableName()" (input)="newTableName.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newTableName().trim()" (click)="createTableReal()">
            <app-icon name="plus" /> Create table
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Table</span>
            <input class="input mono" type="text" placeholder="customers" autocomplete="off"
              [value]="tableTarget()" (input)="tableTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Partition key filter (?pk=, optional)</span>
            <input class="input mono" type="text" placeholder="customers" autocomplete="off"
              [value]="tableFilterPk()" (input)="tableFilterPk.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !tableTarget().trim()" (click)="refreshTableEntities()">
            <app-icon name="list" /> List entities
          </button>
        </div>
        @if (tableEntities().length > 0) {
          <div class="rows" role="table" aria-label="Real table entities">
            @for (e of tableEntities(); track e.partitionKey + '::' + e.rowKey) {
              <div class="rowline mono" role="row">
                <span class="trunc">{{ e.partitionKey }}</span>
                <span class="trunc">{{ e.rowKey }}</span>
                <span class="muted trunc" [title]="propsText(e)">{{ propsText(e) }}</span>
                <button class="btn ghost small" type="button" [disabled]="store.busy()"
                  (click)="deleteTableEntityReal(e.partitionKey, e.rowKey)"><app-icon name="trash" /></button>
              </div>
            }
          </div>
        }
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Partition key</span>
            <input class="input mono" type="text" placeholder="customers" autocomplete="off"
              [value]="tablePk()" (input)="tablePk.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Row key</span>
            <input class="input mono" type="text" placeholder="ada-1" autocomplete="off"
              [value]="tableRk()" (input)="tableRk.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Properties (name=value,… or JSON)</span>
            <input class="input mono" type="text" placeholder="name=Ada,city=London" autocomplete="off"
              [value]="tableProps()" (input)="tableProps.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !tableTarget().trim() || !tablePk().trim() || !tableRk().trim()" (click)="upsertTableEntityReal()">
            <app-icon name="plus" /> Upsert entity
          </button>
        </div>
        @if (tableErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ tableErr() }}</span></p>
        }
        @if (tableOut()) {
          <pre class="out mono">{{ tableOut() }}</pre>
        }
      </section>

      <!-- ----------------------------------------------------------- cosmos -->
      <section class="card pad" aria-label="Real Cosmos DB">
        <div class="card-head">
          <span class="section-label"><app-icon name="layers" /> Cosmos DB</span>
          <span class="badge mono">{{ cosDbs().length }} database(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshCosmosDbs()">
            <app-icon name="refresh" /> Refresh databases
          </button>
        </div>
        <div class="chips">
          @for (db of cosDbs(); track db.id) {
            <button type="button" class="badge mono pick" (click)="cosDbTarget.set(db.id)">{{ db.id }}</button>
          } @empty {
            <span class="muted tiny">No databases loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New database id</span>
            <input class="input mono" type="text" placeholder="catalog" autocomplete="off"
              [value]="newCosDb()" (input)="newCosDb.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newCosDb().trim()" (click)="createCosmosDbReal()">
            <app-icon name="plus" /> Create database
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Database</span>
            <input class="input mono" type="text" placeholder="catalog" autocomplete="off"
              [value]="cosDbTarget()" (input)="cosDbTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">New container id</span>
            <input class="input mono" type="text" placeholder="items" autocomplete="off"
              [value]="newCosContainer()" (input)="newCosContainer.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Partition key path (optional)</span>
            <input class="input mono" type="text" placeholder="/category" autocomplete="off"
              [value]="cosPkPath()" (input)="cosPkPath.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !cosDbTarget().trim() || !newCosContainer().trim()" (click)="createCosmosContainerReal()">
            <app-icon name="plus" /> Create container
          </button>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !cosDbTarget().trim()" (click)="refreshCosmosContainers()">
            <app-icon name="refresh" /> List containers
          </button>
        </div>
        <div class="chips">
          @for (c of cosContainers(); track c.id) {
            <button type="button" class="badge mono pick" (click)="cosContainerTarget.set(c.id)">{{ c.id }}@if (c.partitionKeyPath) { <span class="muted">· {{ c.partitionKeyPath }}</span> }</button>
          } @empty {
            <span class="muted tiny">No containers loaded — List containers for a database.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Container</span>
            <input class="input mono" type="text" placeholder="items" autocomplete="off"
              [value]="cosContainerTarget()" (input)="cosContainerTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Item id</span>
            <input class="input mono" type="text" placeholder="item-1" autocomplete="off"
              [value]="cosItemId()" (input)="cosItemId.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Partition key</span>
            <input class="input mono" type="text" placeholder="books" autocomplete="off"
              [value]="cosItemPk()" (input)="cosItemPk.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Body (JSON text)</span>
            <textarea class="textarea mono" rows="2" [value]="cosItemBody()" (input)="cosItemBody.set(val($event))"></textarea>
          </label>
          <label class="perm-check">
            <input type="checkbox" [checked]="cosUpsert()" (change)="cosUpsert.set(check($event))" />
            <span class="mono">upsert</span>
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !cosDbTarget().trim() || !cosContainerTarget().trim() || !cosItemId().trim()" (click)="createCosmosItemReal()">
            <app-icon name="plus" /> Create item
          </button>
          <button class="btn ghost small" type="button"
            [disabled]="store.busy() || !cosDbTarget().trim() || !cosContainerTarget().trim() || !cosItemId().trim()" (click)="getCosmosItemReal()">
            <app-icon name="search" /> Read
          </button>
          <button class="btn danger small" type="button"
            [disabled]="store.busy() || !cosDbTarget().trim() || !cosContainerTarget().trim() || !cosItemId().trim()" (click)="deleteCosmosItemReal()">
            <app-icon name="trash" /> Delete item
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Query SQL</span>
            <input class="input mono" type="text" placeholder="SELECT * FROM c" autocomplete="off"
              [value]="cosSql()" (input)="cosSql.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !cosDbTarget().trim() || !cosContainerTarget().trim()" (click)="queryCosmosReal()">
            <app-icon name="search" /> Query
          </button>
        </div>
        @if (cosErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ cosErr() }}</span></p>
        }
        @if (cosOut()) {
          <pre class="out mono">{{ cosOut() }}</pre>
        }
      </section>

      <!-- ----------------------------------------------------------- key vault -->
      <section class="card pad" aria-label="Real Key Vault">
        <div class="card-head">
          <span class="section-label"><app-icon name="lock" /> Key Vault</span>
          <span class="badge mono">{{ kvVaults().length }} vault(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshKvVaults()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (v of kvVaults(); track nameOf(v)) {
            <button type="button" class="badge mono pick" (click)="kvTarget.set(nameOf(v))">{{ nameOf(v) }}</button>
          } @empty {
            <span class="muted tiny">No vaults loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New vault name</span>
            <input class="input mono" type="text" placeholder="lab-kv" autocomplete="off"
              [value]="newKvVault()" (input)="newKvVault.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newKvVault().trim()" (click)="createKvVaultReal()">
            <app-icon name="plus" /> Create vault
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Vault</span>
            <input class="input mono" type="text" placeholder="lab-kv" autocomplete="off"
              [value]="kvTarget()" (input)="kvTarget.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !kvTarget().trim()" (click)="refreshKvSecrets()">
            <app-icon name="list" /> List secrets
          </button>
        </div>
        <div class="chips">
          @for (s of kvSecrets(); track nameOf(s)) {
            <button type="button" class="badge mono pick" (click)="kvSecretName.set(nameOf(s))">{{ nameOf(s) }}</button>
          } @empty {
            <span class="muted tiny">No secrets loaded — List secrets for a vault.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Secret name</span>
            <input class="input mono" type="text" placeholder="api-key" autocomplete="off"
              [value]="kvSecretName()" (input)="kvSecretName.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Value (set only)</span>
            <input class="input mono" type="text" placeholder="s3cr3t" autocomplete="off"
              [value]="kvSecretValue()" (input)="kvSecretValue.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !kvTarget().trim() || !kvSecretName().trim() || !kvSecretValue().trim()" (click)="setKvSecretReal()">
            <app-icon name="key" /> Set secret
          </button>
          <button class="btn ghost small" type="button"
            [disabled]="store.busy() || !kvTarget().trim() || !kvSecretName().trim()" (click)="showKvSecretReal()">
            <app-icon name="lock" /> Show secret
          </button>
        </div>
        @if (kvErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ kvErr() }}</span></p>
        }
        @if (kvOut()) {
          <pre class="out mono">{{ kvOut() }}</pre>
        }
      </section>

      <!-- -------------------------------------------------------- postgres -->
      <section class="card pad" aria-label="Real PostgreSQL">
        <div class="card-head">
          <span class="section-label"><app-icon name="layers" /> PostgreSQL</span>
          <span class="badge mono">{{ pgServers().length }} server(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshPgServers()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (s of pgServers(); track nameOf(s)) {
            <button type="button" class="badge mono pick" (click)="pgTarget.set(nameOf(s))">{{ nameOf(s) }}</button>
          } @empty {
            <span class="muted tiny">No servers loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Server name</span>
            <input class="input mono" type="text" placeholder="pg-floci-lab" autocomplete="off"
              [value]="pgNewName()" (input)="pgNewName.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Admin user</span>
            <input class="input mono" type="text" placeholder="flociadmin" autocomplete="off"
              [value]="pgUser()" (input)="pgUser.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Admin password</span>
            <input class="input mono" type="password" placeholder="••••••••••" autocomplete="new-password"
              [value]="pgPass()" (input)="pgPass.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Version (optional)</span>
            <input class="input mono" type="text" placeholder="16" autocomplete="off"
              [value]="pgVersion()" (input)="pgVersion.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !pgNewName().trim() || !pgUser().trim() || !pgPass().trim()" (click)="createPgServer()">
            <app-icon name="plus" /> Create server
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Server</span>
            <input class="input mono" type="text" placeholder="pg-floci-lab" autocomplete="off"
              [value]="pgTarget()" (input)="pgTarget.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !pgTarget().trim()" (click)="connectPg()">
            <app-icon name="cloud" /> Connect info
          </button>
          <label class="field grow">
            <span class="field-label">Database (optional)</span>
            <input class="input mono" type="text" placeholder="postgres" autocomplete="off"
              [value]="pgDb()" (input)="pgDb.set(val($event))" />
          </label>
        </div>
        <label class="field sql-field">
          <span class="field-label">SQL</span>
          <textarea class="textarea mono" rows="3" [value]="pgSql()" (input)="pgSql.set(val($event))"></textarea>
        </label>
        <div class="row wrap-gap act-row">
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !pgTarget().trim() || !pgSql().trim()" (click)="queryPg()">
            <app-icon name="play" /> Run query
          </button>
        </div>
        @if (pgErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ pgErr() }}</span></p>
        }
        @if (pgOut()) {
          <pre class="out mono">{{ pgOut() }}</pre>
        }
      </section>

      <!-- ------------------------------------------------------------ mysql -->
      <section class="card pad" aria-label="Real MySQL">
        <div class="card-head">
          <span class="section-label"><app-icon name="layers" /> MySQL</span>
          <span class="badge mono">{{ myServers().length }} server(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshMyServers()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (s of myServers(); track nameOf(s)) {
            <button type="button" class="badge mono pick" (click)="myTarget.set(nameOf(s))">{{ nameOf(s) }}</button>
          } @empty {
            <span class="muted tiny">No servers loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Server name</span>
            <input class="input mono" type="text" placeholder="mysql-floci-lab" autocomplete="off"
              [value]="myNewName()" (input)="myNewName.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Admin user</span>
            <input class="input mono" type="text" placeholder="flociadmin" autocomplete="off"
              [value]="myUser()" (input)="myUser.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Admin password</span>
            <input class="input mono" type="password" placeholder="••••••••••" autocomplete="new-password"
              [value]="myPass()" (input)="myPass.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Version (optional)</span>
            <input class="input mono" type="text" placeholder="8.0" autocomplete="off"
              [value]="myVersion()" (input)="myVersion.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !myNewName().trim() || !myUser().trim() || !myPass().trim()" (click)="createMyServer()">
            <app-icon name="plus" /> Create server
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Server</span>
            <input class="input mono" type="text" placeholder="mysql-floci-lab" autocomplete="off"
              [value]="myTarget()" (input)="myTarget.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !myTarget().trim()" (click)="connectMy()">
            <app-icon name="cloud" /> Connect info
          </button>
          <label class="field grow">
            <span class="field-label">Database (optional)</span>
            <input class="input mono" type="text" placeholder="mysql" autocomplete="off"
              [value]="myDb()" (input)="myDb.set(val($event))" />
          </label>
        </div>
        <label class="field sql-field">
          <span class="field-label">SQL</span>
          <textarea class="textarea mono" rows="3" [value]="mySql()" (input)="mySql.set(val($event))"></textarea>
        </label>
        <div class="row wrap-gap act-row">
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !myTarget().trim() || !mySql().trim()" (click)="queryMy()">
            <app-icon name="play" /> Run query
          </button>
        </div>
        @if (myErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ myErr() }}</span></p>
        }
        @if (myOut()) {
          <pre class="out mono">{{ myOut() }}</pre>
        }
      </section>

      <!-- --------------------------------------------------------- azure sql -->
      <section class="card pad" aria-label="Real Azure SQL">
        <div class="card-head">
          <span class="section-label"><app-icon name="terminal" /> Azure SQL</span>
          <span class="badge mono">{{ sqlServers().length }} server(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshSqlServers()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (s of sqlServers(); track nameOf(s)) {
            <button type="button" class="badge mono pick" (click)="sqlTarget.set(nameOf(s))">{{ nameOf(s) }}</button>
          } @empty {
            <span class="muted tiny">No servers loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Server name</span>
            <input class="input mono" type="text" placeholder="sql-floci-lab" autocomplete="off"
              [value]="sqlNewName()" (input)="sqlNewName.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Admin user</span>
            <input class="input mono" type="text" placeholder="flociadmin" autocomplete="off"
              [value]="sqlUser()" (input)="sqlUser.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Admin password</span>
            <input class="input mono" type="password" placeholder="••••••••••" autocomplete="new-password"
              [value]="sqlPass()" (input)="sqlPass.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !sqlNewName().trim() || !sqlUser().trim() || !sqlPass().trim()" (click)="createSqlServerReal()">
            <app-icon name="plus" /> Create server
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Server</span>
            <input class="input mono" type="text" placeholder="sql-floci-lab" autocomplete="off"
              [value]="sqlTarget()" (input)="sqlTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">New database name</span>
            <input class="input mono" type="text" placeholder="shop" autocomplete="off"
              [value]="sqlNewDb()" (input)="sqlNewDb.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !sqlTarget().trim() || !sqlNewDb().trim()" (click)="createSqlDatabaseReal()">
            <app-icon name="plus" /> Create database
          </button>
          <label class="field grow">
            <span class="field-label">Database (query)</span>
            <input class="input mono" type="text" placeholder="shop" autocomplete="off"
              [value]="sqlDb()" (input)="sqlDb.set(val($event))" />
          </label>
        </div>
        <label class="field sql-field">
          <span class="field-label">SQL</span>
          <textarea class="textarea mono" rows="3" [value]="sqlQueryText()" (input)="sqlQueryText.set(val($event))"></textarea>
        </label>
        <div class="row wrap-gap act-row">
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !sqlTarget().trim() || !sqlDb().trim() || !sqlQueryText().trim()" (click)="querySqlReal()">
            <app-icon name="play" /> Run query
          </button>
        </div>
        @if (sqlErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ sqlErr() }}</span></p>
        }
        @if (sqlOut()) {
          <pre class="out mono">{{ sqlOut() }}</pre>
        }
      </section>

      <!-- ------------------------------------------------------------ redis -->
      <section class="card pad" aria-label="Real Redis">
        <div class="card-head">
          <span class="section-label"><app-icon name="key" /> Redis</span>
          <span class="badge mono">{{ redisCaches().length }} cache(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshRedisCaches()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (c of redisCaches(); track nameOf(c)) {
            <button type="button" class="badge mono pick" (click)="redisTarget.set(nameOf(c))">{{ nameOf(c) }}</button>
          } @empty {
            <span class="muted tiny">No caches loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New cache name</span>
            <input class="input mono" type="text" placeholder="session-cache" autocomplete="off"
              [value]="newRedisCache()" (input)="newRedisCache.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newRedisCache().trim()" (click)="createRedisCacheReal()">
            <app-icon name="plus" /> Create cache
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Cache</span>
            <input class="input mono" type="text" placeholder="session-cache" autocomplete="off"
              [value]="redisTarget()" (input)="redisTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Command</span>
            <input class="input mono" type="text" placeholder="SET k v EX 60" autocomplete="off"
              [value]="redisCommand()" (input)="redisCommand.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !redisTarget().trim() || !redisCommand().trim()" (click)="execRedis()">
            <app-icon name="play" /> Run
          </button>
        </div>
        @if (redisErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ redisErr() }}</span></p>
        }
        @if (redisOut()) {
          <pre class="out mono">{{ redisOut() }}</pre>
        }
      </section>

      <!-- ------------------------------------------------------ service bus -->
      <section class="card pad" aria-label="Real Service Bus">
        <div class="card-head">
          <span class="section-label"><app-icon name="layers" /> Service Bus</span>
          <span class="badge mono">{{ sbQueues().length }} queue(s)</span>
          <span class="badge mono">{{ sbTopics().length }} topic(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshSbQueues()">
            <app-icon name="refresh" /> Queues
          </button>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshSbTopics()">
            <app-icon name="refresh" /> Topics
          </button>
        </div>
        <div class="chips">
          @for (q of sbQueues(); track nameOf(q)) {
            <button type="button" class="badge mono pick" (click)="sbQueueTarget.set(nameOf(q))">{{ nameOf(q) }}</button>
          } @empty {
            <span class="muted tiny">No queues loaded — Queues refresh.</span>
          }
        </div>
        <div class="chips">
          @for (t of sbTopics(); track nameOf(t)) {
            <button type="button" class="badge mono pick" (click)="sbTopicTarget.set(nameOf(t))">{{ nameOf(t) }}</button>
            @for (sub of t.subscriptions ?? []; track $index) {
              <button type="button" class="badge mono pick"
                (click)="sbTopicTarget.set(nameOf(t)); sbSubName.set(subName(sub))">{{ nameOf(t) }}/{{ subName(sub) }}</button>
            }
          } @empty {
            <span class="muted tiny">No topics loaded — Topics refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New queue name</span>
            <input class="input mono" type="text" placeholder="jobs" autocomplete="off"
              [value]="newSbQueue()" (input)="newSbQueue.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newSbQueue().trim()" (click)="createSbQueueReal()">
            <app-icon name="plus" /> Create queue
          </button>
          <label class="field grow">
            <span class="field-label">New topic name</span>
            <input class="input mono" type="text" placeholder="orders" autocomplete="off"
              [value]="newSbTopic()" (input)="newSbTopic.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !newSbTopic().trim()" (click)="createSbTopicReal()">
            <app-icon name="plus" /> Create topic
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Queue</span>
            <input class="input mono" type="text" placeholder="jobs" autocomplete="off"
              [value]="sbQueueTarget()" (input)="sbQueueTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Queue message body</span>
            <input class="input mono" type="text" placeholder="Hello queue" autocomplete="off"
              [value]="sbQueueBody()" (input)="sbQueueBody.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !sbQueueTarget().trim() || !sbQueueBody().trim()" (click)="sendSbQueue()">
            <app-icon name="arrow" /> Send
          </button>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !sbQueueTarget().trim()" (click)="peekSbQueue()">
            <app-icon name="search" /> Peek
          </button>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !sbQueueTarget().trim()" (click)="receiveSbQueue()">
            <app-icon name="refresh" /> Receive
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Topic</span>
            <input class="input mono" type="text" placeholder="orders" autocomplete="off"
              [value]="sbTopicTarget()" (input)="sbTopicTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Topic message body</span>
            <input class="input mono" type="text" placeholder="Order placed" autocomplete="off"
              [value]="sbTopicBody()" (input)="sbTopicBody.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !sbTopicTarget().trim() || !sbTopicBody().trim()" (click)="sendSbTopic()">
            <app-icon name="arrow" /> Send to topic
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Subscription (on the topic above)</span>
            <input class="input mono" type="text" placeholder="billing" autocomplete="off"
              [value]="sbSubName()" (input)="sbSubName.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button"
            [disabled]="store.busy() || !sbTopicTarget().trim() || !sbSubName().trim()" (click)="peekSbSubscription()">
            <app-icon name="search" /> Peek sub
          </button>
          <button class="btn ghost small" type="button"
            [disabled]="store.busy() || !sbTopicTarget().trim() || !sbSubName().trim()" (click)="receiveSbSubscription()">
            <app-icon name="refresh" /> Receive sub
          </button>
        </div>
        <p class="muted tiny hint-line">
          SB data plane needs the (unmocked) broker sidecar — a 503 naming the env var to set is
          the honest answer when it is down, never a fake success.
        </p>
        @if (sbReceived(); as msg) {
          <div class="received" aria-label="Received Service Bus message">
            <span class="mono trunc" [title]="msg.body ?? ''">{{ msg.body ?? '(empty body)' }}</span>
            <span class="badge mono" [title]="msg.lockToken ?? ''">lock {{ msg.lockToken ?? '—' }}</span>
            @if (msg.deliveryCount !== undefined) {
              <span class="badge mono">delivery {{ msg.deliveryCount }}</span>
            }
            <span class="spacer"></span>
            <button class="btn small" type="button" [disabled]="store.busy() || !msg.lockToken" (click)="completeSbReceived()">
              <app-icon name="check" /> Complete
            </button>
            <button class="btn ghost small" type="button" [disabled]="store.busy() || !msg.lockToken" (click)="abandonSbReceived()">
              <app-icon name="x" /> Abandon
            </button>
          </div>
        }
        @if (sbErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ sbErr() }}</span></p>
        }
        @if (sbOut()) {
          <pre class="out mono">{{ sbOut() }}</pre>
        }
      </section>

      <!-- ------------------------------------------------------ event hubs -->
      <section class="card pad" aria-label="Real Event Hubs">
        <div class="card-head">
          <span class="section-label"><app-icon name="layers" /> Event Hubs</span>
          <span class="badge mono">{{ ehHubs().length }} hub(s)</span>
          <span class="spacer"></span>
          <button class="btn ghost small" type="button" [disabled]="store.busy()" (click)="refreshEhHubs()">
            <app-icon name="refresh" /> Refresh
          </button>
        </div>
        <div class="chips">
          @for (h of ehHubs(); track nameOf(h)) {
            <button type="button" class="badge mono pick" (click)="ehTarget.set(nameOf(h))">{{ nameOf(h) }}</button>
          } @empty {
            <span class="muted tiny">No hubs loaded — Refresh.</span>
          }
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">New hub name</span>
            <input class="input mono" type="text" placeholder="telemetry" autocomplete="off"
              [value]="newEhHub()" (input)="newEhHub.set(val($event))" />
          </label>
          <button class="btn primary small" type="button"
            [disabled]="store.busy() || !newEhHub().trim()" (click)="createEhHubReal()">
            <app-icon name="plus" /> Create hub
          </button>
        </div>
        <div class="inline-form">
          <label class="field grow">
            <span class="field-label">Hub</span>
            <input class="input mono" type="text" placeholder="telemetry" autocomplete="off"
              [value]="ehTarget()" (input)="ehTarget.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Event body</span>
            <input class="input mono" type="text" placeholder="sensor reading" autocomplete="off"
              [value]="ehBody()" (input)="ehBody.set(val($event))" />
          </label>
          <label class="field grow">
            <span class="field-label">Partition key (optional)</span>
            <input class="input mono" type="text" placeholder="device-42" autocomplete="off"
              [value]="ehPk()" (input)="ehPk.set(val($event))" />
          </label>
          <button class="btn small" type="button"
            [disabled]="store.busy() || !ehTarget().trim() || !ehBody().trim()" (click)="sendEh()">
            <app-icon name="arrow" /> Send
          </button>
          <label class="field count-field">
            <span class="field-label">Read count</span>
            <input class="input mono" type="number" min="1" step="1" autocomplete="off"
              [value]="ehCount()" (input)="ehCount.set(val($event))" />
          </label>
          <button class="btn ghost small" type="button" [disabled]="store.busy() || !ehTarget().trim()" (click)="readEh()">
            <app-icon name="refresh" /> Read
          </button>
        </div>
        @if (ehErr()) {
          <p class="callout warn small-callout" role="alert"><app-icon name="alert" /> <span class="mono">{{ ehErr() }}</span></p>
        }
        @if (ehOut()) {
          <pre class="out mono">{{ ehOut() }}</pre>
        }
      </section>
    </div>
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .pad { padding: 14px; }
      .card-head { display: flex; align-items: center; gap: 9px; margin-bottom: 11px; flex-wrap: wrap; }
      .card-head .section-label { display: inline-flex; align-items: center; gap: 6px; }
      .floci-link { text-decoration: none; }
      .wrap-gap { gap: 7px; }
      .inline-form { display: flex; align-items: flex-end; gap: 9px; flex-wrap: wrap; margin-top: 10px; }
      .inline-form .grow { flex: 1 1 160px; }
      .first-form { margin-top: 0; }
      .count-field { flex: 0 0 92px; }
      .hint-line { margin: 6px 0 0; }
      .small-callout { margin-top: 10px; }
      .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; align-items: center; }
      .pick { cursor: pointer; font-family: var(--font-mono); }
      .pick:hover { border-color: var(--accent-line); color: var(--accent); }
      .rows { border: 1px solid var(--line); border-radius: var(--radius-sm); overflow: hidden; margin-top: 10px; }
      .rowline {
        display: flex; align-items: center; gap: 9px; padding: 6px 10px;
        font-size: 12px; min-width: 0; flex-wrap: wrap;
      }
      .rowline + .rowline { border-top: 1px solid var(--line); }
      .trunc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .received {
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px;
        padding: 7px 10px; border: 1px solid var(--accent-line); background: var(--accent-soft);
        border-radius: var(--radius-sm); font-size: 12px; min-width: 0;
      }
      .out {
        margin: 10px 0 0; padding: 9px 11px; border: 1px solid var(--line);
        border-radius: var(--radius-sm); background: rgba(4, 9, 15, 0.5);
        font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere;
        max-height: 280px; overflow: auto; color: var(--text-soft);
      }
      .sql-field { display: flex; flex-direction: column; gap: 5px; margin-top: 10px; }
      .act-row { margin-top: 10px; }
      .perm-check { display: inline-flex; gap: 5px; align-items: center; font-size: 12px; color: var(--text-soft); cursor: pointer; padding-bottom: 8px; }
      @media (max-width: 620px) {
        .inline-form .grow { flex-basis: 130px; }
      }
    `,
  ],
})
export class RealExplorerComponent implements OnInit {
  protected readonly store = inject(LabStore);
  private readonly api = inject(ApiService);

  /* status (kept in the component: goes straight to the bridge, no busy/toast) */
  protected readonly status = signal<RealStatus | null>(null);
  protected readonly statusError = signal('');
  protected readonly statusLoading = signal(false);
  protected readonly flociUiUrl = computed(() => this.status()?.uiUrl || DEFAULT_UI_URL);

  /* functions */
  protected readonly fnApp = signal('hello-lab');
  protected readonly fnName = signal('HelloHttp');
  protected readonly fnInvokeName = signal('CI');
  protected readonly fnSteps = signal<string[]>([]);
  protected readonly fnOut = signal('');
  protected readonly fnErr = signal('');

  /* blob */
  protected readonly blobContainers = signal<RealBlobContainerInfo[]>([]);
  protected readonly blobs = signal<RealBlobInfo[]>([]);
  protected readonly newBlobContainer = signal('');
  protected readonly blobTarget = signal('');
  protected readonly blobName = signal('');
  protected readonly blobContent = signal('hello from REAL mode');
  protected readonly blobOut = signal('');
  protected readonly blobErr = signal('');

  /* table */
  protected readonly tables = signal<RealNamedInfo[]>([]);
  protected readonly tableEntities = signal<RealTableEntityInfo[]>([]);
  protected readonly newTableName = signal('');
  protected readonly tableTarget = signal('');
  protected readonly tablePk = signal('');
  protected readonly tableRk = signal('');
  protected readonly tableProps = signal('name=Ada,city=London');
  protected readonly tableFilterPk = signal('');
  protected readonly tableOut = signal('');
  protected readonly tableErr = signal('');

  /* cosmos */
  protected readonly cosDbs = signal<RealCosmosDbInfo[]>([]);
  protected readonly cosContainers = signal<RealCosmosContainerInfo[]>([]);
  protected readonly newCosDb = signal('');
  protected readonly cosDbTarget = signal('');
  protected readonly newCosContainer = signal('');
  protected readonly cosPkPath = signal('/category');
  protected readonly cosContainerTarget = signal('');
  protected readonly cosItemId = signal('');
  protected readonly cosItemPk = signal('');
  protected readonly cosItemBody = signal('{"category":"books","title":"Floci in REAL mode"}');
  protected readonly cosUpsert = signal(false);
  protected readonly cosSql = signal('SELECT * FROM c');
  protected readonly cosOut = signal('');
  protected readonly cosErr = signal('');

  /* key vault */
  protected readonly kvVaults = signal<RealNamedInfo[]>([]);
  protected readonly kvSecrets = signal<RealNamedInfo[]>([]);
  protected readonly newKvVault = signal('');
  protected readonly kvTarget = signal('');
  protected readonly kvSecretName = signal('');
  protected readonly kvSecretValue = signal('');
  protected readonly kvOut = signal('');
  protected readonly kvErr = signal('');

  /* postgres */
  protected readonly pgServers = signal<RealNamedInfo[]>([]);
  protected readonly pgNewName = signal('');
  protected readonly pgUser = signal('');
  protected readonly pgPass = signal('');
  protected readonly pgVersion = signal('');
  protected readonly pgTarget = signal('');
  protected readonly pgDb = signal('');
  protected readonly pgSql = signal('SELECT version();');
  protected readonly pgOut = signal('');
  protected readonly pgErr = signal('');

  /* mysql */
  protected readonly myServers = signal<RealNamedInfo[]>([]);
  protected readonly myNewName = signal('');
  protected readonly myUser = signal('');
  protected readonly myPass = signal('');
  protected readonly myVersion = signal('');
  protected readonly myTarget = signal('');
  protected readonly myDb = signal('');
  protected readonly mySql = signal('SELECT version();');
  protected readonly myOut = signal('');
  protected readonly myErr = signal('');

  /* azure sql */
  protected readonly sqlServers = signal<RealNamedInfo[]>([]);
  protected readonly sqlNewName = signal('');
  protected readonly sqlUser = signal('');
  protected readonly sqlPass = signal('');
  protected readonly sqlTarget = signal('');
  protected readonly sqlNewDb = signal('');
  protected readonly sqlDb = signal('');
  protected readonly sqlQueryText = signal('SELECT 1;');
  protected readonly sqlOut = signal('');
  protected readonly sqlErr = signal('');

  /* redis */
  protected readonly redisCaches = signal<RealNamedInfo[]>([]);
  protected readonly newRedisCache = signal('');
  protected readonly redisTarget = signal('');
  protected readonly redisCommand = signal('PING');
  protected readonly redisOut = signal('');
  protected readonly redisErr = signal('');

  /* service bus */
  protected readonly sbQueues = signal<RealNamedInfo[]>([]);
  protected readonly sbTopics = signal<RealSbTopicInfo[]>([]);
  protected readonly newSbQueue = signal('');
  protected readonly sbQueueTarget = signal('');
  protected readonly sbQueueBody = signal('Hello queue (REAL)');
  protected readonly newSbTopic = signal('');
  protected readonly sbTopicTarget = signal('');
  protected readonly sbTopicBody = signal('Hello topic (REAL)');
  protected readonly sbSubName = signal('');
  protected readonly sbReceived = signal<RealSbReceived | null>(null);
  protected readonly sbOut = signal('');
  protected readonly sbErr = signal('');
  private sbReceivedKind: 'queue' | 'subscription' = 'queue';
  private sbReceivedQueue = '';
  private sbReceivedTopic = '';
  private sbReceivedSub = '';

  /* event hubs */
  protected readonly ehHubs = signal<RealNamedInfo[]>([]);
  protected readonly newEhHub = signal('');
  protected readonly ehTarget = signal('');
  protected readonly ehBody = signal('sensor reading (REAL)');
  protected readonly ehPk = signal('');
  protected readonly ehCount = signal('10');
  protected readonly ehOut = signal('');
  protected readonly ehErr = signal('');

  ngOnInit(): void {
    void this.refreshStatus();
  }

  /* -------------------------------------------------------------- helpers */

  protected val(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }

  protected check(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected nameOf(item: unknown): string {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      if (typeof rec['name'] === 'string' && rec['name']) return rec['name'];
      if (typeof rec['id'] === 'string') return rec['id'];
    }
    return '';
  }

  protected azText(value: unknown): string {
    if (typeof value === 'string' || typeof value === 'boolean') return String(value);
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return String(value);
    }
  }

  protected subName(sub: RealNamedInfo | string): string {
    return typeof sub === 'string' ? sub : (sub.name ?? sub.id ?? '');
  }

  protected formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  protected propsText(entity: RealTableEntityInfo): string {
    return Object.entries(entity.properties ?? {})
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v : this.textOf(v)}`)
      .join(', ');
  }

  private textOf(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      return String(value);
    }
  }

  private queryText(res: RealQueryResponse): string {
    if (typeof res.raw === 'string' && res.raw.trim() !== '') return res.raw;
    if (res.raw !== undefined && res.raw !== null) return this.textOf(res.raw);
    return this.textOf(res);
  }

  private parseProps(text: string): Record<string, unknown> {
    const trimmed = text.trim();
    if (!trimmed) return {};
    if (trimmed.startsWith('{')) {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      throw new Error('Properties JSON must be an object, e.g. {"name":"Ada"}.');
    }
    const properties: Record<string, unknown> = {};
    for (const pair of trimmed.split(',')) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      properties[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
    return properties;
  }

  private parseCount(text: string): number | undefined {
    const n = Number.parseInt(text.trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }

  private unwrapReceived(res: RealSbReceiveResponse): RealSbReceived | null {
    if (!res) return null;
    const rec = res as unknown as Record<string, unknown>;
    const msg = rec['message'];
    if (msg && typeof msg === 'object') return msg as RealSbReceived;
    if (msg === null && 'message' in rec) return null;
    return res as RealSbReceived;
  }

  /** Run one card action: success text lands in `out`, the server's message
   *  verbatim in `err` (a 503 naming a missing env/sidecar is informative). */
  private async attempt(
    err: WritableSignal<string>,
    out: WritableSignal<string>,
    fn: () => Promise<string>,
  ): Promise<void> {
    err.set('');
    try {
      out.set(await fn());
    } catch (e) {
      err.set(e instanceof Error ? e.message : 'Request failed.');
    }
  }

  private requireTarget(value: string, label: string): string {
    const trimmed = value.trim();
    if (!trimmed) throw new Error(`Pick a ${label} first (click a chip above or type its name).`);
    return trimmed;
  }

  /** Best-effort list reload after a mutation: a refresh failure must not
   *  mask the successful create/send it follows. */
  private async reloadQuietly(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch {
      /* The action itself already succeeded; the list just stays stale. */
    }
  }

  /* --------------------------------------------------------------- status */

  protected async refreshStatus(): Promise<void> {
    this.statusLoading.set(true);
    this.statusError.set('');
    try {
      this.status.set(await this.api.realStatus());
    } catch (e) {
      this.status.set(null);
      this.statusError.set(e instanceof Error ? e.message : 'Cannot reach the bridge on :5080.');
    } finally {
      this.statusLoading.set(false);
    }
  }

  /* ------------------------------------------------------------ functions */

  protected async deployFunction(): Promise<void> {
    const app = this.fnApp().trim();
    await this.attempt(this.fnErr, this.fnOut, async () => {
      const steps = await this.store.realDeployFunction(app);
      this.fnSteps.set(steps);
      return `Deployed '${app}' (${steps.length} step(s)).`;
    });
  }

  protected async invokeFunction(): Promise<void> {
    const app = this.fnApp().trim();
    const fn = this.fnName().trim();
    const name = this.fnInvokeName().trim();
    await this.attempt(this.fnErr, this.fnOut, async () => {
      const res = await this.store.realInvokeFunction(app, fn, name ? name : undefined);
      return `HTTP ${res.status}\n${res.body}`;
    });
  }

  /* ----------------------------------------------------------------- blob */

  private async loadBlobContainers(): Promise<void> {
    const res = await this.store.realBlobContainers();
    this.blobContainers.set(res.containers ?? []);
  }

  private async loadBlobs(): Promise<void> {
    const container = this.requireTarget(this.blobTarget(), 'container');
    const res = await this.store.realListBlobs(container);
    this.blobs.set(res.blobs ?? []);
  }

  protected async refreshBlobContainers(): Promise<void> {
    await this.attempt(this.blobErr, this.blobOut, async () => {
      await this.loadBlobContainers();
      return `${this.blobContainers().length} container(s) loaded.`;
    });
  }

  protected async createBlobContainer(): Promise<void> {
    const name = this.newBlobContainer().trim();
    await this.attempt(this.blobErr, this.blobOut, async () => {
      await this.store.realCreateContainer(name);
      this.blobTarget.set(name);
      await this.reloadQuietly(() => this.loadBlobContainers());
      return `Created container '${name}'.`;
    });
  }

  protected async refreshBlobs(): Promise<void> {
    await this.attempt(this.blobErr, this.blobOut, async () => {
      await this.loadBlobs();
      return `${this.blobs().length} blob(s) in '${this.blobTarget().trim()}'.`;
    });
  }

  protected async uploadBlob(): Promise<void> {
    const container = this.requireTarget(this.blobTarget(), 'container');
    const name = this.blobName().trim();
    await this.attempt(this.blobErr, this.blobOut, async () => {
      await this.store.realUploadBlob(container, name, this.blobContent());
      await this.reloadQuietly(() => this.loadBlobs());
      return `Uploaded '${name}' to container '${container}'.`;
    });
  }

  protected async readBlob(blob: string): Promise<void> {
    const container = this.requireTarget(this.blobTarget(), 'container');
    await this.attempt(this.blobErr, this.blobOut, async () => {
      const res = await this.store.realReadBlob(container, blob);
      return res.content ?? this.textOf(res);
    });
  }

  protected async deleteBlob(blob: string): Promise<void> {
    const container = this.requireTarget(this.blobTarget(), 'container');
    await this.attempt(this.blobErr, this.blobOut, async () => {
      await this.store.realDeleteBlob(container, blob);
      await this.reloadQuietly(() => this.loadBlobs());
      return `Deleted blob '${blob}' from container '${container}'.`;
    });
  }

  protected async deleteBlobContainer(): Promise<void> {
    const container = this.requireTarget(this.blobTarget(), 'container');
    await this.attempt(this.blobErr, this.blobOut, async () => {
      await this.store.realDeleteContainer(container);
      this.blobs.set([]);
      await this.reloadQuietly(() => this.loadBlobContainers());
      return `Deleted container '${container}'.`;
    });
  }

  /* ---------------------------------------------------------------- table */

  private async loadTables(): Promise<void> {
    const res = await this.store.realListTables();
    this.tables.set(res.tables ?? []);
  }

  private async loadTableEntities(): Promise<void> {
    const table = this.requireTarget(this.tableTarget(), 'table');
    const pk = this.tableFilterPk().trim();
    const res = await this.store.realListTableEntities(table, pk ? pk : undefined);
    this.tableEntities.set(res.entities ?? []);
  }

  protected async refreshTables(): Promise<void> {
    await this.attempt(this.tableErr, this.tableOut, async () => {
      await this.loadTables();
      return `${this.tables().length} table(s) loaded.`;
    });
  }

  protected async createTableReal(): Promise<void> {
    const name = this.newTableName().trim();
    await this.attempt(this.tableErr, this.tableOut, async () => {
      await this.store.realCreateTable(name);
      this.tableTarget.set(name);
      await this.reloadQuietly(() => this.loadTables());
      return `Created table '${name}'.`;
    });
  }

  protected async refreshTableEntities(): Promise<void> {
    await this.attempt(this.tableErr, this.tableOut, async () => {
      await this.loadTableEntities();
      return `${this.tableEntities().length} entit${this.tableEntities().length === 1 ? 'y' : 'ies'} in '${this.tableTarget().trim()}'.`;
    });
  }

  protected async upsertTableEntityReal(): Promise<void> {
    const table = this.requireTarget(this.tableTarget(), 'table');
    const pk = this.tablePk().trim();
    const rk = this.tableRk().trim();
    await this.attempt(this.tableErr, this.tableOut, async () => {
      const properties = this.parseProps(this.tableProps());
      await this.store.realUpsertTableEntity(table, pk, rk, properties);
      await this.reloadQuietly(() => this.loadTableEntities());
      return `Upserted (pk ${pk}, rk ${rk}) in table '${table}'.`;
    });
  }

  protected async deleteTableEntityReal(pk: string, rk: string): Promise<void> {
    const table = this.requireTarget(this.tableTarget(), 'table');
    await this.attempt(this.tableErr, this.tableOut, async () => {
      await this.store.realDeleteTableEntity(table, pk, rk);
      await this.reloadQuietly(() => this.loadTableEntities());
      return `Deleted entity (pk ${pk}, rk ${rk}) from table '${table}'.`;
    });
  }

  /* ---------------------------------------------------------------- cosmos */

  private async loadCosmosDbs(): Promise<void> {
    const res = await this.store.realListCosmosDbs();
    this.cosDbs.set(res.databases ?? []);
  }

  private async loadCosmosContainers(): Promise<void> {
    const db = this.requireTarget(this.cosDbTarget(), 'database');
    const res = await this.store.realListCosmosContainers(db);
    this.cosContainers.set(res.containers ?? []);
  }

  protected async refreshCosmosDbs(): Promise<void> {
    await this.attempt(this.cosErr, this.cosOut, async () => {
      await this.loadCosmosDbs();
      return `${this.cosDbs().length} database(s) loaded.`;
    });
  }

  protected async createCosmosDbReal(): Promise<void> {
    const id = this.newCosDb().trim();
    await this.attempt(this.cosErr, this.cosOut, async () => {
      await this.store.realCreateCosmosDb(id);
      this.cosDbTarget.set(id);
      await this.reloadQuietly(() => this.loadCosmosDbs());
      return `Created database '${id}'.`;
    });
  }

  protected async refreshCosmosContainers(): Promise<void> {
    await this.attempt(this.cosErr, this.cosOut, async () => {
      await this.loadCosmosContainers();
      return `${this.cosContainers().length} container(s) in '${this.cosDbTarget().trim()}'.`;
    });
  }

  protected async createCosmosContainerReal(): Promise<void> {
    const db = this.requireTarget(this.cosDbTarget(), 'database');
    const id = this.newCosContainer().trim();
    const pkPath = this.cosPkPath().trim();
    await this.attempt(this.cosErr, this.cosOut, async () => {
      await this.store.realCreateCosmosContainer(db, id, pkPath ? pkPath : undefined);
      this.cosContainerTarget.set(id);
      await this.reloadQuietly(() => this.loadCosmosContainers());
      return `Created container '${id}' in database '${db}'.`;
    });
  }

  protected async createCosmosItemReal(): Promise<void> {
    const db = this.requireTarget(this.cosDbTarget(), 'database');
    const container = this.requireTarget(this.cosContainerTarget(), 'container');
    const id = this.cosItemId().trim();
    await this.attempt(this.cosErr, this.cosOut, async () => {
      await this.store.realCreateCosmosItem(db, container, id, this.cosItemPk().trim(), this.cosItemBody(), this.cosUpsert());
      return `${this.cosUpsert() ? 'Upserted' : 'Created'} item '${id}' in '${db}/${container}'.`;
    });
  }

  protected async getCosmosItemReal(): Promise<void> {
    const db = this.requireTarget(this.cosDbTarget(), 'database');
    const container = this.requireTarget(this.cosContainerTarget(), 'container');
    const id = this.cosItemId().trim();
    await this.attempt(this.cosErr, this.cosOut, async () => {
      const res = await this.store.realGetCosmosItem(db, container, id, this.cosItemPk().trim());
      return this.textOf(res);
    });
  }

  protected async deleteCosmosItemReal(): Promise<void> {
    const db = this.requireTarget(this.cosDbTarget(), 'database');
    const container = this.requireTarget(this.cosContainerTarget(), 'container');
    const id = this.cosItemId().trim();
    await this.attempt(this.cosErr, this.cosOut, async () => {
      await this.store.realDeleteCosmosItem(db, container, id, this.cosItemPk().trim());
      return `Deleted item '${id}' from '${db}/${container}'.`;
    });
  }

  protected async queryCosmosReal(): Promise<void> {
    const db = this.requireTarget(this.cosDbTarget(), 'database');
    const container = this.requireTarget(this.cosContainerTarget(), 'container');
    const sql = this.cosSql().trim();
    await this.attempt(this.cosErr, this.cosOut, async () => {
      const res = await this.store.realQueryCosmosItems(db, container, sql ? sql : undefined);
      const count = res.count ?? res.items?.length ?? 0;
      return `${count} item(s):\n${this.textOf(res.items ?? res)}`;
    });
  }

  /* ------------------------------------------------------------ key vault */

  private async loadKvVaults(): Promise<void> {
    const res = await this.store.realListKvVaults();
    this.kvVaults.set(res.vaults ?? []);
  }

  private async loadKvSecrets(): Promise<void> {
    const vault = this.requireTarget(this.kvTarget(), 'vault');
    const res = await this.store.realListKvSecrets(vault);
    this.kvSecrets.set(res.secrets ?? []);
  }

  protected async refreshKvVaults(): Promise<void> {
    await this.attempt(this.kvErr, this.kvOut, async () => {
      await this.loadKvVaults();
      return `${this.kvVaults().length} vault(s) loaded.`;
    });
  }

  protected async createKvVaultReal(): Promise<void> {
    const name = this.newKvVault().trim();
    await this.attempt(this.kvErr, this.kvOut, async () => {
      await this.store.realCreateKvVault(name);
      this.kvTarget.set(name);
      await this.reloadQuietly(() => this.loadKvVaults());
      return `Created vault '${name}'.`;
    });
  }

  protected async refreshKvSecrets(): Promise<void> {
    await this.attempt(this.kvErr, this.kvOut, async () => {
      await this.loadKvSecrets();
      return `${this.kvSecrets().length} secret(s) in '${this.kvTarget().trim()}'.`;
    });
  }

  protected async setKvSecretReal(): Promise<void> {
    const vault = this.requireTarget(this.kvTarget(), 'vault');
    const secret = this.kvSecretName().trim();
    await this.attempt(this.kvErr, this.kvOut, async () => {
      await this.store.realSetKvSecret(vault, secret, this.kvSecretValue());
      await this.reloadQuietly(() => this.loadKvSecrets());
      return `Set secret '${secret}' in vault '${vault}'.`;
    });
  }

  protected async showKvSecretReal(): Promise<void> {
    const vault = this.requireTarget(this.kvTarget(), 'vault');
    const secret = this.kvSecretName().trim();
    await this.attempt(this.kvErr, this.kvOut, async () => {
      const res = await this.store.realShowKvSecret(vault, secret);
      return res.value ?? this.textOf(res);
    });
  }

  /* ------------------------------------------------------------- postgres */

  private async loadPgServers(): Promise<void> {
    const res = await this.store.realListPostgresServers();
    this.pgServers.set(res.servers ?? []);
  }

  protected async refreshPgServers(): Promise<void> {
    await this.attempt(this.pgErr, this.pgOut, async () => {
      await this.loadPgServers();
      return `${this.pgServers().length} server(s) loaded.`;
    });
  }

  protected async createPgServer(): Promise<void> {
    const name = this.pgNewName().trim();
    const version = this.pgVersion().trim();
    await this.attempt(this.pgErr, this.pgOut, async () => {
      await this.store.realCreatePostgresServer({
        name,
        adminUser: this.pgUser().trim(),
        adminPassword: this.pgPass(),
        version: version ? version : undefined,
      });
      this.pgTarget.set(name);
      await this.reloadQuietly(() => this.loadPgServers());
      return `Created PostgreSQL server '${name}'.`;
    });
  }

  protected async connectPg(): Promise<void> {
    const name = this.requireTarget(this.pgTarget(), 'server');
    await this.attempt(this.pgErr, this.pgOut, async () => {
      const res = await this.store.realPostgresConnect(name);
      return this.textOf(res);
    });
  }

  protected async queryPg(): Promise<void> {
    const name = this.requireTarget(this.pgTarget(), 'server');
    const db = this.pgDb().trim();
    await this.attempt(this.pgErr, this.pgOut, async () => {
      const res = await this.store.realPostgresQuery(name, this.pgSql(), db ? db : undefined);
      return this.queryText(res);
    });
  }

  /* ----------------------------------------------------------------- mysql */

  private async loadMyServers(): Promise<void> {
    const res = await this.store.realListMysqlServers();
    this.myServers.set(res.servers ?? []);
  }

  protected async refreshMyServers(): Promise<void> {
    await this.attempt(this.myErr, this.myOut, async () => {
      await this.loadMyServers();
      return `${this.myServers().length} server(s) loaded.`;
    });
  }

  protected async createMyServer(): Promise<void> {
    const name = this.myNewName().trim();
    const version = this.myVersion().trim();
    await this.attempt(this.myErr, this.myOut, async () => {
      await this.store.realCreateMysqlServer({
        name,
        adminUser: this.myUser().trim(),
        adminPassword: this.myPass(),
        version: version ? version : undefined,
      });
      this.myTarget.set(name);
      await this.reloadQuietly(() => this.loadMyServers());
      return `Created MySQL server '${name}'.`;
    });
  }

  protected async connectMy(): Promise<void> {
    const name = this.requireTarget(this.myTarget(), 'server');
    await this.attempt(this.myErr, this.myOut, async () => {
      const res = await this.store.realMysqlConnect(name);
      return this.textOf(res);
    });
  }

  protected async queryMy(): Promise<void> {
    const name = this.requireTarget(this.myTarget(), 'server');
    const db = this.myDb().trim();
    await this.attempt(this.myErr, this.myOut, async () => {
      const res = await this.store.realMysqlQuery(name, this.mySql(), db ? db : undefined);
      return this.queryText(res);
    });
  }

  /* ------------------------------------------------------------- azure sql */

  private async loadSqlServers(): Promise<void> {
    const res = await this.store.realListSqlServers();
    this.sqlServers.set(res.servers ?? []);
  }

  protected async refreshSqlServers(): Promise<void> {
    await this.attempt(this.sqlErr, this.sqlOut, async () => {
      await this.loadSqlServers();
      return `${this.sqlServers().length} server(s) loaded.`;
    });
  }

  protected async createSqlServerReal(): Promise<void> {
    const name = this.sqlNewName().trim();
    await this.attempt(this.sqlErr, this.sqlOut, async () => {
      await this.store.realCreateSqlServer({
        name,
        adminUser: this.sqlUser().trim(),
        adminPassword: this.sqlPass(),
      });
      this.sqlTarget.set(name);
      await this.reloadQuietly(() => this.loadSqlServers());
      return `Created SQL server '${name}'.`;
    });
  }

  protected async createSqlDatabaseReal(): Promise<void> {
    const server = this.requireTarget(this.sqlTarget(), 'server');
    const name = this.sqlNewDb().trim();
    await this.attempt(this.sqlErr, this.sqlOut, async () => {
      await this.store.realCreateSqlDatabase(server, name);
      this.sqlDb.set(name);
      return `Created database '${name}' on server '${server}'.`;
    });
  }

  protected async querySqlReal(): Promise<void> {
    const server = this.requireTarget(this.sqlTarget(), 'server');
    const db = this.sqlDb().trim();
    await this.attempt(this.sqlErr, this.sqlOut, async () => {
      const res = await this.store.realSqlQuery(server, this.sqlQueryText(), db);
      return this.queryText(res);
    });
  }

  /* ----------------------------------------------------------------- redis */

  private async loadRedisCaches(): Promise<void> {
    const res = await this.store.realListRedisCaches();
    this.redisCaches.set(res.caches ?? []);
  }

  protected async refreshRedisCaches(): Promise<void> {
    await this.attempt(this.redisErr, this.redisOut, async () => {
      await this.loadRedisCaches();
      return `${this.redisCaches().length} cache(s) loaded.`;
    });
  }

  protected async createRedisCacheReal(): Promise<void> {
    const name = this.newRedisCache().trim();
    await this.attempt(this.redisErr, this.redisOut, async () => {
      await this.store.realCreateRedisCache(name);
      this.redisTarget.set(name);
      await this.reloadQuietly(() => this.loadRedisCaches());
      return `Created cache '${name}'.`;
    });
  }

  protected async execRedis(): Promise<void> {
    const cache = this.requireTarget(this.redisTarget(), 'cache');
    const command = this.redisCommand().trim();
    await this.attempt(this.redisErr, this.redisOut, async () => {
      const res = await this.store.realRedisExec(cache, command);
      return res.result ?? this.textOf(res);
    });
  }

  /* ----------------------------------------------------------- service bus */

  private async loadSbQueues(): Promise<void> {
    const res = await this.store.realListSbQueues();
    this.sbQueues.set(res.queues ?? []);
  }

  private async loadSbTopics(): Promise<void> {
    const res = await this.store.realListSbTopics();
    this.sbTopics.set(res.topics ?? []);
  }

  protected async refreshSbQueues(): Promise<void> {
    await this.attempt(this.sbErr, this.sbOut, async () => {
      await this.loadSbQueues();
      return `${this.sbQueues().length} queue(s) loaded.`;
    });
  }

  protected async refreshSbTopics(): Promise<void> {
    await this.attempt(this.sbErr, this.sbOut, async () => {
      await this.loadSbTopics();
      return `${this.sbTopics().length} topic(s) loaded.`;
    });
  }

  protected async createSbQueueReal(): Promise<void> {
    const name = this.newSbQueue().trim();
    await this.attempt(this.sbErr, this.sbOut, async () => {
      await this.store.realCreateSbQueue(name);
      this.sbQueueTarget.set(name);
      await this.reloadQuietly(() => this.loadSbQueues());
      return `Created queue '${name}'.`;
    });
  }

  protected async createSbTopicReal(): Promise<void> {
    const name = this.newSbTopic().trim();
    await this.attempt(this.sbErr, this.sbOut, async () => {
      await this.store.realCreateSbTopic(name);
      this.sbTopicTarget.set(name);
      await this.reloadQuietly(() => this.loadSbTopics());
      return `Created topic '${name}'.`;
    });
  }

  protected async sendSbQueue(): Promise<void> {
    const queue = this.requireTarget(this.sbQueueTarget(), 'queue');
    const body = this.sbQueueBody().trim();
    await this.attempt(this.sbErr, this.sbOut, async () => {
      await this.store.realSbSendQueue(queue, body);
      return `Sent to queue '${queue}': ${body}`;
    });
  }

  protected async peekSbQueue(): Promise<void> {
    const queue = this.requireTarget(this.sbQueueTarget(), 'queue');
    await this.attempt(this.sbErr, this.sbOut, async () => {
      const res = await this.store.realSbPeekQueue(queue);
      return `${res.messages?.length ?? 0} message(s) peeked in queue '${queue}':\n${this.textOf(res.messages ?? [])}`;
    });
  }

  private receivedText(msg: RealSbReceived | null): string {
    if (!msg) return 'No message available (empty).';
    const lines = [
      `lockToken: ${msg.lockToken ?? '—'}`,
      `body: ${msg.body ?? ''}`,
    ];
    if (msg.deliveryCount !== undefined) lines.push(`deliveryCount: ${msg.deliveryCount}`);
    if (msg.enqueuedAt) lines.push(`enqueuedAt: ${msg.enqueuedAt}`);
    if (msg.sequenceNumber !== undefined) lines.push(`sequenceNumber: ${msg.sequenceNumber}`);
    return lines.join('\n');
  }

  protected async receiveSbQueue(): Promise<void> {
    const queue = this.requireTarget(this.sbQueueTarget(), 'queue');
    await this.attempt(this.sbErr, this.sbOut, async () => {
      const msg = this.unwrapReceived(await this.store.realSbReceiveQueue(queue));
      this.sbReceived.set(msg);
      this.sbReceivedKind = 'queue';
      this.sbReceivedQueue = queue;
      return this.receivedText(msg);
    });
  }

  protected async sendSbTopic(): Promise<void> {
    const topic = this.requireTarget(this.sbTopicTarget(), 'topic');
    const body = this.sbTopicBody().trim();
    await this.attempt(this.sbErr, this.sbOut, async () => {
      await this.store.realSbSendTopic(topic, body);
      return `Sent to topic '${topic}': ${body}`;
    });
  }

  protected async peekSbSubscription(): Promise<void> {
    const topic = this.requireTarget(this.sbTopicTarget(), 'topic');
    const sub = this.requireTarget(this.sbSubName(), 'subscription');
    await this.attempt(this.sbErr, this.sbOut, async () => {
      const res = await this.store.realSbPeekSubscription(topic, sub);
      return `${res.messages?.length ?? 0} message(s) peeked in '${topic}/${sub}':\n${this.textOf(res.messages ?? [])}`;
    });
  }

  protected async receiveSbSubscription(): Promise<void> {
    const topic = this.requireTarget(this.sbTopicTarget(), 'topic');
    const sub = this.requireTarget(this.sbSubName(), 'subscription');
    await this.attempt(this.sbErr, this.sbOut, async () => {
      const msg = this.unwrapReceived(await this.store.realSbReceiveSubscription(topic, sub));
      this.sbReceived.set(msg);
      this.sbReceivedKind = 'subscription';
      this.sbReceivedTopic = topic;
      this.sbReceivedSub = sub;
      return this.receivedText(msg);
    });
  }

  protected async completeSbReceived(): Promise<void> {
    const token = this.sbReceived()?.lockToken;
    await this.attempt(this.sbErr, this.sbOut, async () => {
      if (!token) throw new Error('Receive a message first — no lock token held.');
      if (this.sbReceivedKind === 'queue') {
        await this.store.realSbCompleteQueue(this.sbReceivedQueue, token);
      } else {
        await this.store.realSbCompleteSubscription(this.sbReceivedTopic, this.sbReceivedSub, token);
      }
      this.sbReceived.set(null);
      return `Completed message (lock ${token}).`;
    });
  }

  protected async abandonSbReceived(): Promise<void> {
    const token = this.sbReceived()?.lockToken;
    await this.attempt(this.sbErr, this.sbOut, async () => {
      if (!token) throw new Error('Receive a message first — no lock token held.');
      if (this.sbReceivedKind === 'queue') {
        await this.store.realSbAbandonQueue(this.sbReceivedQueue, token);
      } else {
        await this.store.realSbAbandonSubscription(this.sbReceivedTopic, this.sbReceivedSub, token);
      }
      this.sbReceived.set(null);
      return `Abandoned message (lock ${token}).`;
    });
  }

  /* ------------------------------------------------------------ event hubs */

  private async loadEhHubs(): Promise<void> {
    const res = await this.store.realListEhHubs();
    this.ehHubs.set(res.hubs ?? []);
  }

  protected async refreshEhHubs(): Promise<void> {
    await this.attempt(this.ehErr, this.ehOut, async () => {
      await this.loadEhHubs();
      return `${this.ehHubs().length} hub(s) loaded.`;
    });
  }

  protected async createEhHubReal(): Promise<void> {
    const name = this.newEhHub().trim();
    await this.attempt(this.ehErr, this.ehOut, async () => {
      await this.store.realCreateEhHub(name);
      this.ehTarget.set(name);
      await this.reloadQuietly(() => this.loadEhHubs());
      return `Created hub '${name}'.`;
    });
  }

  protected async sendEh(): Promise<void> {
    const hub = this.requireTarget(this.ehTarget(), 'hub');
    const body = this.ehBody().trim();
    const pk = this.ehPk().trim();
    await this.attempt(this.ehErr, this.ehOut, async () => {
      await this.store.realEhSend(hub, body, pk ? pk : undefined);
      return `Sent event to hub '${hub}'${pk ? ` (key ${pk})` : ''}: ${body}`;
    });
  }

  protected async readEh(): Promise<void> {
    const hub = this.requireTarget(this.ehTarget(), 'hub');
    const count = this.parseCount(this.ehCount());
    await this.attempt(this.ehErr, this.ehOut, async () => {
      const res = await this.store.realEhRead(hub, count);
      return `${res.events?.length ?? 0} event(s) from hub '${hub}':\n${this.textOf(res.events ?? [])}`;
    });
  }
}
