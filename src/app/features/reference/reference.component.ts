import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
  type WritableSignal,
} from '@angular/core';
import type { ReferenceCard, ReferenceSection } from '../../core/models';
import { REFERENCE } from '../../data/reference';
import { IconComponent } from '../../shared/icon/icon.component';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatInline(raw: string): string {
  const codes: string[] = [];
  let out = escapeHtml(raw).replace(/`([^`]+)`/g, (_match: string, code: string) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_match: string, index: string) => {
    return `<code>${codes[Number(index)] ?? ''}</code>`;
  });
}

/** Escapes first, then restores only <code>, <strong>, and <em> plus p/ul/li/br and ### headings. */
function formatRich(raw: string | undefined | null): string {
  if (!raw) return '';
  const blocks = raw.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  const html: string[] = [];
  for (const block of blocks) {
    if (!block.trim()) continue;
    let paragraph: string[] = [];
    let list: string[] = [];
    const flushParagraph = (): void => {
      if (paragraph.length) {
        html.push(`<p>${paragraph.map((line) => formatInline(line)).join('<br>')}</p>`);
        paragraph = [];
      }
    };
    const flushList = (): void => {
      if (list.length) {
        html.push(`<ul>${list.join('')}</ul>`);
        list = [];
      }
    };
    for (const line of block.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushParagraph();
        flushList();
        continue;
      }
      if (trimmed.startsWith('### ')) {
        flushParagraph();
        flushList();
        html.push(`<p><strong>${formatInline(trimmed.slice(4))}</strong></p>`);
        continue;
      }
      if (trimmed.startsWith('- ')) {
        flushParagraph();
        list.push(`<li>${formatInline(trimmed.slice(2))}</li>`);
        continue;
      }
      flushList();
      paragraph.push(line);
    }
    flushParagraph();
    flushList();
  }
  return html.join('');
}

function extractCodeLines(body: string): string[] {
  const lines: string[] = [];
  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim().replace(/^-\s+/, '');
    if (!trimmed || trimmed.startsWith('###')) continue;
    const backtickTokens = Array.from(trimmed.matchAll(/`([^`]+)`/g), (match) => match[1] ?? '');
    if (backtickTokens.length) {
      for (const token of backtickTokens) {
        if (token && !lines.includes(token)) lines.push(token);
      }
      continue;
    }
    const looksLikeCommand = /^(az|floci|curl|dotnet|zip|git)\b/.test(trimmed);
    const looksIndented = /^\s{2,}\S/.test(line);
    if ((looksLikeCommand || looksIndented) && !lines.includes(trimmed)) {
      lines.push(trimmed);
    }
  }
  return lines;
}

