import { Injectable, signal } from '@angular/core';

export type DockTab = 'pipeline' | 'resources' | 'requests' | 'cli';

const REAL_MODE_KEY = 'floci-lab.realMode.v1';

function readRealMode(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(REAL_MODE_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Ephemeral workspace UI state: which dock is open, what's selected/focused. */
@Injectable({ providedIn: 'root' })
export class WorkspaceUi {
  private readonly _dock = signal<DockTab>('pipeline');
  private readonly _selectedApp = signal<string | null>(null);
  private readonly _selectedSlot = signal<'production' | 'staging'>('production');
  private readonly _yamlFocus = signal<{ marker: string; at: number } | null>(null);
  private readonly _cliPrefill = signal<string>('');
  private readonly _realMode = signal<boolean>(readRealMode());

  readonly dock = this._dock.asReadonly();
  readonly selectedApp = this._selectedApp.asReadonly();
  readonly selectedSlot = this._selectedSlot.asReadonly();
  readonly yamlFocus = this._yamlFocus.asReadonly();
  readonly cliPrefill = this._cliPrefill.asReadonly();
  readonly realMode = this._realMode.asReadonly();

  setRealMode(realMode: boolean): void {
    this._realMode.set(realMode);
    try {
      localStorage.setItem(REAL_MODE_KEY, realMode ? 'true' : 'false');
    } catch {
      /* Storage unavailable (private mode / SSR): the in-memory mode still applies. */
    }
  }

  toggleRealMode(): void {
    this.setRealMode(!this._realMode());
  }

  openDock(tab: DockTab): void {
    this._dock.set(tab);
  }

  selectApp(name: string | null): void {
    this._selectedApp.set(name);
  }

  setSlot(slot: 'production' | 'staging'): void {
    this._selectedSlot.set(slot);
  }

  /** Ask the YAML editor to scroll to and briefly highlight `marker`. */
  focusYaml(marker?: string): void {
    this._yamlFocus.set({ marker: marker ?? '', at: Date.now() });
    this._dock.set('pipeline');
  }

  /** Hand a command to the CLI console (and open its dock). */
  prefillCli(command: string): void {
    this._cliPrefill.set(command);
    this._dock.set('cli');
  }

  consumeCliPrefill(): string {
    const value = this._cliPrefill();
    if (value) this._cliPrefill.set('');
    return value;
  }
}
