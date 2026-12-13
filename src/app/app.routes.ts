import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'learn' },
  {
    path: 'learn',
    title: 'Learn · Floci Lab',
    loadComponent: () => import('./features/learn/learn.component').then((m) => m.LearnComponent),
  },
  {
    path: 'fix',
    title: 'Fix it · Floci Lab',
    loadComponent: () => import('./features/fixit/fixit.component').then((m) => m.FixitComponent),
  },
  {
    path: 'sandbox',
    title: 'Sandbox · Floci Lab',
    loadComponent: () =>
      import('./features/sandbox/sandbox.component').then((m) => m.SandboxComponent),
  },
  {
    path: 'reference',
    title: 'Reference · Floci Lab',
    loadComponent: () =>
      import('./features/reference/reference.component').then((m) => m.ReferenceComponent),
  },
  { path: '**', redirectTo: 'learn' },
];