@Component({
  selector: 'app-reference',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <div class="head">
        <div>
          <p class="section-label">Reference</p>
          <h2>Cheat sheets</h2>
          <p class="muted small head-copy">
            The Floci contract, the pipeline subset, the error decoder, and the CLI — searchable, no lab required.
          </p>
        </div>
        <span class="badge accent">{{ totalCards() }} cards</span>
      </div>

      <label class="field search-field">
        <span class="field-label">Search reference</span>
        <span class="search-row">
          <app-icon name="search" class="search-icon" />
          <input
            class="input"
            type="search"
            placeholder="Try “scriptRoot”, “503”, “swap”, “secret”…"
            [value]="query()"
            (input)="setFromEvent(query, $event)"
          />
          @if (query()) {
            <button type="button" class="btn ghost small" (click)="query.set('')">Clear</button>
          }
        </span>
      </label>

      @if (filteredSections().length) {
        <div class="sections">
          @for (section of filteredSections(); track section.id) {
            <section class="card ref-section">
              <button
                type="button"
                class="section-head"
                [class.is-open]="isSectionOpen(section)"
                [attr.aria-expanded]="isSectionOpen(section)"
                (click)="toggleSection(section)"
              >
                <span class="icon-wrap"><app-icon [name]="section.icon" /></span>
                <span class="section-head-main">
                  <span class="section-title">{{ section.title }}</span>
                  <span class="muted small">{{ section.cards.length }} cards</span>
                </span>
                <span class="chev"><app-icon name="chevron" /></span>
              </button>

              @if (isSectionOpen(section)) {
                <div class="cards">
                  @for (card of section.cards; track card.id) {
                    <article class="ref-card">
                      <div class="card-head">
                        <button
                          type="button"
                          class="card-toggle"
                          [attr.aria-expanded]="isCardExpanded(card)"
                          (click)="toggleCard(card)"
                        >
                          <span class="card-icon"><app-icon [name]="card.icon" /></span>
                          <span class="card-head-main">
                            <span class="card-title">{{ card.title }}</span>
                            <span class="card-summary">{{ card.summary }}</span>
                          </span>
                          <span class="chev small-chev"><app-icon name="chevron" /></span>
                        </button>
                        @if (hasCode(card)) {
                          <span class="copy-wrap">
                            <button
                              type="button"
                              class="btn ghost icon small"
                              title="Copy code lines"
                              [attr.aria-label]="'Copy code lines from ' + card.title"
                              (click)="copyCard(card)"
                            >
                              <app-icon name="copy" />
                            </button>
                            @if (copiedId() === card.id) {
                              <span class="badge good">Copied</span>
                            }
                          </span>
                        }
                      </div>

                      @if (isCardExpanded(card)) {
                        <div class="rich" [innerHTML]="richText(card.body)"></div>
                      }
                    </article>
                  }
                </div>
              }
            </section>
          }
        </div>
      } @else {
        <div class="callout warn">
          <strong>No matches.</strong> Nothing in the reference mentions “{{ query() }}”. Try a shorter term like
          <code>swap</code>, <code>503</code>, or <code>publish</code>.
        </div>
      }
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .panel { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
      .head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
      .head h2 { font-size: 24px; margin-top: 3px; }
      .head-copy { margin-top: 5px; max-width: 52ch; }
      .search-field { gap: 7px; }
      .search-row { display: flex; align-items: center; gap: 8px; }
      .search-icon { color: var(--muted-2); font-size: 16px; flex: 0 0 auto; }
      .sections { display: flex; flex-direction: column; gap: 12px; }
      .ref-section { overflow: hidden; }
      .section-head { display: flex; align-items: center; gap: 11px; width: 100%; padding: 13px 14px; border: 0; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .section-head:hover { background: rgba(255, 255, 255, 0.03); }
      .icon-wrap { display: grid; place-items: center; width: 38px; height: 38px; flex: 0 0 38px; border-radius: 10px; border: 1px solid var(--accent-line); background: var(--accent-soft); color: var(--accent); font-size: 19px; }
      .section-head-main { display: flex; flex-direction: column; gap: 2px; flex: 1 1 auto; min-width: 0; }
      .section-title { font-weight: 680; font-size: 15px; }
      .chev { display: inline-flex; color: var(--muted); transition: transform 0.18s ease; flex: 0 0 auto; }
      .section-head.is-open .chev { transform: rotate(180deg); }
      .cards { display: flex; flex-direction: column; gap: 9px; padding: 0 12px 12px; }
      .ref-card { border: 1px solid var(--line); border-radius: var(--radius-sm); background: rgba(255, 255, 255, 0.02); padding: 10px 11px; }
      .card-head { display: flex; align-items: flex-start; gap: 8px; }
      .card-toggle { display: flex; align-items: flex-start; gap: 10px; flex: 1 1 auto; min-width: 0; padding: 2px; border: 0; background: transparent; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .card-icon { display: grid; place-items: center; width: 32px; height: 32px; flex: 0 0 32px; border-radius: 9px; border: 1px solid var(--line-strong); background: rgba(255, 255, 255, 0.03); color: var(--accent); font-size: 16px; margin-top: 1px; }
      .card-head-main { display: flex; flex-direction: column; gap: 3px; flex: 1 1 auto; min-width: 0; }
      .card-title { font-weight: 650; font-size: 13.5px; }
      .card-summary { color: var(--muted); font-size: 12px; line-height: 1.5; }
      .small-chev { margin-top: 5px; font-size: 13px; }
      .card-toggle[aria-expanded='true'] .chev { transform: rotate(180deg); }
      .copy-wrap { display: inline-flex; align-items: center; gap: 6px; flex: 0 0 auto; }
      .rich { color: var(--text-soft); font-size: 13px; line-height: 1.65; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); overflow-wrap: break-word; }
      :host ::ng-deep .rich p { margin: 0 0 9px; }
      :host ::ng-deep .rich p:last-child { margin-bottom: 0; }
      :host ::ng-deep .rich ul { margin: 0 0 9px; padding-left: 20px; }
      :host ::ng-deep .rich li { margin: 4px 0; }
      :host ::ng-deep .rich code { background: rgba(77, 169, 245, 0.1); border: 1px solid rgba(77, 169, 245, 0.18); border-radius: 5px; padding: 1px 5px; color: var(--accent); font-family: var(--font-mono); font-size: 0.92em; overflow-wrap: anywhere; }
    `,
  ],
})
export class ReferenceComponent {
  protected readonly query = signal('');
  protected readonly openSections = signal<ReadonlySet<string>>(
    new Set(REFERENCE[0] ? [REFERENCE[0].id] : []),
  );
  protected readonly expandedCards = signal<ReadonlySet<string>>(new Set());
  protected readonly copiedId = signal<string | null>(null);

  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly totalCards = computed(() =>
    REFERENCE.reduce((sum, section) => sum + section.cards.length, 0),
  );

  protected readonly filteredSections = computed<ReferenceSection[]>(() => {
    const needle = this.query().trim().toLowerCase();
    if (!needle) return REFERENCE;
    return REFERENCE.map((section) => ({
      ...section,
      cards: section.cards.filter((card) =>
        `${card.title} ${card.summary} ${card.body}`.toLowerCase().includes(needle),
      ),
    })).filter((section) => section.cards.length > 0);
  });

  protected richText(text: string | undefined | null): string {
    return formatRich(text);
  }

  protected setFromEvent(target: WritableSignal<string>, event: Event): void {
    target.set((event.target as HTMLInputElement).value);
  }

  protected isSectionOpen(section: ReferenceSection): boolean {
    if (this.query().trim()) return true;
    return this.openSections().has(section.id);
  }

  protected toggleSection(section: ReferenceSection): void {
    this.openSections.update((current) => {
      const next = new Set(current);
      if (next.has(section.id)) {
        next.delete(section.id);
      } else {
        next.add(section.id);
      }
      return next;
    });
  }

  protected isCardExpanded(card: ReferenceCard): boolean {
    return this.expandedCards().has(card.id);
  }

  protected toggleCard(card: ReferenceCard): void {
    this.expandedCards.update((current) => {
      const next = new Set(current);
      if (next.has(card.id)) {
        next.delete(card.id);
      } else {
        next.add(card.id);
      }
      return next;
    });
  }

  protected hasCode(card: ReferenceCard): boolean {
    return extractCodeLines(card.body).length > 0;
  }

  protected async copyCard(card: ReferenceCard): Promise<void> {
    const lines = extractCodeLines(card.body);
    const text = lines.length ? lines.join('\n') : card.body;
    if (!text || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(text);
      this.copiedId.set(card.id);
      if (this.copyTimer !== null) clearTimeout(this.copyTimer);
      const copied = card.id;
      this.copyTimer = setTimeout(() => {
        if (this.copiedId() === copied) this.copiedId.set(null);
        this.copyTimer = null;
      }, 1800);
    } catch {
      /* Clipboard unavailable (permissions/insecure context) — ignore per spec. */
    }
  }
}
