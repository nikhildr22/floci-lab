import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { LabStore } from './core/lab-store.service';
import { WorkspaceComponent } from './features/workspace/workspace.component';
import { ToastComponent } from './shared/toast/toast.component';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, WorkspaceComponent, ToastComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly store = inject(LabStore);

  constructor() {
    void this.store.init();
  }

  protected reset(): void {
    void this.store.resetLab();
  }
}
