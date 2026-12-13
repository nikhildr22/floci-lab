import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/** Tiny inline SVG icon set. No external assets. */
@Component({
  selector: 'app-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      @switch (name()) {
        @case ('play') { <path d="M7 4.5v15l13-7.5-13-7.5Z" fill="currentColor" stroke="none"/> }
        @case ('check') { <path d="M4.5 12.5 9.5 17.5 19.5 6.5"/> }
        @case ('x') { <path d="M5 5l14 14M19 5 5 19"/> }
        @case ('cloud') {
          <path d="M7 18h9.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 5.6 8.4 4.4 4.4 0 0 0 7 18Z"/>
          <path d="M9 21.5h6"/>
        }
        @case ('terminal') {
          <path d="M5 6.5 10 11l-5 4.5M13.5 16.5H19"/>
          <rect x="3" y="4" width="18" height="16" rx="2.5"/>
        }
        @case ('package') {
          <path d="M12 3 4 6.8v10.4L12 21l8-3.8V6.8L12 3Z"/>
          <path d="M4 6.8 12 10.6 20 6.8M12 10.6V21"/>
        }
        @case ('cube') {
          <path d="M12 3 4 6.8v10.4L12 21l8-3.8V6.8L12 3Z"/>
          <path d="M4 6.8 12 10.6 20 6.8M12 10.6V21"/>
        }
        @case ('key') {
          <circle cx="8" cy="15.5" r="4.5"/>
          <path d="M11.2 12.3 20 3.5M16.5 6.8l3 3M14 9.3l2.2 2.2"/>
        }
        @case ('layers') {
          <path d="m12 3 9 4.8-9 4.8-9-4.8L12 3Z"/>
          <path d="m3 12.2 9 4.8 9-4.8M3 16.7l9 4.8 9-4.8"/>
        }
        @case ('settings') {
          <circle cx="12" cy="12" r="3.2"/>
          <path d="M12 3.5v2.4M12 18.1v2.4M3.5 12h2.4M18.1 12h2.4M6 6l1.7 1.7M16.3 16.3 18 18M18 6l-1.7 1.7M7.7 16.3 6 18"/>
        }
        @case ('refresh') { <path d="M20 12a8 8 0 1 1-2.3-5.7M20 3.5v4h-4"/> }
        @case ('arrow') { <path d="M4 12h15M13.5 5.5 20 12l-6.5 6.5"/> }
        @case ('back') { <path d="M20 12H5M10.5 5.5 4 12l6.5 6.5"/> }
        @case ('chevron') { <path d="m6 9.5 6 6 6-6"/> }
        @case ('alert') {
          <path d="M12 4 2.8 20h18.4L12 4Z"/>
          <path d="M12 10v4.4M12 17.2v.2"/>
        }
        @case ('rocket') {
          <path d="M12 15c5-3.5 7-8.5 7-12-3.5 0-8.5 2-12 7l-3.5-.5L5 13l3.5 1.5L10 18l-.5 3.5L13 20c1.2 0 2-.3 2-2Z"/>
          <circle cx="14.5" cy="9.5" r="1.8"/>
        }
        @case ('shield') {
          <path d="M12 3 5 5.6v5.2c0 4.6 3 8.5 7 10.2 4-1.7 7-5.6 7-10.2V5.6L12 3Z"/>
          <path d="m9 11.8 2.2 2.2L15.4 9.8"/>
        }
        @case ('lock') {
          <rect x="5" y="10.5" width="14" height="9.5" rx="2"/>
          <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>
          <circle cx="12" cy="15.2" r="1.4" fill="currentColor" stroke="none"/>
        }
        @case ('plus') { <path d="M12 5v14M5 12h14"/> }
        @case ('trash') {
          <path d="M4 6.5h16M9.5 6.5v-2h5v2M6.5 6.5 8 20h8l1.5-13.5M10 10.5v6M14 10.5v6"/>
        }
        @case ('search') {
          <circle cx="10.5" cy="10.5" r="6.5"/>
          <path d="m15.5 15.5 5 5"/>
        }
        @case ('copy') {
          <rect x="9" y="9" width="11" height="12" rx="2"/>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
        }
        @case ('swap') { <path d="M7 4v13M4 7l3-3 3 3M17 20V7M14 17l3 3 3-3"/> }
        @case ('stop') { <rect x="6" y="6" width="12" height="12" rx="1.5"/> }
        @case ('list') { <path d="M8.5 6.5H20M8.5 12H20M8.5 17.5H20M4 6.5h.1M4 12h.1M4 17.5h.1"/> }
        @default { <circle cx="12" cy="12" r="8.5"/> }
      }
    </svg>
  `,
  styles: [
    `
      :host { display: inline-grid; place-items: center; width: 1.15em; height: 1.15em; flex: 0 0 auto; }
      svg { width: 100%; height: 100%; display: block; }
    `,
  ],
})
export class IconComponent {
  readonly name = input.required<string>();
  protected readonly _unused = computed(() => this.name());
}
