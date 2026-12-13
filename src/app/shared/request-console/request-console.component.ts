import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { AppResource, InvokeResult } from '../../core/models';
import { WorkspaceUi } from '../../core/workspace-ui.service';
import { IconComponent } from '../icon/icon.component';
import { StatusPillComponent } from '../status-pill/status-pill.component';

interface HistoryItem {
  at: number;
  app: string;
  fn: string;
  status: number;
  body: string;
}

@Component({
  selector: 'app-request-console',
  imports: [IconComponent, StatusPillComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (store.state(); as state) {
      <div class="stack">
        <section class="card pad" aria-label="Invoke a function">
          <div class="card-head">
            <span class="section-label"><app-icon name="rocket" /> Invoke function</span>
            <span class="spacer"></span>
            <span class="muted tiny mono">{{ state.endpoint }}</span>
          </div>

          @if (state.apps.length === 0) {
            <p class="callout info small-callout">
              No apps to invoke yet. Create an app in the Resources dock (or the CLI), deploy to a
              slot, then send a request here.
            </p>
          } @else {
            <form class="form-grid" (submit)="send($event)">
              <label class="field">
                <span class="field-label">App</span>
                <select class="select mono" [value]="effectiveAppName()" (change)="onAppChange($event)">
                  @for (app of state.apps; track app.name) {
                    <option [value]="app.name">{{ app.name }}</option>
                  }
                </select>
              </label>
              <label class="field">
                <span class="field-label">Function</span>
                <select class="select mono" [value]="effectiveFnName()" (change)="onFnChange($event)">
                  @for (fn of fnOptions(); track fn) {
                    <option [value]="fn">{{ fn }}</option>
                  }
                </select>
              </label>
              <label class="field">
                <span class="field-label">Name query (?name=)</span>
                <input
                  class="input mono"
                  type="text"
                  placeholder="CI"
                  autocomplete="off"
                  [value]="name()"
                  (input)="onNameInput($event)"
                />
              </label>
              <div class="field">
                <span class="field-label">Slot</span>
                <div class="seg" role="group" aria-label="Deployment slot">
                  <button
                    type="button"
                    class="seg-btn"
                    [class.is-active]="ui.selectedSlot() === 'production'"
                    [attr.aria-pressed]="ui.selectedSlot() === 'production' + ''"
                    (click)="ui.setSlot('production')"
                  >
                    production
                  </button>
                  <button
                    type="button"
                    class="seg-btn"
                    [class.is-active]="ui.selectedSlot() === 'staging'"
                    [attr.aria-pressed]="ui.selectedSlot() === 'staging' + ''"
                    (click)="ui.setSlot('staging')"
                  >
                    staging
                  </button>
                </div>
              </div>
              <div class="wide form-actions">
                <button
                  class="btn primary small"
                  type="submit"
                  [disabled]="sending() || !effectiveAppName() || !effectiveFnName()"
                >
                  <app-icon name="play" />
                  {{ sending() ? 'Sending…' : 'Send request' }}
                </button>
                <span class="muted tiny mono trunc endpoint-hint" [title]="requestHint()">
                  GET {{ effectiveAppName() || '…' }}/{{ effectiveFnName() || '…' }}?name={{
                    name() || 'world'
                  }}&slot={{ ui.selectedSlot() }}
                </span>
              </div>
            </form>
          }
        </section>

        @if (result(); as res) {
          <section class="card pad" aria-label="Last response">
            <div class="card-head">
              <span class="section-label">Last response</span>
              <span class="spacer"></span>
              <app-status-pill
                [status]="res.status === 200 ? 'pass' : 'fail'"
                [labelOverride]="res.status + ''"
              />
            </div>
            <pre class="body mono" [title]="res.body">{{ res.body }}</pre>
            @if (headerEntries(res).length > 0) {
              <div class="headers">
                @for (entry of headerEntries(res); track entry.key) {
                  <div class="header-row">
                    <span class="mono muted">{{ entry.key }}</span>
                    <span class="mono trunc" [title]="entry.value">{{ entry.value }}</span>
                  </div>
                }
              </div>
            }
            @if (res.error) {
              <p class="callout bad small-callout" role="alert">
                <strong>Request failed.</strong> {{ res.error }}
              </p>
            }
          </section>
        }

        <section class="card pad" aria-label="Request history">
          <div class="card-head">
            <span class="section-label"><app-icon name="list" /> History</span>
            <span class="badge mono">{{ history().length }}/8</span>
          </div>
          @if (history().length === 0) {
            <p class="muted small">No requests sent yet in this session.</p>
          } @else {
            <ul class="plain-list">
              @for (item of history(); track item.at + $index) {
                <li class="history-row" [title]="item.body">
                  <span class="mono muted tiny time">{{ timeOf(item.at) }}</span>
                  <span class="mono target">{{ item.app }}/{{ item.fn }}</span>
                  <app-status-pill
                    [status]="item.status === 200 ? 'pass' : 'fail'"
                    [labelOverride]="item.status + ''"
                  />
                  <span class="mono muted trunc body-snippet">{{ item.body }}</span>
                </li>
              }
            </ul>
          }
        </section>
      </div>
    } @else {
      <div class="callout warn" role="alert">
        <strong>Lab is offline or still loading.</strong>
        Start the API with <code class="mono">npm run api</code> (port 5080), then reload to invoke
        functions.
      </div>
    }
  `,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .pad { padding: 14px; }
      .card-head { display: flex; align-items: center; gap: 9px; margin-bottom: 11px; flex-wrap: wrap; }
      .card-head .section-label { display: inline-flex; align-items: center; gap: 6px; }
      .trunc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      .small-callout { margin-top: 10px; }
      .form-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .endpoint-hint { flex: 1 1 180px; }
      .body {
        margin: 0; padding: 11px 12px; border-radius: var(--radius-sm);
        border: 1px solid var(--line); background: rgba(4, 9, 15, 0.55);
        font-size: 12.5px; line-height: 1.55; color: var(--text-soft);
        white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto;
      }
      .headers { margin-top: 10px; border: 1px solid var(--line); border-radius: var(--radius-sm); overflow: hidden; }
      .header-row {
        display: grid; grid-template-columns: minmax(110px, 0.8fr) minmax(0, 1.6fr);
        gap: 10px; padding: 6px 10px; font-size: 11.5px; align-items: baseline;
      }
      .header-row + .header-row { border-top: 1px solid var(--line); }
      .plain-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
      .history-row {
        display: flex; align-items: center; gap: 9px; min-width: 0;
        padding: 7px 10px; border: 1px solid var(--line); border-radius: var(--radius-sm);
        background: rgba(255, 255, 255, 0.02); font-size: 12px;
      }
      .history-row .time { flex: 0 0 auto; }
      .history-row .target { color: var(--text-soft); flex: 0 0 auto; }
      .body-snippet { flex: 1 1 auto; }
      @media (max-width: 560px) {
        .header-row { grid-template-columns: 1fr; gap: 2px; }
        .history-row { flex-wrap: wrap; }
      }
    `,
  ],
})
export class RequestConsoleComponent {
  protected readonly store = inject(LabStore);
  protected readonly ui = inject(WorkspaceUi);

