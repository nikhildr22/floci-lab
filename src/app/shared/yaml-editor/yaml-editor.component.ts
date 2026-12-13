import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { ToastService } from '../../core/toast.service';
import { WorkspaceUi } from '../../core/workspace-ui.service';
import { IconComponent } from '../icon/icon.component';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Single-pass tokenizer over escaped HTML. Alternative order matters:
 * comments, $(vars), quoted strings, YAML keys (start-of-line `key:`),
 * then bare numbers. Because `replace` scans left-to-right and never
 * re-scans its own output, spans we insert cannot be re-matched.
 */
const TOKEN =
  /(#.*$)|(\$\([^)]+\))|("[^"\n]*"|'[^'\n]*')|(^[ \t]*-?[ \t]*)([A-Za-z_][\w.-]*)([ \t]*:)|(\b\d+(?:\.\d+)?\b)/gm;

function highlightYaml(escaped: string): string {
  return escaped.replace(
    TOKEN,
    (
      _match: string,
      comment: string | undefined,
      variable: string | undefined,
      str: string | undefined,
      indent: string | undefined,
      key: string | undefined,
      colon: string | undefined,
      num: string | undefined,
    ) => {
      if (comment !== undefined) return `<span class="hl-com">${comment}</span>`;
      if (variable !== undefined) return `<span class="hl-var">${variable}</span>`;
      if (str !== undefined) return `<span class="hl-str">${str}</span>`;
      if (key !== undefined) return `${indent ?? ''}<span class="hl-key">${key}</span>${colon ?? ''}`;
      if (num !== undefined) return `<span class="hl-num">${num}</span>`;
      return _match;
    },
  );
}

@Component({
  selector: 'app-yaml-editor',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="editor card">
      <div class="toolbar">
        <span class="file-label mono">
          <app-icon name="list" />
          azure-pipelines.yml
        </span>
        <span class="badge mono">{{ charCount() }} chars · {{ lineCount() }} lines</span>
        <span class="spacer"></span>
        <button class="btn ghost small" type="button" (click)="copyYaml()" title="Copy YAML to clipboard">
          <app-icon name="copy" /> Copy
        </button>
        <button
          class="btn primary small"
          type="button"
          (click)="run()"
          [disabled]="store.running() || store.busy()"
        >
          <app-icon name="play" />
          {{ store.running() ? 'Running…' : 'Run pipeline' }}
        </button>
      </div>

      <div class="editor-shell">
        <div class="gutter" aria-hidden="true">
          <div class="gutter-inner" #gutterInner>
            @for (n of lineNumbers(); track n) {
              <div class="gutter-line">{{ n }}</div>
            }
          </div>
        </div>
        <div class="code-stack">
          <pre #pre class="code-pre" aria-hidden="true"><code [innerHTML]="highlighted()"></code></pre>
          <textarea
            #ta
            class="code-input"
            wrap="off"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            aria-label="Pipeline YAML editor"
            [value]="store.yaml()"
            (input)="onInput($event)"
            (keydown)="onKeydown($event)"
            (scroll)="onScroll($event)"
          ></textarea>
        </div>
      </div>

      @if (store.run(); as run) {
        @if (run.error) {
          <p class="callout bad editor-error" role="alert">
            <strong>Last run failed.</strong> {{ run.error }}
          </p>
        }
      }
    </div>
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .editor { overflow: hidden; }
      .toolbar {
        display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
        padding: 10px 12px; border-bottom: 1px solid var(--line);
        background: rgba(255, 255, 255, 0.02);
      }
      .file-label {
        display: inline-flex; align-items: center; gap: 7px;
        font-size: 12px; font-weight: 650; color: var(--text-soft);
      }
      .editor-shell {
        display: flex; height: clamp(260px, 40vh, 380px);
        background: #050b12; min-width: 0;
      }
      .gutter {
        flex: 0 0 44px; overflow: hidden; height: 100%;
        border-right: 1px solid var(--line); background: rgba(255, 255, 255, 0.015);
        padding-top: 12px; text-align: right;
      }
      .gutter-inner { will-change: transform; }
      .gutter-line {
        font-family: var(--font-mono); font-size: 12.5px; line-height: 1.65;
        color: var(--muted-2); padding-right: 10px; height: 20.625px;
      }
      .code-stack { position: relative; flex: 1 1 auto; min-width: 0; min-height: 0; }
      .code-pre,
      .code-input {
        position: absolute; inset: 0; margin: 0;
        padding: 12px 14px 32px;
        font-family: var(--font-mono); font-size: 12.5px; line-height: 1.65;
        tab-size: 2; white-space: pre;
      }
      .code-pre {
        overflow: hidden; pointer-events: none; color: var(--text-soft);
      }
      .code-pre code { font-family: inherit; }
      .code-input {
        width: 100%; height: 100%; overflow: auto; resize: none;
        background: transparent; color: transparent; caret-color: var(--accent);
        border: 0; outline: none;
      }
      .code-input:focus { outline: none; box-shadow: inset 0 0 0 1px var(--accent-line); }
      .code-input::selection { background: rgba(76, 194, 255, 0.28); color: transparent; }
      .hl-key { color: #8ddcff; font-weight: 650; }
      .hl-str { color: #ffd479; }
      .hl-com { color: var(--muted-2); font-style: italic; }
      .hl-var { color: #c4b5fd; font-weight: 650; }
      .hl-num { color: #ff9e7a; }
      .hl-flash {
        background: rgba(76, 194, 255, 0.22); border-radius: 3px;
        box-shadow: inset 2px 0 0 var(--accent);
      }
      .editor-error { margin: 10px 12px 12px; }
    `,
  ],
})
export class YamlEditorComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);
  private readonly toast = inject(ToastService);

  private readonly ta = viewChild<ElementRef<HTMLTextAreaElement>>('ta');
  private readonly pre = viewChild<ElementRef<HTMLPreElement>>('pre');
  private readonly gutterInner = viewChild<ElementRef<HTMLDivElement>>('gutterInner');

  private readonly flashLine = signal<number | null>(null);
  private lastFocusAt = 0;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly charCount = computed(() => this.store.yaml().length);
  protected readonly lineCount = computed(() => this.store.yaml().split('\n').length);
  protected readonly lineNumbers = computed(() =>
    Array.from({ length: this.lineCount() }, (_, i) => i + 1),
  );

  protected readonly highlighted = computed(() => {
    const html = highlightYaml(escapeHtml(this.store.yaml()));
    const flash = this.flashLine();
    if (flash === null) return html;
    const lines = html.split('\n');
    const target = lines[flash];
    if (target === undefined) return html;
    lines[flash] = `<span class="hl-flash">${target === '' ? ' ' : target}</span>`;
    return lines.join('\n');
  });

  constructor() {
    effect(() => {
      const focus = this.ui.yamlFocus();
      if (!focus || focus.at === this.lastFocusAt) return;
      this.lastFocusAt = focus.at;
      const marker = focus.marker;
      untracked(() => this.applyFocus(marker));
    });
  }

  protected onInput(event: Event): void {
    this.store.yaml.set((event.target as HTMLTextAreaElement).value);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const ta = event.target as HTMLTextAreaElement;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    const next = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`;
    this.store.yaml.set(next);
    const caret = start + 2;
    requestAnimationFrame(() => {
      ta.setSelectionRange(caret, caret);
      this.syncScroll(ta);
    });
  }

  protected onScroll(event: Event): void {
    this.syncScroll(event.target as HTMLTextAreaElement);
  }

  protected async run(): Promise<void> {
    try {
      await this.store.runPipeline();
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async copyYaml(): Promise<void> {
    const text = this.store.yaml();
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      this.toast.show('YAML copied to clipboard.', 'good');
      return;
    } catch {
      /* fall through to the legacy fallback */
    }
    const ta = this.ta()?.nativeElement;
    try {
      if (ta) {
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        if (ok) {
          this.toast.show('YAML copied to clipboard.', 'good');
          return;
        }
      }
    } catch {
      /* ignore — reported below */
    }
    this.toast.show('Copy failed — select the YAML and copy it manually.', 'warn');
  }

  private syncScroll(ta: HTMLTextAreaElement): void {
    const pre = this.pre()?.nativeElement;
    if (pre) {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    }
    const gutter = this.gutterInner()?.nativeElement;
    if (gutter) gutter.style.transform = `translateY(${-ta.scrollTop}px)`;
  }

  private applyFocus(marker: string): void {
    requestAnimationFrame(() => {
      const ta = this.ta()?.nativeElement;
      if (!ta) return;
      const yaml = untracked(() => this.store.yaml());
      const lines = yaml.split('\n');
      let index = marker ? lines.findIndex((line) => line.includes(marker)) : 0;
      if (index < 0) index = 0;
      const line = lines[index] ?? '';
      let start = 0;
      for (let i = 0; i < index; i++) start += (lines[i] ?? '').length + 1;
      const end = start + line.length;

      ta.focus();
      try {
        ta.setSelectionRange(start, end);
      } catch {
        /* selection unsupported — scrolling still helps */
      }
      const parsed = parseFloat(getComputedStyle(ta).lineHeight);
      const lineHeight = Number.isFinite(parsed) && parsed > 0 ? parsed : 20.625;
      ta.scrollTop = Math.max(0, index * lineHeight - lineHeight * 2);
      ta.scrollLeft = 0;
      this.syncScroll(ta);

      this.flashLine.set(index);
      if (this.flashTimer !== null) clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => this.flashLine.set(null), 1500);
    });
  }
}
