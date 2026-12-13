import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-status-pill',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="pill pill-{{ tone() }}">{{ label() }}</span>`,
  styles: [
    `
      :host { display: inline-flex; }
      .pill {
        display: inline-flex; align-items: center; gap: 6px;
        padding: 2px 8px; border-radius: var(--radius-xs);
        border: 1px solid var(--line-strong);
        background: rgba(255, 255, 255, 0.03); color: var(--muted);
        font-size: 11.5px; font-weight: 500;
        white-space: nowrap;
      }
      .pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
      .pill-pass, .pill-succeeded { color: var(--good); border-color: var(--good-line); background: var(--good-soft); }
      .pill-fail, .pill-failed { color: var(--bad); border-color: var(--bad-line); background: var(--bad-soft); }
      .pill-skip, .pill-skipped { color: var(--muted-2); }
      .pill-run, .pill-running { color: var(--accent); border-color: var(--accent-line); background: var(--accent-soft); }
      .pill-warn { color: var(--warn); border-color: var(--warn-line); background: var(--warn-soft); }
      .pill-info { color: var(--accent); border-color: var(--accent-line); background: var(--accent-soft); }
    `,
  ],
})
export class StatusPillComponent {
  readonly status = input<string>('idle');
  readonly labelOverride = input<string | null>(null);

  protected readonly tone = computed(() => {
    const s = (this.status() ?? '').toLowerCase();
    return s || 'idle';
  });

  protected readonly label = computed(() => this.labelOverride() ?? this.tone());
}
