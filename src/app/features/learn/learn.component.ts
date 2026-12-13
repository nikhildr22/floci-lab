import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
  type WritableSignal,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { WorkspaceUi } from '../../core/workspace-ui.service';
import { ProgressStore } from '../../core/progress.service';
import { ToastService } from '../../core/toast.service';
import type {
  Check,
  InvokeResult,
  Lesson,
  LessonStep,
  LessonTaskCreateApp,
  LessonTaskSetSetting,
  LessonTaskInvoke,
  LessonTaskSwap,
  LessonTaskCli,
} from '../../core/models';
import { LESSONS } from '../../data/lessons';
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
  selector: 'app-learn',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel">
      <div class="head">
        <div>
          <p class="section-label">Learn</p>
          <h2>Learn Floci by doing it</h2>
          <p class="muted small head-copy">
            Short guided steps against the live lab: provision, build, deploy, secure, and operate.
          </p>
        </div>
        <div class="progress-wrap">
          <span class="badge accent">{{ completedCount() }}/{{ lessons.length }} lessons</span>
          <div
            class="bar"
            role="progressbar"
            aria-label="Lessons completed"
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
          Start the API on port 5080 with <code>npm run api</code>. Lesson actions stay disabled until it responds.
        </div>
      }

      @if (lesson(); as currentLesson) {
        <div class="player card">
          <div class="player-top">
            <button type="button" class="btn ghost small" (click)="backToList()">
              <app-icon name="back" /> Back to lessons
            </button>
            <span class="badge">{{ currentLesson.level }}</span>
          </div>

          <div class="dots" aria-label="Lesson steps">
            @for (stepItem of currentLesson.steps; track stepItem.id; let i = $index) {
              <span
                class="dot"
                [class.done]="finished() || i < stepIndex()"
                [class.active]="!finished() && i === stepIndex()"
                [attr.aria-current]="i === stepIndex() && !finished() ? 'step' : null"
                title="{{ stepItem.title }}"
              >
                @if (finished() || i < stepIndex()) {
                  ✓
                } @else {
                  {{ i + 1 }}
                }
              </span>
            }
          </div>

          @if (finished()) {
            <div class="done-banner">
              <span class="done-icon"><app-icon name="check" /></span>
              <h3>Lesson complete</h3>
              <p class="muted">You finished “{{ currentLesson.title }}”. The next lesson builds on the same lab.</p>
              <div class="actions center">
                <button type="button" class="btn" (click)="backToList()">Back to lessons</button>
                @if (nextLesson(); as next) {
                  <button type="button" class="btn primary" (click)="openLesson(next)">
                    Next lesson: {{ next.title }} <app-icon name="arrow" />
                  </button>
                }
              </div>
            </div>
          } @else if (step(); as currentStep) {
            <p class="section-label">Step {{ stepIndex() + 1 }} of {{ currentLesson.steps.length }}</p>
            <h3>{{ currentStep.title }}</h3>
            <div class="rich" [innerHTML]="richText(currentStep.text)"></div>

            @if (currentStep.tip) {
              <div class="callout info">
                <strong>Tip:</strong>
                <span [innerHTML]="richText(currentStep.tip)"></span>
              </div>
            }

            @if (createTask(); as task) {
              <div class="task">
                <p class="section-label">Your task — create the app</p>
                <div class="form-grid">
                  <label class="field">
                    <span class="field-label">App name</span>
                    <input class="input mono" [value]="draftName()" (input)="setFromEvent(draftName, $event)" />
                  </label>
                  <label class="field">
                    <span class="field-label">Stack</span>
                    <input class="input mono" [value]="draftStack()" (input)="setFromEvent(draftStack, $event)" />
                  </label>
                  <label class="field wide">
                    <span class="field-label">Script root</span>
                    <input class="input mono" [value]="draftScriptRoot()" (input)="setFromEvent(draftScriptRoot, $event)" />
                  </label>
                </div>
                <div class="actions">
                  <button
                    type="button"
                    class="btn primary"
                    [disabled]="actionDisabled() || !draftName().trim() || !draftStack().trim()"
                    (click)="createAppFromForm()"
                  >
                    <app-icon name="plus" /> Create app
                  </button>
                  <span class="muted small">
                    Runtime <code>{{ task.defaults.runtime ?? 'dotnet-isolated' }}</code>
                    @if (task.defaults.settings) {
                      · settings from the lesson defaults are applied too
                    }
                  </span>
                </div>
              </div>
            }

            @if (settingTask(); as task) {
              <div class="task">
                <p class="section-label">Your task — set a setting</p>
                <p class="muted small">
                  App: <code>{{ settingAppName() || '(no app yet)' }}</code>
                </p>
                <div class="form-grid">
                  <label class="field">
                    <span class="field-label">Key</span>
                    <input class="input mono" [value]="settingKey()" (input)="setFromEvent(settingKey, $event)" />
                  </label>
                  <label class="field">
                    <span class="field-label">Value</span>
                    <input
                      class="input mono"
                      [value]="settingValue()"
                      [placeholder]="task.placeholder ?? task.value ?? ''"
                      (input)="setFromEvent(settingValue, $event)"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  class="btn primary"
                  [disabled]="actionDisabled() || !settingAppName() || !settingKey().trim()"
                  (click)="saveSettingFromForm()"
                >
                  <app-icon name="settings" /> Save setting
                </button>
              </div>
            }

            @if (runPipelineTask()) {
              <div class="task">
                <p class="section-label">Your task — run the pipeline</p>
                <div class="actions">
                  <button type="button" class="btn primary" [disabled]="actionDisabled()" (click)="runPipelineFromTask()">
                    <app-icon name="play" /> Run pipeline
                  </button>
                  <span class="muted small">Opens the Pipeline dock and runs the current YAML.</span>
                </div>
              </div>
            }

            @if (editTask(); as task) {
              <div class="task">
                <p class="section-label">Your task — edit the YAML</p>
                <div class="actions">
                  <button type="button" class="btn primary" (click)="focusYamlFromTask()">
                    <app-icon name="list" /> Open YAML{{ task.focus ? ' at ' + task.focus : '' }}
                  </button>
                  <span class="muted small">The Pipeline dock has the editor; run it from there when ready.</span>
                </div>
              </div>
            }

            @if (invokeTask(); as task) {
              <div class="task">
                <p class="section-label">Your task — invoke {{ task.function ?? 'HelloHttp' }}</p>
                <div class="form-grid">
                  <label class="field wide">
                    <span class="field-label">Name (query value)</span>
                    <input
                      class="input"
                      [value]="invokeName()"
                      [placeholder]="task.name ?? 'world'"
                      (input)="setFromEvent(invokeName, $event)"
                      (keydown.enter)="invokeFromTask()"
                    />
                  </label>
                </div>
                <div class="actions">
                  <button type="button" class="btn primary" [disabled]="actionDisabled() || !resolveApp(task.app)" (click)="invokeFromTask()">
                    <app-icon name="rocket" /> Invoke on {{ task.slot ?? ui.selectedSlot() }} slot
                  </button>
                  <span class="muted small">Slot follows the workspace selection — pick <code>staging</code> in Resources/Requests if the step asks for it.</span>
                </div>
                @if (lastInvoke(); as result) {
                  <div class="feedback" [class.good]="result.status >= 200 && result.status < 300" [class.bad]="result.status < 200 || result.status >= 300">
                    <strong>HTTP {{ result.status }}</strong>
                    <span class="mono invoke-body">{{ result.body }}</span>
                    @if (result.error) {
                      <span class="invoke-body">{{ result.error }}</span>
                    }
                  </div>
                }
              </div>
            }

            @if (swapTask(); as task) {
              <div class="task">
                <p class="section-label">Your task — swap slots</p>
                <p class="muted small">
                  This exchanges <code>{{ swapDirection().source }}</code> and <code>{{ swapDirection().target }}</code> for
                  <code>{{ resolveApp(task.app) || '(no app yet)' }}</code>.
                </p>
                <button type="button" class="btn primary" [disabled]="actionDisabled() || !resolveApp(task.app)" (click)="swapFromTask()">
                  <app-icon name="swap" /> Swap {{ swapDirection().source }} → {{ swapDirection().target }}
                </button>
              </div>
            }

            @if (cliTask(); as task) {
              <div class="task">
                <p class="section-label">Your task — use the CLI dock</p>
                @if (task.placeholder) {
                  <code class="cli-command">{{ task.placeholder }}</code>
                }
                <button type="button" class="btn primary" (click)="cliFromTask()">
                  <app-icon name="terminal" /> Open in CLI dock
                </button>
              </div>
            }

            @if (showHint() && currentStep.hint) {
              <div class="callout warn">
                <strong>Hint:</strong>
                <span [innerHTML]="richText(currentStep.hint)"></span>
              </div>
            }

            @if (passed()) {
              <div class="feedback good">{{ currentStep.after ?? 'All checks pass — you can continue.' }}</div>
            }

            @if (showChecks() && store.checkResults(); as results) {
              <ul class="check-list" aria-label="Check results">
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
            }

            <div class="actions footer-actions">
              @if (currentStep.hint && !showHint()) {
                <button type="button" class="btn ghost small" (click)="showHint.set(true)">
                  <app-icon name="alert" /> Hint
                </button>
              }
              @if (editTask() || runPipelineTask()) {
                <button type="button" class="btn ghost small" (click)="showMe()">Show me</button>
              }
              <span class="spacer"></span>
              @if (!currentStep.info) {
                <button type="button" class="btn" [disabled]="actionDisabled() || checking()" (click)="checkWork()">
                  <app-icon name="check" /> {{ checking() ? 'Checking…' : 'Check my work' }}
                </button>
              }
              <button
                type="button"
                class="btn primary"
                [disabled]="store.busy() || store.running() || !canContinue()"
                (click)="continueStep()"
              >
                {{ stepIndex() === currentLesson.steps.length - 1 ? 'Finish lesson' : 'Continue' }}
                <app-icon name="arrow" />
              </button>
            </div>
          }
        </div>
      } @else {
        <div class="lesson-list">
          @for (lessonItem of lessons; track lessonItem.id) {
            <button type="button" class="lesson card" (click)="openLesson(lessonItem)">
              <span class="icon-wrap"><app-icon [name]="lessonItem.icon" /></span>
              <span class="lesson-main">
                <span class="lesson-title-row">
                  <span class="lesson-title">{{ lessonItem.title }}</span>
                  <span class="badge accent level-badge">{{ lessonItem.level }}</span>
                  @if (progress.isLessonDone(lessonItem.id)) {
                    <span class="badge good"><app-icon name="check" /> Done</span>
                  }
                </span>
                <span class="lesson-blurb">{{ lessonItem.blurb }}</span>
                <span class="lesson-meta muted small">{{ lessonItem.steps.length }} steps</span>
              </span>
              <span class="start">{{ progress.isLessonDone(lessonItem.id) ? 'Replay' : 'Start' }} <app-icon name="arrow" /></span>
            </button>
          } @empty {
            <div class="callout info">No lessons are available yet.</div>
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
      .head-copy { margin-top: 5px; max-width: 46ch; }
      .progress-wrap { display: flex; flex-direction: column; gap: 8px; align-items: flex-end; min-width: 168px; }
      .bar { width: 168px; max-width: 100%; height: 8px; border-radius: 999px; border: 1px solid var(--line-strong); background: rgba(255, 255, 255, 0.04); overflow: hidden; }
      .bar span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent-strong), var(--accent)); transition: width 0.35s ease; }
      .lesson-list { display: flex; flex-direction: column; gap: 10px; }
      .lesson { display: flex; gap: 12px; align-items: flex-start; width: 100%; padding: 13px; text-align: left; cursor: pointer; color: var(--text); font: inherit; transition: border-color 0.16s ease, transform 0.16s ease, background-color 0.16s ease; }
      .lesson:hover { border-color: var(--accent-line); transform: translateY(-1px); }
      .icon-wrap { display: grid; place-items: center; width: 40px; height: 40px; flex: 0 0 40px; border-radius: 11px; border: 1px solid var(--accent-line); background: var(--accent-soft); color: var(--accent); font-size: 20px; }
      .lesson-main { display: flex; flex-direction: column; gap: 4px; flex: 1 1 auto; min-width: 0; }
      .lesson-title-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .lesson-title { font-weight: 680; font-size: 15px; }
      .level-badge { text-transform: uppercase; }
      .lesson-blurb { color: var(--text-soft); font-size: 12.5px; line-height: 1.5; }
      .start { display: inline-flex; align-items: center; gap: 5px; color: var(--accent); font-size: 12px; font-weight: 700; white-space: nowrap; padding-top: 8px; }
      .player { display: flex; flex-direction: column; gap: 12px; padding: 16px; min-width: 0; }
      .player-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
      .dots { display: flex; gap: 7px; flex-wrap: wrap; }
      .dot { display: grid; place-items: center; width: 27px; height: 27px; border-radius: 50%; border: 1px solid var(--line-strong); color: var(--muted); font-family: var(--font-mono); font-size: 11px; background: rgba(255, 255, 255, 0.03); }
      .dot.done { border-color: var(--good-line); background: var(--good-soft); color: var(--good); font-weight: 700; }
      .dot.active { border-color: var(--accent-line); background: var(--accent-soft); color: var(--accent); font-weight: 700; box-shadow: var(--shadow-glow); }
      .player h3 { font-size: 20px; }
      .rich { color: var(--text-soft); font-size: 14px; line-height: 1.65; }
      :host ::ng-deep .rich p { margin: 0 0 10px; }
      :host ::ng-deep .rich p:last-child { margin-bottom: 0; }
      :host ::ng-deep .rich ul { margin: 0 0 10px; padding-left: 20px; }
      :host ::ng-deep .rich li { margin: 4px 0; }
      :host ::ng-deep .rich code { background: rgba(76, 194, 255, 0.1); border: 1px solid rgba(76, 194, 255, 0.18); border-radius: 5px; padding: 1px 5px; color: var(--accent); font-size: 0.92em; overflow-wrap: anywhere; }
      .task { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 13px; border: 1px dashed var(--accent-line); border-radius: var(--radius-md); background: rgba(76, 194, 255, 0.045); }
      .task .form-grid { width: 100%; }
      .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .actions.center { justify-content: center; }
      .footer-actions { border-top: 1px solid var(--line); padding-top: 12px; }
      .check-detail { display: block; }
      .invoke-body { display: block; margin-top: 3px; overflow-wrap: anywhere; }
      .cli-command { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--line-strong); background: rgba(4, 9, 15, 0.55); color: var(--accent); font-size: 11.5px; overflow-wrap: anywhere; }
      .done-banner { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 8px; padding: 18px 10px 6px; }
      .done-icon { display: grid; place-items: center; width: 48px; height: 48px; border-radius: 50%; border: 1px solid var(--good-line); background: var(--good-soft); color: var(--good); font-size: 24px; }
      @media (max-width: 560px) {
        .progress-wrap { align-items: stretch; width: 100%; }
        .bar { width: 100%; }
        .lesson { flex-wrap: wrap; }
        .start { padding-top: 0; }
      }
    `,
  ],
})
export class LearnComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);
  protected readonly progress = inject(ProgressStore);
  protected readonly toast = inject(ToastService);
  protected readonly lessons = LESSONS;

  protected readonly selectedLessonId = signal<string | null>(null);
  protected readonly stepIndex = signal(0);
  protected readonly finished = signal(false);
  protected readonly passed = signal(false);
  protected readonly checking = signal(false);
  protected readonly showChecks = signal(false);
  protected readonly showHint = signal(false);
  protected readonly lastInvoke = signal<InvokeResult | null>(null);

  protected readonly draftName = signal('');
  protected readonly draftStack = signal('');
  protected readonly draftScriptRoot = signal('');
  protected readonly settingKey = signal('');
  protected readonly settingValue = signal('');
  protected readonly invokeName = signal('');

  protected readonly completedCount = computed(() =>
    LESSONS.filter((lesson) => this.progress.completedLessons().has(lesson.id)).length,
  );
  protected readonly progressPct = computed(() =>
    LESSONS.length ? Math.round((this.completedCount() / LESSONS.length) * 100) : 0,
  );
  protected readonly lesson = computed(() =>
    LESSONS.find((item) => item.id === this.selectedLessonId()) ?? null,
  );
  protected readonly step = computed(() => {
    const current = this.lesson();
    return current?.steps[this.stepIndex()] ?? null;
  });
  protected readonly createTask = computed<LessonTaskCreateApp | null>(() => {
    const task = this.step()?.task;
    return task?.kind === 'create-app' ? task : null;
  });
  protected readonly settingTask = computed<LessonTaskSetSetting | null>(() => {
    const task = this.step()?.task;
    return task?.kind === 'set-setting' ? task : null;
  });
  protected readonly invokeTask = computed<LessonTaskInvoke | null>(() => {
    const task = this.step()?.task;
    return task?.kind === 'invoke' ? task : null;
  });
  protected readonly editTask = computed(() => {
    const task = this.step()?.task;
    return task?.kind === 'edit-yaml' ? task : null;
  });
  protected readonly swapTask = computed<LessonTaskSwap | null>(() => {
    const task = this.step()?.task;
    return task?.kind === 'swap' ? task : null;
  });
  protected readonly cliTask = computed<LessonTaskCli | null>(() => {
    const task = this.step()?.task;
    return task?.kind === 'cli' ? task : null;
  });
  protected readonly runPipelineTask = computed(() => this.step()?.task?.kind === 'run-pipeline');
  protected readonly actionDisabled = computed(() => this.store.busy() || this.store.running());
  protected readonly canContinue = computed(() => {
    const current = this.step();
    if (!current || current.info || !current.check) return true;
    return this.passed();
  });
  protected readonly settingAppName = computed(() => {
    const task = this.settingTask();
    return task ? this.resolveApp(task.app) : '';
  });
  protected readonly swapDirection = computed<{ source: string; target: string }>(() => {
    const current = this.step();
    const rollback = current ? /rollback/i.test(`${current.id} ${current.title}`) : false;
    return rollback
      ? { source: 'production', target: 'staging' }
      : { source: 'staging', target: 'production' };
  });
  protected readonly nextLesson = computed<Lesson | null>(() => {
    const current = this.lesson();
    if (!current) return null;
    const index = LESSONS.findIndex((item) => item.id === current.id);
    return LESSONS[index + 1] ?? null;
  });

  protected richText(text: string | undefined | null): string {
    return formatRich(text);
  }

  protected setFromEvent(target: WritableSignal<string>, event: Event): void {
    target.set((event.target as HTMLInputElement | HTMLSelectElement).value);
  }

  protected resolveApp(preferred?: string): string {
    return preferred ?? this.ui.selectedApp() ?? this.store.state()?.apps[0]?.name ?? '';
  }

  protected openLesson(lesson: Lesson): void {
    this.selectedLessonId.set(lesson.id);
    this.stepIndex.set(0);
    this.finished.set(false);
    this.resetStepState(lesson.steps[0]);
    void this.store.setup(lesson.setup, lesson.yaml);
    this.ui.openDock(lesson.yaml ? 'pipeline' : 'resources');
  }

  protected backToList(): void {
    this.selectedLessonId.set(null);
    this.finished.set(false);
    this.resetStepState(undefined);
  }

  protected continueStep(): void {
    const current = this.lesson();
    if (!current || this.finished()) return;
    const index = this.stepIndex();
    if (index < current.steps.length - 1) {
      const nextIndex = index + 1;
      this.stepIndex.set(nextIndex);
      this.resetStepState(current.steps[nextIndex]);
      return;
    }
    this.finished.set(true);
    this.progress.markLesson(current.id);
    this.toast.show(`Lesson complete: ${current.title}`, 'good');
  }

  protected async checkWork(): Promise<void> {
    const currentLesson = this.lesson();
    const currentStep = this.step();
    if (!currentLesson || !currentStep?.check || currentStep.info) return;
    const checks: Check[] = Array.isArray(currentStep.check) ? currentStep.check : [currentStep.check];
    this.progress.bumpLessonAttempt(currentLesson.id);
    this.passed.set(false);
    this.showChecks.set(true);
    this.checking.set(true);
    try {
      const results = await this.store.check(checks);
      this.passed.set(!!results?.length && results.every((result) => result.passed));
    } finally {
      this.checking.set(false);
    }
  }

  protected showMe(): void {
    const currentStep = this.step();
    if (!currentStep) return;
    const task = currentStep.task;
    const taskFocus = task?.kind === 'edit-yaml' ? task.focus : undefined;
    const hintToken = currentStep.hint?.match(/`([^`]+)`/)?.[1];
    this.ui.focusYaml(hintToken ?? taskFocus ?? 'workingDirectory');
  }

  protected createAppFromForm(): void {
    const task = this.createTask();
    if (!task) return;
    const name = this.draftName().trim();
    const stack = this.draftStack().trim();
    if (!name || !stack) return;
    void this.store.createApp({
      name,
      stack,
      runtime: task.defaults.runtime,
      scriptRoot: this.draftScriptRoot().trim() || null,
      settings: task.defaults.settings,
    });
  }

  protected saveSettingFromForm(): void {
    const task = this.settingTask();
    const app = this.settingAppName();
    const key = this.settingKey().trim();
    if (!task || !app || !key) return;
    void this.store.setSetting(app, key, this.settingValue());
  }

  protected runPipelineFromTask(): void {
    this.ui.openDock('pipeline');
    void this.store.runPipeline();
  }

  protected focusYamlFromTask(): void {
    const task = this.editTask();
    this.ui.focusYaml(task?.focus);
  }

  protected async invokeFromTask(): Promise<void> {
    const task = this.invokeTask();
    if (!task) return;
    const app = this.resolveApp(task.app);
    if (!app) {
      this.toast.show('Select or create an app before invoking.', 'warn');
      return;
    }
    const result = await this.store.invoke(
      app,
      task.function ?? 'HelloHttp',
      this.invokeName().trim() || undefined,
      this.invokeSlot(task),
    );
    if (result) this.lastInvoke.set(result);
  }

  /** Slot for the invoke task: explicit task slot → slot named by the step's invoke check → workspace selection. */
  private invokeSlot(task: LessonTaskInvoke): string {
    if (task.slot) return task.slot;
    const step = this.step();
    const checks = step?.check ? (Array.isArray(step.check) ? step.check : [step.check]) : [];
    const invokeCheck = checks.find((c: { type: string }) => c.type === 'invoke');
    if (invokeCheck?.type === 'invoke' && invokeCheck.slot) return invokeCheck.slot;
    return this.ui.selectedSlot();
  }

  protected swapFromTask(): void {
    const task = this.swapTask();
    if (!task) return;
    const app = this.resolveApp(task.app);
    if (!app) {
      this.toast.show('Select or create an app before swapping.', 'warn');
      return;
    }
    const direction = this.swapDirection();
    void this.store.swap(app, direction.source, direction.target);
  }

  protected cliFromTask(): void {
    const task = this.cliTask();
    this.ui.prefillCli(task?.placeholder ?? '');
  }

  private resetStepState(step: LessonStep | undefined): void {
    this.passed.set(false);
    this.checking.set(false);
    this.showChecks.set(false);
    this.showHint.set(false);
    this.lastInvoke.set(null);
    this.invokeName.set(step?.task?.kind === 'invoke' ? (step.task.name ?? '') : '');
    const task = step?.task;
    if (task?.kind === 'create-app') {
      this.draftName.set(task.defaults.name);
      this.draftStack.set(task.defaults.stack);
      this.draftScriptRoot.set(task.defaults.scriptRoot ?? '');
    }
    if (task?.kind === 'set-setting') {
      this.settingKey.set(task.key);
      this.settingValue.set(task.value ?? '');
    }
  }
}
