import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { WorkspaceUi, type DockTab } from '../../core/workspace-ui.service';
import type { AppResource, LabTemplate } from '../../core/models';
import { TEMPLATES } from '../../data/templates';
import { IconComponent } from '../../shared/icon/icon.component';
import { StatusPillComponent } from '../../shared/status-pill/status-pill.component';

@Component({
  selector: 'app-sandbox',
  imports: [IconComponent, StatusPillComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <div class="head">
        <div>
          <p class="section-label">Sandbox</p>
          <h2>Free-play lab</h2>
          <p class="muted small head-copy">
            Load a template or keep the current YAML, run pipelines, break things on purpose, and roll back with slot swaps.
          </p>
        </div>
        <span class="badge accent">{{ templates.length }} templates</span>
      </div>

      @if (store.state() === null) {
        <div class="callout warn" role="status">
          <strong>{{ store.apiOnline() === false ? 'Lab API offline.' : 'Connecting to the lab…' }}</strong>
          Start the API on port 5080 with <code>npm run api</code>. Sandbox actions stay disabled until it responds.
        </div>
      }

      <div>
        <p class="section-label">Templates</p>
        <div class="template-grid">
          @for (template of templates; track template.id) {
            <button
              type="button"
              class="template card"
              [disabled]="store.busy() || store.running() || store.state() === null"
              (click)="loadTemplate(template)"
            >
              <span class="icon-wrap"><app-icon [name]="template.icon" /></span>
              <span class="template-title">{{ template.title }}</span>
              <span class="template-blurb">{{ template.blurb }}</span>
              <span class="template-load">Load into lab <app-icon name="arrow" /></span>
            </button>
          } @empty {
            <div class="callout info">No templates are available yet.</div>
          }
        </div>
      </div>

      <div class="card actions-card">
        <div class="actions-row">
          <button
            type="button"
            class="btn primary"
            [disabled]="store.busy() || store.running() || store.state() === null"
            (click)="runPipeline()"
          >
            <app-icon name="play" /> {{ store.running() ? 'Running…' : 'Run pipeline' }}
          </button>
          <button
            type="button"
            class="btn danger"
            [disabled]="store.busy() || store.running() || store.state() === null"
            (click)="resetLab()"
          >
            <app-icon name="refresh" /> Reset lab
          </button>
          <span class="spacer"></span>
          <span class="seg" role="group" aria-label="Open workspace dock">
            <button type="button" class="seg-btn" [class.is-active]="ui.dock() === 'resources'" (click)="openDock('resources')">Resources</button>
            <button type="button" class="seg-btn" [class.is-active]="ui.dock() === 'requests'" (click)="openDock('requests')">Requests</button>
            <button type="button" class="seg-btn" [class.is-active]="ui.dock() === 'cli'" (click)="openDock('cli')">CLI</button>
          </span>
        </div>
        <p class="muted small">Reset returns to the base environment: one resource group, storage, and no apps. Loading a template resets first, then applies its setup.</p>
      </div>

      @if (store.state(); as currentState) {
        <div>
          <p class="section-label">Current lab summary</p>
          <div class="summary-grid">
            <div class="card summary-card">
              <p class="section-label">Artifact</p>
              @if (currentState.artifact; as artifact) {
                <p class="mono artifact-id">{{ artifact.id }}</p>
                <div class="pill-row">
                  <app-status-pill [status]="artifact.published ? 'pass' : 'fail'" [labelOverride]="artifact.published ? 'Published' : 'Not published'" />
                  <app-status-pill [status]="artifact.packaged ? 'pass' : 'fail'" [labelOverride]="artifact.packaged ? 'Packaged' : 'Not packaged'" />
                  <app-status-pill [status]="artifact.rootValid ? 'pass' : 'fail'" [labelOverride]="artifact.rootValid ? 'Root valid' : 'Root invalid'" />
                </div>
                <span class="badge">{{ artifact.files.length }} files</span>
              } @else {
                <p class="muted small">No artifact yet. Run a pipeline with a publish step to produce the drop.</p>
              }
            </div>

            <div class="card summary-card">
              <p class="section-label">Apps</p>
              <p class="big-number">{{ currentState.apps.length }}</p>
              @if (currentState.apps.length) {
                <div class="pill-row">
                  @for (app of currentState.apps; track app.name) {
                    <span class="chip" [class.accent]="ui.selectedApp() === app.name" (click)="ui.selectApp(app.name)">{{ app.name }}</span>
                  }
                </div>
              } @else {
                <p class="muted small">No apps yet. Load a template or create one from Resources/CLI.</p>
              }
            </div>

            <div class="card summary-card">
              <p class="section-label">Last run</p>
              @if (currentState.lastRun; as lastRun) {
                <app-status-pill [status]="lastRun.status" [labelOverride]="lastRun.status" />
                <p class="summary-text">{{ lastRun.summary }}</p>
                <p class="muted small mono">{{ lastRun.id }} · {{ lastRun.durationMs }} ms</p>
                @if (lastRun.error) {
                  <p class="error-text small">{{ lastRun.error }}</p>
                }
              } @else {
                <p class="muted small">No pipeline run yet in this lab state.</p>
              }
            </div>

            <div class="card summary-card">
              <p class="section-label">Last swap</p>
              @if (currentState.lastSwap; as lastSwap) {
                <p class="summary-text">
                  <code>{{ lastSwap.app }}</code>: {{ lastSwap.source }} → {{ lastSwap.target }}
                </p>
                <p class="muted small mono">v{{ lastSwap.fromVersion ?? '∅' }} → v{{ lastSwap.toVersion ?? '∅' }}</p>
                <span class="badge">{{ lastSwap.at }}</span>
              } @else {
                <p class="muted small">No slot swap recorded yet.</p>
              }
            </div>
          </div>
        </div>

        <div>
          <p class="section-label">Apps &amp; slots</p>
          @if (currentState.apps.length) {
            <div class="app-list">
              @for (app of currentState.apps; track app.name) {
                <article class="card app-card">
                  <div class="app-head">
                    <div class="app-titles">
                      <h3>{{ app.name }}</h3>
                      <div class="badges">
                        <span class="badge mono">{{ app.stack }}</span>
                        <span class="badge">{{ app.runtime }}</span>
                        <app-status-pill [status]="app.status === 'running' ? 'pass' : 'fail'" [labelOverride]="app.status" />
                      </div>
                    </div>
                    <button type="button" class="btn small ghost" (click)="ui.selectApp(app.name)">
                      <app-icon name="settings" /> Select
                    </button>
                  </div>

                  @if (app.scriptRoot) {
                    <p class="muted small mono script-root">scriptRoot: {{ app.scriptRoot }}</p>
                  }

                  <div class="slot-grid">
                    @for (slot of app.slots; track slot.name) {
                      <div class="slot-box">
                        <p class="section-label">{{ slot.name }}</p>
                        @if (slot.deployment; as deployment) {
                          <p class="slot-version">v{{ deployment.version }}</p>
                          <p class="muted small mono">{{ deployment.artifactId }} · {{ deployment.source }}</p>
                          <div class="pill-row">
                            <app-status-pill [status]="deployment.compatible ? 'pass' : 'fail'" [labelOverride]="deployment.compatible ? 'Compatible' : 'Incompatible'" />
                            <app-status-pill [status]="deployment.hasMetadata ? 'pass' : 'fail'" [labelOverride]="deployment.hasMetadata ? 'Metadata' : 'No metadata'" />
                          </div>
                        } @else {
                          <p class="slot-version empty">Empty</p>
                          <p class="muted small">No deployment in this slot.</p>
                        }
                      </div>
                    }
                  </div>

                  @if (app.functions.length) {
                    <div class="pill-row">
                      @for (fn of app.functions; track fn.name) {
                        <span class="badge mono">{{ fn.name }} · {{ fn.methods.join('/') }}</span>
                      }
                    </div>
                  }

                  @if (hasBothSlots(app)) {
                    @if (rollbackFor() === app.name) {
                      <div class="callout warn rollback-confirm" role="alert">
                        <strong>Roll back {{ app.name }}?</strong>
                        <p>
                          This swaps <code>production</code> (v{{ slotVersion(app, 'production') }}) with
                          <code>staging</code> (v{{ slotVersion(app, 'staging') }}). Production will immediately serve
                          v{{ slotVersion(app, 'staging') }}, and staging will hold v{{ slotVersion(app, 'production') }}.
                        </p>
                        <div class="actions-row tight">
                          <button
                            type="button"
                            class="btn small danger"
                            [disabled]="store.busy() || store.running()"
                            (click)="confirmRollback(app)"
                          >
                            <app-icon name="swap" /> Confirm rollback
                          </button>
                          <button type="button" class="btn small ghost" (click)="cancelRollback()">Cancel</button>
                        </div>
                      </div>
                    } @else {
                      <div class="actions-row tight">
                        <button type="button" class="btn small" (click)="requestRollback(app)">
                          <app-icon name="swap" /> Roll back (swap production → staging)
                        </button>
                        <span class="muted small">Uses the same swap in reverse — no rebuild needed.</span>
                      </div>
                    }
                  }
                </article>
              }
            </div>
          } @else {
            <div class="callout info">No apps in this lab yet. Load a template to create one.</div>
          }
        </div>
      }

      <div class="help-grid">
        <div class="callout info help-card">
          <strong>How to play</strong>
          <p>
            Pick a template (or keep the current YAML), run the pipeline, then poke the Resources, Requests, and CLI
            docks. Every action talks to the same simulated Floci account, so a setting changed in one place shows up everywhere.
          </p>
          <p>When something breaks, invoke the function and read the status code: 500, 503, and 404 each point at a different part of the deploy contract.</p>
        </div>
        <div class="callout help-card">
          <strong>Suggested experiments</strong>
          <ul class="experiment-list">
            <li>Remove <code>workingDirectory: publish</code>, run the pipeline, and inspect the artifact root.</li>
            <li>Deploy to staging, invoke there, swap to production, then roll back.</li>
            <li>Change the app stack and invoke to see the runtime-mismatch failure.</li>
            <li>Replace a hardcoded storage connection string with <code>$(STORAGE_CONNECTION_STRING)</code>.</li>
            <li>Set a setting from the CLI dock and watch both slots pick it up.</li>
            <li>Stop the app, invoke it, then restart it from Resources.</li>
          </ul>
        </div>
      </div>
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .panel { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
      .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
      .head h2 { font-size: 24px; margin-top: 3px; }
      .head-copy { margin-top: 5px; max-width: 50ch; }
      .template-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 10px; margin-top: 9px; }
      .template { display: flex; flex-direction: column; align-items: flex-start; gap: 7px; padding: 13px; text-align: left; cursor: pointer; color: var(--text); font: inherit; transition: border-color 0.16s ease, transform 0.16s ease; }
      .template:hover:not(:disabled) { border-color: var(--accent-line); transform: translateY(-1px); }
      .template:disabled { opacity: 0.5; cursor: not-allowed; }
      .icon-wrap { display: grid; place-items: center; width: 38px; height: 38px; border-radius: 10px; border: 1px solid var(--accent-line); background: var(--accent-soft); color: var(--accent); font-size: 19px; }
      .template-title { font-weight: 680; font-size: 14px; }
      .template-blurb { color: var(--text-soft); font-size: 12px; line-height: 1.5; }
      .template-load { display: inline-flex; align-items: center; gap: 5px; color: var(--accent); font-size: 11.5px; font-weight: 700; margin-top: auto; }
      .actions-card { padding: 13px; display: flex; flex-direction: column; gap: 9px; }
      .actions-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .actions-row.tight { margin-top: 10px; }
      .summary-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 10px; margin-top: 9px; }
      .summary-card { padding: 13px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; min-width: 0; }
      .artifact-id { font-size: 16px; font-weight: 700; overflow-wrap: anywhere; }
      .pill-row, .badges { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
      .big-number { font-size: 30px; font-weight: 750; line-height: 1; }
      .summary-text { color: var(--text-soft); font-size: 13px; line-height: 1.5; overflow-wrap: break-word; }
      .error-text { color: var(--bad); overflow-wrap: anywhere; }
      .chip { cursor: pointer; }
      .app-list { display: flex; flex-direction: column; gap: 10px; margin-top: 9px; }
      .app-card { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
      .app-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
      .app-titles { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
      .app-titles h3 { font-size: 17px; overflow-wrap: anywhere; }
      .script-root { overflow-wrap: anywhere; }
      .slot-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .slot-box { padding: 11px; border: 1px solid var(--line); border-radius: var(--radius-sm); background: rgba(255, 255, 255, 0.02); display: flex; flex-direction: column; gap: 6px; align-items: flex-start; min-width: 0; }
      .slot-version { font-size: 20px; font-weight: 750; font-family: var(--font-mono); }
      .slot-version.empty { color: var(--muted-2); font-family: var(--font-ui); font-size: 15px; }
      .rollback-confirm { display: flex; flex-direction: column; gap: 8px; }
      .rollback-confirm p { margin: 0; }
      .help-grid { display: flex; flex-direction: column; gap: 10px; }
      .help-card { display: flex; flex-direction: column; gap: 8px; }
      .experiment-list { margin: 0; padding-left: 19px; display: flex; flex-direction: column; gap: 5px; }
      .experiment-list code { color: var(--accent); font-size: 0.92em; }
      @media (max-width: 560px) {
        .slot-grid { grid-template-columns: 1fr; }
      }
    `,
  ],
})
export class SandboxComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);
  protected readonly templates = TEMPLATES;

  protected readonly rollbackFor = signal<string | null>(null);

  protected loadTemplate(template: LabTemplate): void {
    this.rollbackFor.set(null);
    void this.store.setup(template.setup, template.yaml);
    this.ui.openDock('pipeline');
  }

  protected runPipeline(): void {
    this.ui.openDock('pipeline');
    void this.store.runPipeline();
  }

  protected resetLab(): void {
    this.rollbackFor.set(null);
    void this.store.resetLab();
  }

  protected openDock(tab: DockTab): void {
    this.ui.openDock(tab);
  }

  protected hasBothSlots(app: AppResource): boolean {
    return !!this.deploymentFor(app, 'production') && !!this.deploymentFor(app, 'staging');
  }

  protected slotVersion(app: AppResource, slotName: string): string {
    return String(this.deploymentFor(app, slotName)?.version ?? '∅');
  }

  protected requestRollback(app: AppResource): void {
    this.rollbackFor.set(app.name);
  }

  protected cancelRollback(): void {
    this.rollbackFor.set(null);
  }

  protected confirmRollback(app: AppResource): void {
    this.rollbackFor.set(null);
    void this.store.swap(app.name, 'production', 'staging');
  }

  private deploymentFor(app: AppResource, slotName: string) {
    return app.slots.find((slot) => slot.name === slotName)?.deployment ?? null;
  }
}
