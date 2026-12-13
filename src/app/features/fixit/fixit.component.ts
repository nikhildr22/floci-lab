import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { WorkspaceUi } from '../../core/workspace-ui.service';
import { ProgressStore } from '../../core/progress.service';
import { ToastService } from '../../core/toast.service';
import type { Challenge } from '../../core/models';
import { CHALLENGES } from '../../data/challenges';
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

/** Escapes first, then restores only <code>, <strong>, and <em> plus p/ul/li/br structure. */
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

@Component({
  selector: 'app-fixit',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <div class="head">
        <div>
          <p class="section-label">Fix it</p>
          <h2>Broken labs, your move</h2>
          <p class="muted small head-copy">
            Open a scenario, read the symptom, fix the lab or pipeline, and watch the goal checks turn green.
          </p>
        </div>
        <div class="progress-wrap">
          <span class="badge accent">{{ solvedCount() }}/{{ challenges.length }} solved</span>
          <div
            class="bar"
            role="progressbar"
            aria-label="Challenges solved"
            [attr.aria-valuenow]="progressPct()"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <span [style.width.%]="progressPct()"></span>
          </div>
        </div>
      </div>

      @if (store.state() === null) {
        <div class="callout warn" role="status">
          <strong>{{ store.apiOnline() === false ? 'Lab API offline.' : 'Connecting to the lab…' }}</strong>
          Start the API on port 5080 with <code>npm run api</code>. Goal checks need the live lab state.
        </div>
      }

      @if (challenge(); as current) {
        <div class="player card">
          <div class="player-top">
            <button type="button" class="btn ghost small" (click)="backToList()">
              <app-icon name="back" /> All challenges
            </button>
            <span class="spacer"></span>
            @if (progress.isChallengeDone(current.id)) {
              <span class="badge good"><app-icon name="check" /> Solved</span>
            } @else if (attemptsFor(current.id)) {
              <span class="badge">{{ attemptsFor(current.id) }} attempts</span>
            }
          </div>

          <div class="challenge-head">
            <span class="icon-wrap"><app-icon [name]="current.icon" /></span>
            <div class="challenge-titles">
              <h3>{{ current.title }}</h3>
              <div class="badges">
                <span class="badge accent">{{ current.theme }}</span>
                <span class="badge level-badge">{{ current.level }}</span>
              </div>
            </div>
          </div>

          <div class="callout warn symptom">
            <strong>Symptom</strong>
            <div class="rich" [innerHTML]="richText(current.symptom)"></div>
          </div>

          <div class="goal-block">
            <div class="goal-head">
              <p class="section-label">Goal</p>
              @if (checking()) {
                <span class="badge accent">Checking…</span>
              }
            </div>
            @if (hasGoalResults() && store.checkResults(); as results) {
              <ul class="check-list" aria-label="Goal check results">
                @for (result of results; track result.label) {
                  <li class="check-item" [class.pass]="result.passed" [class.fail]="!result.passed">
                    <span class="check-mark">{{ result.passed ? '✓' : '✕' }}</span>
                    <span>
                      <span>{{ result.label }}</span>
                      @if (result.detail) {
                        <span class="check-detail">{{ result.detail }}</span>
                      }
                    </span>
                  </li>
                }
              </ul>
            } @else {
              <div class="feedback">
                {{ checking() ? 'Evaluating the goal against the live lab…' : 'The goal re-checks automatically when the lab state or YAML changes.' }}
              </div>
            }
            <p class="muted small">Edit the pipeline, fix resources in the dock, run it, then keep going until every goal item passes.</p>
          </div>

          @if (current.hints.length) {
            <div class="hints">
              <p class="section-label">Hints ({{ hintsShown() }}/{{ current.hints.length }})</p>
              @for (hint of current.hints; track hint; let i = $index) {
                @if (i < hintsShown()) {
                  <div class="callout info">
                    <strong>Hint {{ i + 1 }}:</strong>
                    <span [innerHTML]="richText(hint)"></span>
                  </div>
                }
              }
              <div class="actions">
                <button
                  type="button"
                  class="btn small"
                  [disabled]="hintsShown() >= current.hints.length"
                  (click)="revealHint()"
                >
                  <app-icon name="alert" /> Show a hint
                </button>
              </div>
            </div>
          }

          @if (solutionShown()) {
            <div class="solution">
              <p class="section-label">Solution steps</p>
              <ol class="solution-steps">
                @for (stepText of current.solution.text; track $index) {
                  <li><span [innerHTML]="richText(stepText)"></span></li>
                }
              </ol>
              <p class="muted small">The solution environment is loaded — run the pipeline from the Pipeline dock to apply it.</p>
            </div>
          }

          @if (solvedCurrent()) {
            <div class="callout good solved-banner" role="status">
              <p><strong>Solved.</strong> Every goal check passes.</p>
              <div class="rich explain" [innerHTML]="richText(current.explain)"></div>
              <div class="actions">
                @if (nextChallenge(); as next) {
                  <button type="button" class="btn primary small" (click)="openChallenge(next)">
                    Next challenge: {{ next.title }} <app-icon name="arrow" />
                  </button>
                }
                <button type="button" class="btn small" (click)="backToList()">Back to challenges</button>
              </div>
            </div>
          }

          <div class="actions footer-actions">
            <button
              type="button"
              class="btn primary"
              [disabled]="store.busy() || store.running() || checking() || store.state() === null"
              (click)="manualRecheck()"
            >
              <app-icon name="refresh" /> {{ checking() ? 'Checking…' : 'Re-check goal' }}
            </button>
            <button type="button" class="btn ghost small" (click)="ui.openDock('pipeline')">
              <app-icon name="list" /> Open pipeline
            </button>
            <span class="spacer"></span>
            <button
              type="button"
              class="btn danger small"
              [disabled]="store.busy() || store.running() || store.state() === null"
              (click)="loadSolution()"
            >
              Load solution
            </button>
          </div>
        </div>
      } @else {
        <div class="challenge-list">
          @for (item of challenges; track item.id) {
            <button type="button" class="item card" (click)="openChallenge(item)">
              <span class="icon-wrap"><app-icon [name]="item.icon" /></span>
              <span class="item-main">
                <span class="item-title-row">
                  <span class="item-title">{{ item.title }}</span>
                  <span class="badge accent">{{ item.theme }}</span>
                  <span class="badge level-badge">{{ item.level }}</span>
                  @if (progress.isChallengeDone(item.id)) {
                    <span class="badge good"><app-icon name="check" /> Solved</span>
                  } @else if (attemptsFor(item.id)) {
                    <span class="badge">{{ attemptsFor(item.id) }} attempts</span>
                  }
                </span>
                <span class="item-blurb">{{ item.blurb }}</span>
              </span>
              <span class="start">{{ progress.isChallengeDone(item.id) ? 'Replay' : 'Open' }} <app-icon name="arrow" /></span>
            </button>
          } @empty {
            <div class="callout info">No challenges are available yet.</div>
          }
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
      .head-copy { margin-top: 5px; max-width: 48ch; }
      .progress-wrap { display: flex; flex-direction: column; gap: 8px; align-items: flex-end; min-width: 168px; }
      .bar { width: 168px; max-width: 100%; height: 8px; border-radius: 999px; border: 1px solid var(--line-strong); background: rgba(255, 255, 255, 0.04); overflow: hidden; }
      .bar span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-strong), var(--accent)); transition: width 0.35s ease; }
      .challenge-list { display: flex; flex-direction: column; gap: 10px; }
      .item { display: flex; gap: 12px; align-items: flex-start; width: 100%; padding: 13px; text-align: left; cursor: pointer; color: var(--text); font: inherit; transition: border-color 0.16s ease, transform 0.16s ease; }
      .item:hover { border-color: var(--warn-line); transform: translateY(-1px); }
      .icon-wrap { display: grid; place-items: center; width: 40px; height: 40px; flex: 0 0 40px; border-radius: 11px; border: 1px solid var(--warn-line); background: var(--warn-soft); color: var(--warn); font-size: 20px; }
      .item-main { display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; min-width: 0; }
      .item-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .item-title { font-weight: 680; font-size: 15px; }
      .level-badge { text-transform: uppercase; }
      .item-blurb { color: var(--text-soft); font-size: 12.5px; line-height: 1.5; }
      .start { display: inline-flex; align-items: center; gap: 5px; color: var(--accent); font-size: 12px; font-weight: 700; white-space: nowrap; padding-top: 8px; }
      .player { display: flex; flex-direction: column; gap: 13px; padding: 16px; min-width: 0; }
      .player-top { display: flex; align-items: center; gap: 10px; }
      .challenge-head { display: flex; gap: 12px; align-items: flex-start; }
      .challenge-titles { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .challenge-titles h3 { font-size: 20px; }
      .badges { display: flex; gap: 6px; flex-wrap: wrap; }
      .rich { color: var(--text-soft); font-size: 13.5px; line-height: 1.62; margin-top: 5px; }
      :host ::ng-deep .rich p { margin: 0 0 9px; }
      :host ::ng-deep .rich p:last-child { margin-bottom: 0; }
      :host ::ng-deep .rich ul { margin: 0 0 9px; padding-left: 20px; }
      :host ::ng-deep .rich li { margin: 4px 0; }
      :host ::ng-deep .rich code { background: rgba(76, 194, 255, 0.1); border: 1px solid rgba(76, 194, 255, 0.18); border-radius: 5px; padding: 1px 5px; color: var(--accent); font-size: 0.92em; overflow-wrap: anywhere; }
      .symptom { display: block; }
      .goal-block, .hints, .solution { display: flex; flex-direction: column; gap: 9px; }
      .goal-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .check-detail { display: block; }
      .solution { padding: 13px; border: 1px solid var(--good-line); border-radius: var(--radius-md); background: var(--good-soft); }
      .solution-steps { margin: 0; padding-left: 22px; color: var(--text-soft); font-size: 13px; line-height: 1.6; display: flex; flex-direction: column; gap: 6px; }
      :host ::ng-deep .solution-steps code { background: rgba(76, 194, 255, 0.1); border-radius: 5px; padding: 1px 5px; color: var(--accent); font-family: var(--font-mono); font-size: 0.92em; }
      .solved-banner { display: flex; flex-direction: column; gap: 8px; }
      .explain.rich { margin-top: 0; }
      .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .footer-actions { border-top: 1px solid var(--line); padding-top: 12px; }
      @media (max-width: 560px) {
        .progress-wrap { align-items: stretch; width: 100%; }
        .bar { width: 100%; }
        .item { flex-wrap: wrap; }
        .start { padding-top: 0; }
      }
    `,
  ],
})
export class FixitComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);
  protected readonly progress = inject(ProgressStore);
  protected readonly toast = inject(ToastService);
  protected readonly challenges = CHALLENGES;

  protected readonly selectedId = signal<string | null>(null);
  protected readonly hintsShown = signal(0);
  protected readonly solutionShown = signal(false);
  protected readonly hasGoalResults = signal(false);
  protected readonly checking = signal(false);
  protected readonly activeRun = signal(0);

  private checkToken = 0;
  private lastAutoKey = '';

  protected readonly solvedCount = computed(() =>
    CHALLENGES.filter((item) => this.progress.solvedChallenges().has(item.id)).length,
  );
  protected readonly progressPct = computed(() =>
    CHALLENGES.length ? Math.round((this.solvedCount() / CHALLENGES.length) * 100) : 0,
  );
  protected readonly challenge = computed(() =>
    CHALLENGES.find((item) => item.id === this.selectedId()) ?? null,
  );
  protected readonly solvedCurrent = computed(() => {
    if (!this.hasGoalResults()) return false;
    const results = this.store.checkResults();
    return !!results?.length && results.every((result) => result.passed);
  });
  protected readonly nextChallenge = computed<Challenge | null>(() => {
    const current = this.challenge();
    if (!current) return null;
    const index = CHALLENGES.findIndex((item) => item.id === current.id);
    return CHALLENGES[index + 1] ?? null;
  });

  constructor() {
    effect((onCleanup) => {
      const current = this.challenge();
      if (!current) return;
      const version = this.store.state()?.version ?? null;
      const yaml = this.store.yaml();
      const runId = this.activeRun();
      if (version === null) return;
      const key = `${current.id}:${runId}:${version}:${yaml}`;
      if (key === this.lastAutoKey) return;
      this.lastAutoKey = key;
      const token = ++this.checkToken;
      const timer = setTimeout(() => {
        void this.runGoalCheck(current, runId, token);
      }, 350);
      onCleanup(() => clearTimeout(timer));
    });

    effect(() => {
      if (!this.solvedCurrent()) return;
      const current = this.challenge();
      if (current && !this.progress.isChallengeDone(current.id)) {
        this.progress.markChallenge(current.id);
        this.toast.show(`Challenge solved: ${current.title}`, 'good');
      }
    });
  }

  protected richText(text: string | undefined | null): string {
    return formatRich(text);
  }

  protected attemptsFor(id: string): number {
    return this.progress.challengeAttempts()[id] ?? 0;
  }

  protected openChallenge(item: Challenge): void {
    this.selectedId.set(item.id);
    this.hintsShown.set(0);
    this.solutionShown.set(false);
    this.hasGoalResults.set(false);
    this.checkToken++;
    this.activeRun.update((value) => value + 1);
    void this.store.setup(item.setup, item.yaml);
    this.ui.openDock('pipeline');
  }

  protected backToList(): void {
    this.selectedId.set(null);
    this.hintsShown.set(0);
    this.solutionShown.set(false);
    this.hasGoalResults.set(false);
    this.checkToken++;
    this.activeRun.update((value) => value + 1);
  }

  protected revealHint(): void {
    const current = this.challenge();
    if (!current) return;
    if (this.hintsShown() < current.hints.length) {
      this.hintsShown.update((value) => value + 1);
    }
  }

  protected manualRecheck(): void {
    const current = this.challenge();
    if (!current) return;
    this.progress.bumpChallengeAttempt(current.id);
    const token = ++this.checkToken;
    void this.runGoalCheck(current, this.activeRun(), token);
  }

  protected loadSolution(): void {
    const current = this.challenge();
    if (!current) return;
    this.solutionShown.set(true);
    this.hasGoalResults.set(false);
    this.checkToken++;
    this.activeRun.update((value) => value + 1);
    void this.store.setup(
      [...current.setup, ...(current.solution.ops ?? [])],
      current.solution.yaml ?? current.yaml,
    );
    this.ui.openDock('pipeline');
  }

  private async runGoalCheck(item: Challenge, runId: number, token: number): Promise<void> {
    if (token !== this.checkToken) return;
    this.checking.set(true);
    try {
      const results = await this.store.check(item.goal);
      if (token !== this.checkToken) return;
      if (runId !== this.activeRun() || this.challenge()?.id !== item.id) return;
      if (results) this.hasGoalResults.set(true);
    } finally {
      if (token === this.checkToken) this.checking.set(false);
    }
  }
}
