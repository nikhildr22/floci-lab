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
  { name: 'Build', displayName: 'Build & package', status: 'idle', stepsLabel: 'publish · zip', durationLabel: null },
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
      :host { display: block; }
      .graph { padding: 14px 16px 12px; }
      .graph-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
      .stage-row {
        list-style: none; margin: 0; padding: 0;
        display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 0;
      }
      .stage {
        position: relative; display: flex; flex-direction: column; align-items: center; gap: 4px;
        text-align: center; padding: 2px 6px 0; min-width: 0;
      }
      .connector {
        position: absolute; top: 17px; left: calc(50% + 20px); right: calc(-50% + 20px);
        height: 2px; border-radius: 2px;
        background: repeating-linear-gradient(90deg, var(--line-strong) 0 6px, transparent 6px 12px);
      }
      .stage-node {
        width: 34px; height: 34px; border-radius: 50%;
        display: grid; place-items: center; position: relative; z-index: 1;
        border: 1px solid var(--line-strong); background: var(--surface-3);
        color: var(--muted); font-size: 13px; font-family: var(--font-mono); font-weight: 700;
        transition: border-color .2s ease, color .2s ease, background .2s ease, box-shadow .2s ease;
      }
      .stage-succeeded .stage-node { border-color: var(--good-line); color: var(--good); background: var(--good-soft); }
      .stage-failed .stage-node { border-color: var(--bad-line); color: var(--bad); background: var(--bad-soft); }
      .stage-running .stage-node { border-color: var(--accent-line); color: var(--accent); background: var(--accent-soft); box-shadow: var(--shadow-glow); }
      .stage-name { font-size: 12.5px; font-weight: 650; color: var(--text-soft); text-wrap: balance; }
      .stage-sub { font-size: 10px; color: var(--muted-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
      .spin {
        width: 14px; height: 14px; border-radius: 50%;
        border: 2px solid var(--accent-line); border-top-color: var(--accent);
        animation: rot .7s linear infinite;
      }
      @keyframes rot { to { transform: rotate(360deg); } }
      .run-error {
        margin-top: 10px; padding: 8px 10px; border-radius: 8px;
        border: 1px solid var(--bad-line); background: var(--bad-soft);
        color: #ffd3d8; font-size: 12px; line-height: 1.45;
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
