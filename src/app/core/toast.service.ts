import { Injectable, signal } from '@angular/core';

export type ToastTone = 'info' | 'good' | 'warn' | 'bad';

export interface ToastMessage {
  id: number;
  text: string;
  tone: ToastTone;
}

/**
 * Tiny transient-message store. One toast at a time, auto-dismissed.
 * The toast component renders whatever is currently in the signal.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly _message = signal<ToastMessage | null>(null);

  readonly message = this._message.asReadonly();

  private nextId = 1;
  private timer: ReturnType<typeof setTimeout> | null = null;

  show(text: string, tone: ToastTone = 'info'): void {
    const clean = text.trim();
    if (!clean) return;

    this.stopTimer();
    this._message.set({ id: this.nextId++, text: clean, tone });
    this.timer = setTimeout(
      () => {
        this._message.set(null);
        this.timer = null;
      },
      tone === 'bad' ? 6200 : 4200,
    );
  }

  clear(): void {
    this.stopTimer();
    this._message.set(null);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
