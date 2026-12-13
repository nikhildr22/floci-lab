import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { RunStage } from '../../core/models';
import { IconComponent } from '../icon/icon.component';
import { StatusPillComponent } from '../status-pill/status-pill.component';

interface DisplayStage {
  name: string;
  displayName: string;
  status: string;
  stepsLabel: string;
  durationLabel: string | null;
}

const PLACEHOLDERS: DisplayStage[] = [
  { name: 'Build', displayName: 'Build & package', status: 'idle', stepsLabel: 'publish, then zip', durationLabel: null },
  { name: 'Deploy', displayName: 'Deploy', status: 'idle', stepsLabel: 'AzureFunctionApp@2', durationLabel: null },
  { name: 'Smoke', displayName: 'Smoke test', status: 'idle', stepsLabel: 'curl verify', durationLabel: null },
];

@Component({
  selector: 'app-pipeline-graph',
  imports: [IconComponent, StatusPillComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="graph card">
      <div class="graph-head">
        <span class="section-label">Pipeline</span>
        @if (store.run(); as run) {
          <span class="mono tiny muted">{{ run.id }} · {{ run.durationMs }} ms</span>
          <span class="spacer"></span>
          <app-status-pill [status]="run.status" />
        } @else {
          <span class="tiny muted">no run yet — the shape of a good pipeline</span>
        }
      </div>
      <ol class="stage-row">
        @for (stage of stages(); track stage.name; let last = $last) {
          <li class="stage stage-{{ stage.status }}">
            <span class="stage-node" aria-hidden="true">
              @if (stage.status === 'succeeded') { <app-icon name="check" /> }
              @else if (stage.status === 'failed') { <app-icon name="x" /> }
              @else if (stage.status === 'running') { <span class="spin"></span> }
              @else { <span class="stage-num">{{ $index + 1 }}</span> }
            </span>
            <span class="stage-name">{{ stage.displayName }}</span>
            <span class="stage-sub mono">{{ stage.stepsLabel }}</span>
            <app-status-pill [status]="stage.status" />
            @if (!last) { <span class="connector" aria-hidden="true"></span> }
          </li>
        }
      </ol>
      @if (store.run()?.error; as err) {
        <p class="run-error">{{ err }}</p>
      }
    </div>
  `,
  styles: [
    `
      /* The signature surface: the pipeline as a transit line. Stations are
         stages; segment style is state — solid accent = served, dashed =
         not yet reached, red dash = service suspended at this station. */
      :host { display: block; }
      .graph { padding: 14px 16px 12px; }
      .graph-head { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
      .stage-row {
        list-style: none; margin: 0; padding: 0;
        display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 0;
      }
      .stage {
        position: relative; display: flex; flex-direction: column; align-items: center; gap: 5px;
        text-align: center; padding: 2px 6px 0; min-width: 0;
      }
      .connector {
        position: absolute; top: 11px; left: calc(50% + 12px); right: calc(-50% + 12px);
        height: 3px;
        background: repeating-linear-gradient(90deg, var(--line-strong) 0 7px, transparent 7px 13px);
      }
      .stage-succeeded .connector { background: var(--accent); }
      .stage-running .connector {
        background: repeating-linear-gradient(90deg, var(--accent) 0 7px, transparent 7px 13px);
      }
      .stage-failed .connector {
        background: repeating-linear-gradient(90deg, var(--bad) 0 7px, transparent 7px 13px);
      }
      .stage-node {
        width: 20px; height: 20px; border-radius: 50%;
        display: grid; place-items: center; position: relative; z-index: 1;
        border: 2px solid var(--muted-2); background: var(--surface);
        color: var(--muted-2); font-size: 10px; font-weight: 600;
        transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
      }
      .stage-node app-icon { width: 11px; height: 11px; }
      .stage-succeeded .stage-node { border-color: var(--accent); background: var(--accent); color: #fff; }
      .stage-running .stage-node { border-color: var(--accent); }
      .stage-failed .stage-node { border-color: var(--bad); background: var(--bad); color: #fff; }
      .stage-skipped .stage-node { border-color: var(--line-strong); color: var(--muted-2); opacity: 0.6; }
      .stage-name { font-size: 13px; font-weight: 600; color: var(--text); text-wrap: balance; }
      .stage-sub { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
      .spin {
        width: 7px; height: 7px; border-radius: 50%;
        background: var(--accent);
      }
      .run-error {
        margin-top: 10px; padding: 8px 10px; border-radius: var(--radius-sm);
        border: 1px solid var(--bad-line); background: var(--bad-soft);
        color: #f0c9cd; font-size: 12px; line-height: 1.45;
      }
    `,
  ],
})
export class PipelineGraphComponent {
  protected readonly store = inject(LabStore);

  protected readonly stages = computed<DisplayStage[]>(() => {
    const run = this.store.run();
    if (!run || run.stages.length === 0) return PLACEHOLDERS;
    return run.stages.map((s: RunStage) => ({
      name: s.name,
      displayName: s.displayName || s.name,
      status: s.status,
      stepsLabel: `${s.steps.length} step${s.steps.length === 1 ? '' : 's'}`,
      durationLabel: null,
    }));
  });
}
