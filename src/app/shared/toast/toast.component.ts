import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ToastService } from '../../core/toast.service';

@Component({
  selector: 'app-toast',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (toast.message(); as msg) {
      <div class="toast toast-{{ msg.tone }}" role="status" aria-live="polite">
        <span class="toast-bar" aria-hidden="true"></span>
        <span>{{ msg.text }}</span>
        <button class="toast-x" type="button" (click)="toast.clear()" aria-label="Dismiss">×</button>
      </div>
    }
  `,
  styles: [
    `
      :host { display: contents; }
      .toast {
        position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%);
        z-index: 60; display: flex; align-items: center; gap: 10px;
        max-width: min(92vw, 560px); padding: 11px 14px 11px 12px;
        border-radius: 12px; border: 1px solid var(--line-strong);
        background: rgba(13, 22, 34, 0.96); color: var(--text);
        font-size: 13px; font-weight: 550; line-height: 1.4;
        box-shadow: 0 18px 44px -16px rgba(0, 0, 0, 0.9);
        animation: toast-in 0.22s ease both;
      }
      @keyframes toast-in { from { opacity: 0; transform: translate(-50%, 8px); } to { opacity: 1; transform: translate(-50%, 0); } }
      .toast-bar { width: 4px; align-self: stretch; border-radius: 4px; background: var(--accent); }
      .toast-good .toast-bar { background: var(--good); }
      .toast-bad .toast-bar { background: var(--bad); }
      .toast-warn .toast-bar { background: var(--warn); }
      .toast-x {
        border: 0; background: transparent; color: var(--muted); font-size: 17px;
        line-height: 1; padding: 2px 4px; cursor: pointer; border-radius: 6px;
      }
      .toast-x:hover { color: var(--text); }
    `,
  ],
})
export class ToastComponent {
  protected readonly toast = inject(ToastService);
}
