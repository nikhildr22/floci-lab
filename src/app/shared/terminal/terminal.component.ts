import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { LogLine } from '../../core/models';
import { IconComponent } from '../icon/icon.component';

@Component({
  selector: 'app-terminal',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="term-head">
      <span class="term-title">
        <app-icon name="terminal" />
        Terminal
      </span>
      <span class="term-count mono">{{ store.logs().length }} lines</span>
      <span class="spacer"></span>
      <button class="btn ghost small" type="button" (click)="store.clearLogs()">Clear</button>
    </div>
    <div class="term-body" #body tabindex="0" aria-label="Terminal output">
      @for (line of store.logs(); track line.at + $index) {
        <div class="term-line">
          <span class="term-time mono">{{ timeOf(line) }}</span>
          <span class="term-text term-{{ line.level }}">{{ line.text }}</span>
        </div>
      } @empty {
        <div class="term-empty muted">No output yet. Run a pipeline, invoke a function, or use the CLI.</div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: flex; flex-direction: column; min-height: 0;
        border: 1px solid var(--line); border-radius: var(--radius-md);
        background: linear-gradient(180deg, #050b12, #04070c);
        box-shadow: var(--shadow-raised); overflow: hidden;
      }
      .term-head {
        display: flex; align-items: center; gap: 10px;
        padding: 8px 12px; border-bottom: 1px solid var(--line);
        background: rgba(255, 255, 255, 0.02);
      }
      .term-title {
        display: inline-flex; align-items: center; gap: 7px;
        font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase;
        color: var(--muted);
      }
      .term-count { font-size: 10.5px; color: var(--muted-2); }
      .term-body {
        flex: 1 1 auto; min-height: 92px; max-height: 168px; overflow: auto;
        padding: 10px 12px; font-family: var(--font-mono); font-size: 11.5px; line-height: 1.65;
      }
      .term-line { display: flex; gap: 10px; align-items: baseline; }
      .term-time { color: #3d546e; font-size: 10px; flex: 0 0 auto; }
      .term-text { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-soft); }
      .term-command { color: var(--accent); }
      .term-success { color: #7de8b5; }
      .term-error { color: #ff9aa5; }
      .term-warn { color: var(--warn); }
      .term-empty { font-family: var(--font-ui); font-size: 12px; padding: 4px 0; }
    `,
  ],
})
export class TerminalComponent {
  protected readonly store = inject(LabStore);
  private readonly body = viewChild.required<ElementRef<HTMLDivElement>>('body');

  constructor() {
    effect(() => {
      // touch logs to re-run on changes
      this.store.logs();
      requestAnimationFrame(() => {
        const el = this.body().nativeElement;
        el.scrollTop = el.scrollHeight;
      });
    });
  }

  protected timeOf(line: LogLine): string {
    const d = new Date(line.at);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
}
