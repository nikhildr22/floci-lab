import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

@Component({
  selector: 'app-status-pill',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="pill pill-{{ tone() }}">{{ label() }}</span>`,
  styles: [
    `
      :host { display: inline-flex; }
      .pill {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 2px 9px; border-radius: 999px;
        border: 1px solid var(--line-strong);
        background: rgba(255, 255, 255, 0.03); color: var(--muted);
        font-size: 10.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase;
        white-space: nowrap;
      }
      .pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
      .pill-pass, .pill-succeeded { color: var(--good); border-color: var(--good-line); background: var(--good-soft); }
      .pill-fail, .pill-failed { color: var(--bad); border-color: var(--bad-line); background: var(--bad-soft); }
      .pill-skip, .pill-skipped { color: var(--muted-2); }
      .pill-run, .pill-running { color: var(--accent); border-color: var(--accent-line); background: var(--accent-soft); }
      .pill-run::before, .pill-running::before { animation: pulse 1s ease-in-out infinite; }
      .pill-warn { color: var(--warn); border-color: var(--warn-line); background: var(--warn-soft); }
      .pill-info { color: var(--accent); border-color: var(--accent-line); background: var(--accent-soft); }
      @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }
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
