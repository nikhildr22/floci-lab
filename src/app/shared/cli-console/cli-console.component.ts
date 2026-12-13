import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { WorkspaceUi } from '../../core/workspace-ui.service';
import { IconComponent } from '../icon/icon.component';

type Tone = 'command' | 'info' | 'error' | 'muted';

interface CliLine {
  text: string;
  tone: Tone;
}

const SUGGESTIONS = ['help', 'floci status', 'floci apps', 'floci inspect hello-lab'] as const;

@Component({
  selector: 'app-cli-console',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cli card">
      <div class="cli-head">
        <span class="section-label"><app-icon name="terminal" /> CLI</span>
        <span class="muted tiny">Floci + az subset — type <code class="mono">help</code></span>
        <span class="spacer"></span>
        <button class="btn ghost small" type="button" (click)="clearTranscript()" [disabled]="lines().length === 0">
          Clear
        </button>
      </div>

      <div class="transcript mono" #body tabindex="0" aria-label="CLI transcript">
        @for (line of lines(); track $index) {
          <div class="line line-{{ line.tone }}">{{ line.text }}</div>
        }
      </div>

      <div class="chips">
        @for (suggestion of suggestions; track suggestion) {
          <button class="chip" type="button" [disabled]="busy()" (click)="runSuggestion(suggestion)">
            {{ suggestion }}
          </button>
        }
      </div>

      <form class="prompt" (submit)="submit($event)">
        <span class="prompt-sign mono" aria-hidden="true">$</span>
        <input
          #inputEl
          class="prompt-input mono"
          type="text"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="floci status"
          aria-label="CLI command"
          [value]="inputValue()"
          (input)="onInput($event)"
          (keydown)="onKeydown($event)"
        />
        <button class="btn primary small" type="submit" [disabled]="busy() || !inputValue().trim()">
          Run
        </button>
      </form>
      <p class="muted tiny hint">↑ / ↓ recall earlier commands · <code class="mono">clear</code> empties the transcript</p>
    </div>
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .cli { overflow: hidden; }
      .cli-head { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; padding: 11px 12px 9px; }
      .cli-head .section-label { display: inline-flex; align-items: center; gap: 6px; }
      .transcript {
        margin: 0 12px; height: 190px; overflow: auto; padding: 11px 12px;
        border-radius: var(--radius-sm); border: 1px solid var(--line);
        background: linear-gradient(180deg, #050b12, #04070c);
        font-size: 12px; line-height: 1.65; scrollbar-gutter: stable;
      }
      .line { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--text-soft); }
      .line-command { color: var(--accent); font-weight: 650; }
      .line-error { color: #ff9aa5; }
      .line-muted { color: var(--muted); }
      .chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 12px 0; }
      .prompt {
        display: flex; align-items: center; gap: 8px;
        margin: 10px 12px 0; padding: 6px 6px 6px 11px;
        border: 1px solid var(--line-strong); border-radius: var(--radius-sm);
        background: rgba(4, 9, 15, 0.55);
      }
      .prompt-sign { color: var(--accent); font-weight: 700; }
      .prompt-input {
        flex: 1 1 auto; min-width: 0; background: transparent; border: 0; outline: none;
        color: var(--text); font-size: 12.5px; padding: 4px 0;
      }
      .prompt-input:focus { outline: none; }
      .prompt:focus-within { border-color: var(--accent-line); box-shadow: 0 0 0 3px rgba(76, 194, 255, 0.1); }
      .prompt-input::placeholder { color: var(--muted-2); }
      .hint { padding: 7px 14px 11px; margin: 0; }
    `,
  ],
})
export class CliConsoleComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);

  protected readonly suggestions: readonly string[] = SUGGESTIONS;

  protected readonly lines = signal<CliLine[]>([
    { text: 'Floci CLI — try `help` or a suggestion below.', tone: 'muted' },
  ]);
  protected readonly inputValue = signal('');
  protected readonly busy = signal(false);

  private readonly body = viewChild<ElementRef<HTMLDivElement>>('body');
  private readonly inputEl = viewChild<ElementRef<HTMLInputElement>>('inputEl');

  private history: string[] = [];
  private historyIndex: number | null = null;
  private draft = '';

  constructor() {
    effect(() => {
      this.lines();
      requestAnimationFrame(() => {
        const el = this.body()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight;
      });
    });

    effect(() => {
      const prefill = this.ui.cliPrefill();
      if (!prefill) return;
      queueMicrotask(() => {
        const cmd = this.ui.consumeCliPrefill();
        if (cmd) void this.runCommand(cmd);
      });
    });
  }

  protected onInput(event: Event): void {
    this.inputValue.set((event.target as HTMLInputElement).value);
    if (this.historyIndex !== null) {
      this.historyIndex = null;
      this.draft = '';
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.recall(-1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.recall(1);
    }
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const cmd = this.inputValue().trim();
    if (!cmd || this.busy()) return;
    void this.runCommand(cmd);
  }

  protected runSuggestion(suggestion: string): void {
    if (this.busy()) return;
    this.inputValue.set(suggestion);
    void this.runCommand(suggestion);
  }

  protected clearTranscript(): void {
    this.lines.set([]);
  }

  private recall(direction: 1 | -1): void {
    if (this.history.length === 0) return;
    if (this.historyIndex === null) {
      if (direction > 0) return;
      this.draft = this.inputValue();
      this.historyIndex = this.history.length - 1;
    } else if (direction < 0) {
      this.historyIndex = Math.max(0, this.historyIndex - 1);
    } else {
      this.historyIndex += 1;
      if (this.historyIndex >= this.history.length) {
        this.historyIndex = null;
        this.setInput(this.draft);
        this.draft = '';
        return;
      }
    }
    const cmd = this.history[this.historyIndex] ?? '';
    this.setInput(cmd);
  }

  private setInput(value: string): void {
    this.inputValue.set(value);
    requestAnimationFrame(() => {
      const el = this.inputEl()?.nativeElement;
      if (el) {
        el.focus();
        const end = el.value.length;
        try {
          el.setSelectionRange(end, end);
        } catch {
          /* caret placement is best-effort */
        }
      }
    });
  }

  private append(newLines: CliLine[]): void {
    if (newLines.length === 0) return;
    this.lines.update((lines) => [...lines, ...newLines]);
  }

  private async runCommand(raw: string): Promise<void> {
    const cmd = raw.trim();
    if (!cmd || this.busy()) return;

    this.busy.set(true);
    this.historyIndex = null;
    this.draft = '';
    if (this.history[this.history.length - 1] !== cmd) {
      this.history = [...this.history, cmd];
    }
    this.inputValue.set('');
    this.append([{ text: `$ ${cmd}`, tone: 'command' }]);

    try {
      if (cmd === 'clear') {
        this.lines.set([]);
        return;
      }
      const result = await this.store.cli(cmd);
      if (result.lines.length > 0) {
        const tone: Tone = result.exitCode !== 0 ? 'error' : 'info';
        this.append(result.lines.map((text) => ({ text, tone })));
      } else if (result.exitCode !== 0) {
        this.append([{ text: 'Command failed (see terminal below for details).', tone: 'error' }]);
      } else {
        this.append([{ text: '(no output)', tone: 'muted' }]);
      }
    } catch {
      this.append([{ text: 'Command failed (see terminal below for details).', tone: 'error' }]);
    } finally {
      this.busy.set(false);
      const el = this.inputEl()?.nativeElement;
      el?.focus();
    }
  }
}
