import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { LabStore } from '../../core/lab-store.service';
import { SbMessage, SbQueue, SbSubscription, SbTopic } from '../../core/models';
import { IconComponent } from '../icon/icon.component';

type Selection =
  | { kind: 'queue'; name: string }
  | { kind: 'topic'; name: string }
  | { kind: 'subscription'; topic: string; sub: string };

/**
 * Service Bus Explorer-style browser: namespace tree on the left, peekable
 * message tables with system properties on the right. Dialog opened from the
 * Resources dock's Service Bus card.
 */
@Component({
  selector: 'app-sb-explorer',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (open()) {
      <div class="overlay" (click)="onBackdrop($event)" role="presentation">
        <div class="dialog card" role="dialog" aria-modal="true" aria-label="Service Bus Explorer">
          <header class="dlg-head">
            <span class="dlg-title">
              <app-icon name="layers" /> Service Bus Explorer
            </span>
            @if (store.state(); as s) {
              <span class="badge accent mono">{{ s.serviceBus.namespace }}</span>
            }
            <span class="spacer"></span>
            <button class="btn ghost small" type="button" (click)="closed.emit()">Close</button>
          </header>

          @if (store.state(); as state) {
            <div class="dlg-body">
              <!-- ------------------------------------------------ tree -->
              <nav class="tree" aria-label="Service Bus namespace">
                <p class="section-label">Queues</p>
                @for (q of state.serviceBus.queues; track q.name) {
                  <button
                    type="button"
                    class="tree-row"
                    [class.is-active]="isSelectedQueue(q.name)"
                    (click)="selectQueue(q.name)"
                  >
                    <span class="tree-name mono">{{ q.name }}</span>
                    <span class="badge">{{ q.messages.length }}</span>
                    @if (q.deadLetters.length > 0) {
                      <span class="badge bad">{{ q.deadLetters.length }} DLQ</span>
                    }
                  </button>
                } @empty {
                  <p class="muted tiny">No queues yet.</p>
                }

                <p class="section-label tree-gap">Topics</p>
                @for (t of state.serviceBus.topics; track t.name) {
                  <button
                    type="button"
                    class="tree-row"
                    [class.is-active]="isSelectedTopic(t.name)"
                    (click)="selectTopic(t.name)"
                  >
                    <span class="tree-name mono">{{ t.name }}</span>
                    <span class="badge">{{ totalTopicMessages(t) }}</span>
                  </button>
                  @for (sub of t.subscriptions; track sub.name) {
                    <button
                      type="button"
                      class="tree-row tree-sub"
                      [class.is-active]="isSelectedSubscription(t.name, sub.name)"
                      (click)="selectSubscription(t.name, sub.name)"
                    >
                      <span class="tree-name mono">{{ sub.name }}</span>
                      <span class="badge">{{ sub.messages.length }}</span>
                      @if (sub.deadLetters.length > 0) {
                        <span class="badge bad">{{ sub.deadLetters.length }} DLQ</span>
                      }
                    </button>
                  }
                } @empty {
                  <p class="muted tiny">No topics yet.</p>
                }

                <div class="tree-create">
                  <form class="mini-form" (submit)="createQueue($event)">
                    <input class="input mono mini" type="text" placeholder="queue name" autocomplete="off"
                      [value]="newQueue()" (input)="setSignal(newQueue, $event)" [disabled]="store.busy()" />
                    <button class="btn small" type="submit" [disabled]="store.busy() || !newQueue().trim()">
                      <app-icon name="plus" /> Queue
                    </button>
                  </form>
                  <form class="mini-form" (submit)="createTopic($event)">
                    <input class="input mono mini" type="text" placeholder="topic name" autocomplete="off"
                      [value]="newTopic()" (input)="setSignal(newTopic, $event)" [disabled]="store.busy()" />
                    <button class="btn small" type="submit" [disabled]="store.busy() || !newTopic().trim()">
                      <app-icon name="plus" /> Topic
                    </button>
                  </form>
                </div>
              </nav>

              <!-- ------------------------------------------------ main -->
              <section class="main">
                @if (selection(); as sel) {
                  <div class="entity-head">
                    <div class="entity-title">
                      <h3 class="mono">{{ entityTitle(sel) }}</h3>
                      <span class="badge accent">{{ entityKindLabel(sel) }}</span>
                      @if (activeEntity(); as ent) {
                        <span class="badge mono">{{ ent.messages.length }} active</span>
                        <span class="badge bad mono">{{ ent.deadLetters.length }} dead-lettered</span>
                      }
                    </div>
                    <div class="row">
                      @if (sel.kind !== 'topic') {
                        <button class="btn small" type="button" [disabled]="store.busy()" (click)="receiveOldest()">
                          <app-icon name="lock" /> Receive (peek-lock)
                        </button>
                        <button class="btn small ghost" type="button" [disabled]="store.busy()" (click)="receiveAndDelete()">
                          Receive &amp; delete
                        </button>
                        @if (confirmPurge()) {
                          <button class="btn small danger" type="button" [disabled]="store.busy()" (click)="purgeEntity()">
                            Confirm purge
                          </button>
                          <button class="btn small ghost" type="button" (click)="confirmPurge.set(false)">Cancel</button>
                        } @else {
                          <button class="btn small ghost" type="button" [disabled]="store.busy() || !activeEntity()?.messages?.length" (click)="confirmPurge.set(true)">
                            Purge all
                          </button>
                        }
                      }
                      @if (confirmDelete()) {
                        <button class="btn small danger" type="button" [disabled]="store.busy()" (click)="deleteEntity()">
                          Confirm delete
                        </button>
                        <button class="btn small ghost" type="button" (click)="confirmDelete.set(false)">Cancel</button>
                      } @else {
                        <button class="btn small danger" type="button" [disabled]="store.busy()" (click)="confirmDelete.set(true)">
                          <app-icon name="trash" /> Delete
                        </button>
                      }
                    </div>
                  </div>

                  @if (sel.kind === 'topic') {
                    <div class="topic-note callout info">
                      Topics fan out: one send delivers a copy to every subscription. Pick a subscription
                      on the left to browse its messages, or add one below.
                    </div>
                    <form class="send-form" (submit)="sendToTopic($event)">
                      <label class="field grow">
                        <span class="field-label">Message body</span>
                        <input class="input mono" type="text" placeholder="Shipped 7781" autocomplete="off"
                          [value]="sendBody()" (input)="setSignal(sendBody, $event)" [disabled]="store.busy()" />
                      </label>
                      <button class="btn primary small" type="submit" [disabled]="store.busy() || !sendBody().trim()">
                        <app-icon name="arrow" /> Send to topic
                      </button>
                    </form>
                    <form class="send-form" (submit)="createSubscription($event, sel.name)">
                      <label class="field grow">
                        <span class="field-label">New subscription name</span>
                        <input class="input mono" type="text" placeholder="billing" autocomplete="off"
                          [value]="newSubscription()" (input)="setSignal(newSubscription, $event)" [disabled]="store.busy()" />
                      </label>
                      <button class="btn small" type="submit" [disabled]="store.busy() || !newSubscription().trim()">
                        <app-icon name="plus" /> Subscription
                      </button>
                    </form>
                  } @else {
                    <form class="send-form" (submit)="sendMessage($event)">
                      <label class="field grow">
                        <span class="field-label">Message body</span>
                        <input class="input mono" type="text" placeholder="Order 5002: 1x gadget" autocomplete="off"
                          [value]="sendBody()" (input)="setSignal(sendBody, $event)" [disabled]="store.busy()" />
                      </label>
                      <button class="btn primary small" type="submit" [disabled]="store.busy() || !sendBody().trim()">
                        <app-icon name="arrow" /> Send
                      </button>
                    </form>

                    <div class="seg" role="tablist" aria-label="Message lists">
                      <button type="button" class="seg-btn" [class.is-active]="tab() === 'messages'" (click)="tab.set('messages')">
                        Messages ({{ activeEntity()?.messages?.length ?? 0 }})
                      </button>
                      <button type="button" class="seg-btn" [class.is-active]="tab() === 'dead'" (click)="tab.set('dead')">
                        Dead letters ({{ activeEntity()?.deadLetters?.length ?? 0 }})
                      </button>
                    </div>

                    <div class="content-grid">
                      <div class="msg-wrap">
                        @if (tab() === 'messages') {
                          @if (activeEntity(); as ent) {
                            @if (ent.messages.length === 0) {
                              <p class="callout">No active messages. Send one above — it lands here waiting for a receiver.</p>
                            } @else {
                              <div class="msg-table" role="table" aria-label="Active messages">
                                <div class="msg-row msg-head" role="row">
                                  <span>#</span><span>Body</span><span>Enqueued</span><span>Deliveries</span><span>State</span><span>Actions</span>
                                </div>
                                @for (msg of ent.messages; track msg.id; let i = $index) {
                                  <div class="msg-row" role="row" [class.is-selected]="isSelectedMessage(msg.id)" (click)="selectedMessageId.set(msg.id)">
                                    <span class="mono muted">{{ i + 1 }}</span>
                                    <span class="mono body-cell">{{ truncate(msg.body, 56) }}</span>
                                    <span class="mono muted">{{ shortTime(msg.enqueuedAt) }}</span>
                                    <span class="mono">{{ msg.deliveryCount }}</span>
                                    <span>
                                      @if (msg.lockToken) { <span class="badge warn">Locked</span> }
                                      @else { <span class="badge good">Active</span> }
                                    </span>
                                    <span class="row-actions">
                                      @if (msg.lockToken) {
                                        <button type="button" class="btn small" [disabled]="store.busy()" (click)="completeActive(msg); $event.stopPropagation()">
                                          <app-icon name="check" /> Complete
                                        </button>
                                        <button type="button" class="btn small ghost" [disabled]="store.busy()" (click)="abandonActive(msg); $event.stopPropagation()">
                                          Abandon
                                        </button>
                                      }
                                    </span>
                                  </div>
                                }
                              </div>
                            }
                          }
                        } @else {
                          @if (activeEntity(); as ent) {
                            @if (ent.deadLetters.length === 0) {
                              <p class="callout">No dead-lettered messages. A message lands here after 3 abandoned deliveries (MaxDeliveryCountExceeded).</p>
                            } @else {
                              <div class="msg-table" role="table" aria-label="Dead-lettered messages">
                                <div class="msg-row msg-head" role="row">
                                  <span>#</span><span>Body</span><span>Reason</span><span>Deliveries</span><span></span><span>Actions</span>
                                </div>
                                @for (msg of ent.deadLetters; track msg.id; let i = $index) {
                                  <div class="msg-row" role="row" [class.is-selected]="isSelectedMessage(msg.id)" (click)="selectedMessageId.set(msg.id)">
                                    <span class="mono muted">{{ i + 1 }}</span>
                                    <span class="mono body-cell">{{ truncate(msg.body, 56) }}</span>
                                    <span class="mono warn-text">{{ msg.deadLetterReason ?? '—' }}</span>
                                    <span class="mono">{{ msg.deliveryCount }}</span>
                                    <span></span>
                                    <span class="row-actions">
                                      <button type="button" class="btn small" [disabled]="store.busy()" (click)="resendDeadLetter(msg); $event.stopPropagation()">
                                        <app-icon name="arrow" /> Resend
                                      </button>
                                    </span>
                                  </div>
                                }
                              </div>
                            }
                          }
                        }
                      </div>

                      <aside class="props" aria-label="Message properties">
                        <p class="section-label">Message properties</p>
                        @if (selectedMessage(); as msg) {
                          <dl class="prop-grid">
                            <dt>Message ID</dt><dd class="mono">{{ msg.id }}</dd>
                            <dt>Sequence</dt><dd class="mono">{{ sequenceOf(msg) }}</dd>
                            <dt>Enqueued at</dt><dd class="mono">{{ fullTime(msg.enqueuedAt) }}</dd>
                            <dt>Delivery count</dt><dd class="mono">{{ msg.deliveryCount }}</dd>
                            <dt>State</dt><dd>{{ messageState(msg) }}</dd>
                            <dt>Locked by</dt><dd class="mono">{{ msg.lockedBy ?? '—' }}</dd>
                            <dt>Lock token</dt>
                            <dd class="mono prop-token">
                              {{ msg.lockToken ?? '—' }}
                              @if (msg.lockToken) {
                                <button type="button" class="icon-btn mini" title="Copy lock token" (click)="copy(msg.lockToken!)"><app-icon name="copy" /></button>
                              }
                            </dd>
                            @if (msg.lockToken) {
                              <dt>Lock expires</dt>
                              <dd class="mono">{{ msg.lockedUntilUtc ? fullTime(msg.lockedUntilUtc) : '—' }}</dd>
                            }
                            @if (msg.deadLetterReason) {
                              <dt>Dead-letter reason</dt><dd class="mono warn-text">{{ msg.deadLetterReason }}</dd>
                            }
                          </dl>
                          <p class="field-label">Body</p>
                          <pre class="prop-body mono">{{ msg.body }}</pre>
                        } @else {
                          <p class="muted tiny">Select a message to inspect its system properties — lock token, delivery count, enqueue time.</p>
                        }
                      </aside>
                    </div>
                  }
                } @else {
                  <p class="callout">No queues or topics yet. Create one on the left to start browsing messages.</p>
                }
              </section>
            </div>
          }
        </div>
      </div>
    }
  `,
  styles: [
    `
      :host { display: contents; }
      .overlay {
        position: fixed; inset: 0; z-index: 80;
        background: rgba(2, 6, 12, 0.72); backdrop-filter: blur(3px);
        display: grid; place-items: center; padding: 18px;
      }
      .dialog {
        width: min(1140px, 100%); height: min(820px, calc(100dvh - 36px));
        display: flex; flex-direction: column; overflow: hidden;
        animation: floci-rise 0.3s cubic-bezier(0.22, 0.8, 0.3, 1) both;
        background: linear-gradient(170deg, var(--surface-2), var(--surface));
      }
      .dlg-head {
        display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
        padding: 13px 16px; border-bottom: 1px solid var(--line);
      }
      .dlg-title { display: inline-flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; }
      .dlg-body {
        flex: 1 1 auto; min-height: 0; display: grid;
        grid-template-columns: 248px minmax(0, 1fr);
      }
      .tree {
        border-right: 1px solid var(--line); padding: 13px 10px; overflow: auto;
        display: flex; flex-direction: column; gap: 4px; min-height: 0;
      }
      .tree-gap { margin-top: 12px; }
      .tree-row {
        display: flex; align-items: center; gap: 7px; width: 100%; text-align: left;
        padding: 7px 9px; border-radius: 8px; border: 1px solid transparent;
        background: transparent; color: var(--text-soft); cursor: pointer; font-size: 12.5px;
      }
      .tree-row:hover { background: rgba(255, 255, 255, 0.045); }
      .tree-row.is-active { background: var(--accent-soft); border-color: var(--accent-line); color: var(--text); }
      .tree-sub { padding-left: 22px; }
      .tree-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tree-create { margin-top: auto; padding-top: 12px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; }
      .mini-form { display: flex; gap: 7px; }
      .mini-form .input { flex: 1 1 auto; min-width: 0; }
      .main { padding: 15px 16px; overflow: auto; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
      .entity-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .entity-title { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; min-width: 0; }
      .entity-title h3 { font-size: 17px; overflow-wrap: anywhere; }
      .send-form { display: flex; align-items: flex-end; gap: 9px; flex-wrap: wrap; }
      .send-form .grow { flex: 1 1 240px; }
      .topic-note { font-size: 12.5px; }
      .content-grid { display: grid; grid-template-columns: minmax(0, 1fr) 272px; gap: 14px; align-items: start; min-height: 0; }
      .msg-wrap { min-width: 0; overflow: auto; }
      .msg-table { border: 1px solid var(--line); border-radius: var(--radius-sm); overflow: hidden; min-width: 540px; }
      .msg-row {
        display: grid; grid-template-columns: 34px minmax(150px, 1.6fr) 92px 74px 92px auto;
        align-items: center; gap: 9px; padding: 7px 10px; font-size: 12px; min-width: 0; cursor: pointer;
      }
      .msg-row + .msg-row { border-top: 1px solid var(--line); }
      .msg-row:hover { background: rgba(255, 255, 255, 0.03); }
      .msg-row.is-selected { background: var(--accent-soft); }
      .msg-head { cursor: default; font-size: 9.5px; font-weight: 700; letter-spacing: 0.11em; text-transform: uppercase; color: var(--muted-2); background: rgba(255, 255, 255, 0.02); }
      .body-cell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .row-actions { display: inline-flex; gap: 6px; }
      .warn-text { color: var(--warn); }
      .props { border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 12px; background: rgba(255, 255, 255, 0.02); min-width: 0; }
      .prop-grid { display: grid; grid-template-columns: 104px minmax(0, 1fr); gap: 6px 10px; margin: 10px 0 12px; font-size: 12px; }
      .prop-grid dt { color: var(--muted); font-weight: 600; }
      .prop-grid dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
      .prop-token { display: flex; align-items: center; gap: 6px; }
      .icon-btn.mini { width: 24px; height: 24px; border-radius: 6px; font-size: 11px; }
      .prop-body {
        margin: 6px 0 0; padding: 9px 10px; border: 1px solid var(--line); border-radius: 8px;
        background: rgba(4, 9, 15, 0.55); font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere;
        max-height: 180px; overflow: auto;
      }
      @media (max-width: 920px) {
        .dlg-body { grid-template-columns: 1fr; }
        .tree { border-right: 0; border-bottom: 1px solid var(--line); max-height: 220px; }
        .content-grid { grid-template-columns: 1fr; }
        .msg-row { grid-template-columns: 30px minmax(110px, 1.4fr) 80px 66px auto; }
        .msg-row > :nth-child(3) { display: none; }
      }
    `,
  ],
})
export class SbExplorerComponent {
  protected readonly store = inject(LabStore);

  readonly open = input(false);
  readonly closed = output<void>();

  protected readonly selection = signal<Selection | null>(null);
  protected readonly tab = signal<'messages' | 'dead'>('messages');
  protected readonly selectedMessageId = signal<string | null>(null);
  protected readonly sendBody = signal('');
  protected readonly newQueue = signal('');
  protected readonly newTopic = signal('');
  protected readonly newSubscription = signal('');
  protected readonly confirmPurge = signal(false);
  protected readonly confirmDelete = signal(false);

  private readonly sb = computed(() => this.store.state()?.serviceBus ?? null);

  protected readonly activeEntity = computed<{ messages: SbMessage[]; deadLetters: SbMessage[] } | null>(() => {
    const sel = this.selection();
    const sb = this.sb();
    if (!sel || !sb) return null;
    if (sel.kind === 'queue') return sb.queues.find((q) => q.name === sel.name) ?? null;
    if (sel.kind === 'subscription')
      return sb.topics.find((t) => t.name === sel.topic)?.subscriptions.find((s) => s.name === sel.sub) ?? null;
    return null;
  });

  protected readonly selectedMessage = computed<SbMessage | null>(() => {
    const id = this.selectedMessageId();
    const ent = this.activeEntity();
    if (!id || !ent) return null;
    const list = this.tab() === 'dead' ? ent.deadLetters : ent.messages;
    return list.find((m) => m.id === id) ?? null;
  });

  constructor() {
    effect(() => {
      if (!this.open()) return;
      const sb = this.sb();
      if (!sb) return;
      const sel = this.selection();
      const valid =
        sel !== null &&
        (sel.kind === 'queue'
          ? sb.queues.some((q) => q.name === sel.name)
          : sel.kind === 'topic'
            ? sb.topics.some((t) => t.name === sel.name)
            : sb.topics.some((t) => t.name === sel.topic && t.subscriptions.some((s) => s.name === sel.sub)));
      if (!valid) {
        const firstQueue = sb.queues[0];
        const firstSub = sb.topics.flatMap((t) => t.subscriptions.map((s) => ({ t: t.name, s: s.name })))[0];
        if (firstQueue) this.selection.set({ kind: 'queue', name: firstQueue.name });
        else if (firstSub) this.selection.set({ kind: 'subscription', topic: firstSub.t, sub: firstSub.s });
        else this.selection.set(null);
      }
    });
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.open()) {
      this.confirmPurge.set(false);
      this.confirmDelete.set(false);
      this.closed.emit();
    }
  }

  protected onBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closed.emit();
  }

  protected setSignal(target: { set(v: string): void }, event: Event): void {
    target.set((event.target as HTMLInputElement).value);
  }

  /* ------------------------------------------------------------ selection */

  protected isSelectedQueue(name: string): boolean {
    const s = this.selection();
    return s?.kind === 'queue' && s.name === name;
  }
  protected isSelectedTopic(name: string): boolean {
    const s = this.selection();
    return s?.kind === 'topic' && s.name === name;
  }
  protected isSelectedSubscription(topic: string, sub: string): boolean {
    const s = this.selection();
    return s?.kind === 'subscription' && s.topic === topic && s.sub === sub;
  }
  protected selectQueue(name: string): void {
    this.selection.set({ kind: 'queue', name });
    this.resetTransient();
  }
  protected selectTopic(name: string): void {
    this.selection.set({ kind: 'topic', name });
    this.resetTransient();
  }
  protected selectSubscription(topic: string, sub: string): void {
    this.selection.set({ kind: 'subscription', topic, sub });
    this.resetTransient();
  }
  private resetTransient(): void {
    this.tab.set('messages');
    this.selectedMessageId.set(null);
    this.confirmPurge.set(false);
    this.confirmDelete.set(false);
  }

  protected entityTitle(sel: Selection): string {
    if (sel.kind === 'queue') return sel.name;
    if (sel.kind === 'topic') return sel.name;
    return `${sel.topic} / ${sel.sub}`;
  }
  protected entityKindLabel(sel: Selection): string {
    return sel.kind === 'queue' ? 'Queue' : sel.kind === 'topic' ? 'Topic' : 'Subscription';
  }
  protected totalTopicMessages(topic: SbTopic): number {
    return topic.subscriptions.reduce((n, s) => n + s.messages.length, 0);
  }
  protected isSelectedMessage(id: string): boolean {
    return this.selectedMessageId() === id;
  }
  protected sequenceOf(msg: SbMessage): number {
    const ent = this.activeEntity();
    if (!ent) return 0;
    const list = this.tab() === 'dead' ? ent.deadLetters : ent.messages;
    const idx = list.findIndex((m) => m.id === msg.id);
    return idx >= 0 ? idx + 1 : 0;
  }
  protected messageState(msg: SbMessage): string {
    if (msg.deadLetterReason) return 'Dead-lettered';
    return msg.lockToken ? 'Locked (peek-lock)' : 'Active';
  }

  /* --------------------------------------------------------------- helpers */

  protected truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }
  protected shortTime(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  protected fullTime(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
  }
  protected copy(text: string): void {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  }

  /* --------------------------------------------------------------- actions */

  protected async createQueue(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newQueue().trim();
    if (!name) return;
    await this.store.createSbQueue(name);
    this.newQueue.set('');
    this.selectQueue(name);
  }

  protected async createTopic(event: Event): Promise<void> {
    event.preventDefault();
    const name = this.newTopic().trim();
    if (!name) return;
    await this.store.createSbTopic(name);
    this.newTopic.set('');
    this.selectTopic(name);
  }

  protected async createSubscription(event: Event, topic: string): Promise<void> {
    event.preventDefault();
    const name = this.newSubscription().trim();
    if (!name) return;
    await this.store.sbCreateSubscription(topic, name);
    this.newSubscription.set('');
    this.selectSubscription(topic, name);
  }

  protected async sendMessage(event: Event): Promise<void> {
    event.preventDefault();
    const body = this.sendBody().trim();
    const sel = this.selection();
    if (!body || !sel || sel.kind === 'topic') return;
    try {
      if (sel.kind === 'queue') {
        await this.store.sbSendQueue(sel.name, body);
      } else {
        /* Subscriptions cannot be sent to directly: publishing to the topic
           fans a copy out to this subscription (and every other one). */
        await this.store.sbSendTopic(sel.topic, body);
      }
      this.sendBody.set('');
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async sendToTopic(event: Event): Promise<void> {
    event.preventDefault();
    const body = this.sendBody().trim();
    const sel = this.selection();
    if (!body || sel?.kind !== 'topic') return;
    await this.store.sbSendTopic(sel.name, body);
    this.sendBody.set('');
  }

  protected async receiveOldest(): Promise<void> {
    const sel = this.selection();
    if (!sel || sel.kind === 'topic') return;
    try {
      const messages =
        sel.kind === 'queue'
          ? await this.store.sbReceiveQueue(sel.name, 1)
          : await this.store.sbReceiveTopicSubscription(sel.topic, sel.sub, 1);
      if (messages[0]) this.selectedMessageId.set(messages[0].id);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async receiveAndDelete(): Promise<void> {
    const sel = this.selection();
    if (!sel || sel.kind === 'topic') return;
    try {
      const messages =
        sel.kind === 'queue'
          ? await this.store.sbReceiveQueue(sel.name, 1)
          : await this.store.sbReceiveTopicSubscription(sel.topic, sel.sub, 1);
      const first = messages[0];
      if (!first?.lockToken) return;
      if (sel.kind === 'queue') await this.store.sbCompleteQueue(sel.name, first.lockToken);
      else await this.store.sbCompleteTopicSubscription(sel.topic, sel.sub, first.lockToken);
    } catch {
      /* LabStore already logged + toasted the failure. */
    }
  }

  protected async purgeEntity(): Promise<void> {
    const sel = this.selection();
    this.confirmPurge.set(false);
    if (!sel || sel.kind === 'topic') return;
    if (sel.kind === 'queue') await this.store.sbPurgeQueue(sel.name);
    else await this.store.sbPurgeTopicSubscription(sel.topic, sel.sub);
  }

  protected async deleteEntity(): Promise<void> {
    const sel = this.selection();
    this.confirmDelete.set(false);
    if (!sel) return;
    if (sel.kind === 'queue') await this.store.sbDeleteQueue(sel.name);
    else if (sel.kind === 'topic') await this.store.sbDeleteTopic(sel.name);
    else await this.store.sbDeleteTopicSubscription(sel.topic, sel.sub);
    this.selection.set(null);
  }

  /** Token from the live state entity, not the (possibly stale) row copy. */
  private freshLockToken(msg: SbMessage): string | null {
    return this.activeEntity()?.messages.find((m) => m.id === msg.id)?.lockToken ?? msg.lockToken ?? null;
  }

  protected async completeActive(msg: SbMessage): Promise<void> {
    const sel = this.selection();
    const lockToken = this.freshLockToken(msg);
    if (!sel || sel.kind === 'topic' || !lockToken) return;
    try {
      if (sel.kind === 'queue') await this.store.sbCompleteQueue(sel.name, lockToken);
      else await this.store.sbCompleteTopicSubscription(sel.topic, sel.sub, lockToken);
    } catch {
      /* LabStore already logged + toasted the failure (and refreshed state). */
    }
  }

  protected async abandonActive(msg: SbMessage): Promise<void> {
    const sel = this.selection();
    const lockToken = this.freshLockToken(msg);
    if (!sel || sel.kind === 'topic' || !lockToken) return;
    try {
      if (sel.kind === 'queue') await this.store.sbAbandonQueue(sel.name, lockToken);
      else await this.store.sbAbandonTopicSubscription(sel.topic, sel.sub, lockToken);
    } catch {
      /* LabStore already logged + toasted the failure (and refreshed state). */
    }
  }

  protected async resendDeadLetter(msg: SbMessage): Promise<void> {
    const sel = this.selection();
    if (!sel || sel.kind === 'topic') return;
    if (sel.kind === 'queue') await this.store.sbResendDeadLetterQueue(sel.name, msg.id);
    else await this.store.sbResendDeadLetterTopicSubscription(sel.topic, sel.sub, msg.id);
  }
}
