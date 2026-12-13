import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { DockTab, WorkspaceUi } from '../../core/workspace-ui.service';
import { CliConsoleComponent } from '../../shared/cli-console/cli-console.component';
import { IconComponent } from '../../shared/icon/icon.component';
import { PipelineGraphComponent } from '../../shared/pipeline-graph/pipeline-graph.component';
import { RequestConsoleComponent } from '../../shared/request-console/request-console.component';
import { RealExplorerComponent } from '../../shared/real-explorer/real-explorer.component';
import { ResourceExplorerComponent } from '../../shared/resource-explorer/resource-explorer.component';
import { TerminalComponent } from '../../shared/terminal/terminal.component';
import { YamlEditorComponent } from '../../shared/yaml-editor/yaml-editor.component';

interface DockDef {
  id: DockTab;
  label: string;
  icon: string;
}

@Component({
  selector: 'app-workspace',
  imports: [
    IconComponent,
    PipelineGraphComponent,
    YamlEditorComponent,
    ResourceExplorerComponent,
    RequestConsoleComponent,
    CliConsoleComponent,
    TerminalComponent,
    RealExplorerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="workspace">
      <div class="head-strip">
        <span class="section-label">Workspace</span>
        <div class="seg" role="group" aria-label="Workspace mode">
          <button
            type="button"
            class="seg-btn"
            [class.is-active]="!ui.realMode()"
            [attr.aria-pressed]="(!ui.realMode()) + ''"
            (click)="ui.setRealMode(false)"
          >
            SIMULATOR
          </button>
          <button
            type="button"
            class="seg-btn"
            [class.is-active]="ui.realMode()"
            [attr.aria-pressed]="ui.realMode() + ''"
            (click)="ui.setRealMode(true)"
          >
            REAL
          </button>
        </div>
        @if (ui.realMode()) {
          <span class="badge accent mono" title="Real floci-az emulator via the /api/real bridge on :5080">
            <app-icon name="cloud" /> REAL · floci-az :4577
          </span>
          <a
            class="btn ghost small floci-link"
            href="http://localhost:4500"
            target="_blank"
            rel="noopener"
            title="Open the standard Floci UI dashboard"
          >
            Open Floci UI :4500 ↗
          </a>
        } @else if (store.state(); as state) {
          <span class="badge accent mono" [title]="state.endpoint">
            <app-icon name="cloud" /> {{ state.account }} · {{ state.region }}
          </span>
          <span class="badge mono">{{ state.apps.length }} app{{ state.apps.length === 1 ? '' : 's' }}</span>
        } @else if (store.apiOnline() === false) {
          <span class="badge bad">API offline</span>
        } @else {
          <span class="badge mono">connecting…</span>
        }
        <span class="spacer"></span>
        @if (!ui.realMode()) {
          <button
            class="btn ghost small"
            type="button"
            title="Reset the lab environment to its base state"
            [disabled]="store.busy() || store.running()"
            (click)="resetLab()"
          >
            <app-icon name="refresh" /> Reset lab
          </button>
        }
      </div>

      @if (ui.realMode()) {
        <app-real-explorer />
      } @else {
      <app-pipeline-graph />

      <section class="card dock" aria-label="Workspace dock">
        <div class="dock-tabs" role="tablist" aria-label="Workspace tools">
          @for (tab of tabs; track tab.id) {
            <button
              type="button"
              role="tab"
              class="dock-tab"
              [class.is-active]="ui.dock() === tab.id"
              [attr.aria-selected]="(ui.dock() === tab.id) + ''"
              (click)="ui.openDock(tab.id)"
            >
              <app-icon [name]="tab.icon" />
              {{ tab.label }}
            </button>
          }
        </div>

        <div class="dock-body">
          <div [class.hidden]="ui.dock() !== 'pipeline'">
            <app-yaml-editor />
          </div>
          <div [class.hidden]="ui.dock() !== 'resources'">
            <app-resource-explorer />
          </div>
          <div [class.hidden]="ui.dock() !== 'requests'">
            <app-request-console />
          </div>
          <div [class.hidden]="ui.dock() !== 'cli'">
            <app-cli-console />
          </div>
        </div>
      </section>
      }

      <app-terminal />
    </div>
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .workspace { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
      .head-strip { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; padding: 0 2px; }
      .floci-link { text-decoration: none; }
      .dock { overflow: hidden; }
      .dock-tabs {
        display: flex; gap: 2px; flex-wrap: wrap;
        padding: 8px 10px 0; border-bottom: 1px solid var(--line);
      }
      .dock-tab {
        display: inline-flex; align-items: center; gap: 7px;
        padding: 8px 13px; border: 0; border-radius: 9px 9px 0 0;
        background: transparent; color: var(--muted);
        font-size: 12.5px; font-weight: 640; cursor: pointer;
        border-bottom: 2px solid transparent; margin-bottom: -1px;
      }
      .dock-tab:hover { color: var(--text-soft); background: rgba(255, 255, 255, 0.03); }
      .dock-tab.is-active {
        color: var(--text); background: var(--accent-soft);
        border-bottom-color: var(--accent);
      }
      .dock-body { padding: 12px; }
      @media (max-width: 560px) {
        .dock-body { padding: 9px; }
        .dock-tab { padding: 8px 10px; font-size: 12px; }
      }
    `,
  ],
})
export class WorkspaceComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);

  protected readonly tabs: readonly DockDef[] = [
    { id: 'pipeline', label: 'Pipeline', icon: 'play' },
    { id: 'resources', label: 'Resources', icon: 'cube' },
    { id: 'requests', label: 'Requests', icon: 'rocket' },
    { id: 'cli', label: 'CLI', icon: 'terminal' },
  ];

  protected async resetLab(): Promise<void> {
    try {
      await this.store.resetLab();
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }
}