  private readonly appName = signal('');
  private readonly fnName = signal('');
  protected readonly name = signal('CI');

  protected readonly result = signal<InvokeResult | null>(null);
  protected readonly sending = signal(false);
  protected readonly history = signal<HistoryItem[]>([]);

  private lastUiApp: string | null = null;

  constructor() {
    effect(() => {
      const selected = this.ui.selectedApp();
      if (selected && selected !== this.lastUiApp) {
        this.lastUiApp = selected;
        untracked(() => {
          this.appName.set(selected);
          this.fnName.set('');
        });
      }
    });
  }

  private appByName(name: string): AppResource | null {
    return this.store.state()?.apps.find((a) => a.name === name) ?? null;
  }

  protected readonly effectiveAppName = computed(() => {
    const apps = this.store.state()?.apps ?? [];
    if (apps.length === 0) return '';
    const local = this.appName();
    if (local && apps.some((a) => a.name === local)) return local;
    const selected = this.ui.selectedApp();
    if (selected && apps.some((a) => a.name === selected)) return selected;
    return apps[0]?.name ?? '';
  });

  protected readonly selectedAppObj = computed(() => {
    const name = this.effectiveAppName();
    return name ? this.appByName(name) : null;
  });

  protected readonly fnOptions = computed<string[]>(() => {
    const app = this.selectedAppObj();
    if (app && app.functions.length > 0) return app.functions.map((f) => f.name);
    const repoFn = this.store.state()?.repo.functionName;
    return repoFn ? [repoFn] : [];
  });

  protected readonly effectiveFnName = computed(() => {
    const options = this.fnOptions();
    const local = this.fnName();
    if (local && options.includes(local)) return local;
    return options[0] ?? '';
  });

  protected readonly requestHint = computed(() => {
    const app = this.effectiveAppName();
    const fn = this.effectiveFnName();
    return `GET ${app}/${fn}?name=${this.name() || 'world'}&slot=${this.ui.selectedSlot()}`;
  });

  protected onAppChange(event: Event): void {
    this.appName.set((event.target as HTMLSelectElement).value);
    this.fnName.set('');
    this.ui.selectApp(this.appName());
  }

  protected onFnChange(event: Event): void {
    this.fnName.set((event.target as HTMLSelectElement).value);
  }

  protected onNameInput(event: Event): void {
    this.name.set((event.target as HTMLInputElement).value);
  }

  protected headerEntries(res: InvokeResult): { key: string; value: string }[] {
    return Object.entries(res.headers).map(([key, value]) => ({ key, value }));
  }

  protected timeOf(at: number): string {
    const d = new Date(at);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  protected async send(event: Event): Promise<void> {
    event.preventDefault();
    const app = this.effectiveAppName();
    const fn = this.effectiveFnName();
    if (!app || !fn || this.sending()) return;
    this.sending.set(true);
    try {
      const res = await this.store.invoke(app, fn, this.name().trim() || undefined, this.ui.selectedSlot());
      if (res) {
        this.result.set(res);
        const item: HistoryItem = { at: Date.now(), app, fn, status: res.status, body: res.body };
        this.history.update((items) => [item, ...items].slice(0, 8));
      }
    } finally {
      this.sending.set(false);
    }
  }
}
