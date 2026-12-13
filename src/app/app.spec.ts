import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { LabState } from './core/models';

const MIN_STATE: LabState = {
  account: 'devstoreaccount1',
  endpoint: 'http://localhost:4577',
  region: 'westus',
  groups: [{ name: 'rg-floci-lab', location: 'westus' }],
  apps: [],
  storage: [{ name: 'devstoreaccount1', kind: 'StorageV2', services: ['blob', 'queue', 'table'] }],
  secrets: [],
  repo: { projectDir: 'MyFunctionApp', framework: 'net10.0', functionName: 'HelloHttp', hasRollForward: true },
  artifact: null,
  lastRun: null,
  lastSwap: null,
  activity: [],
  version: 1,
  containers: [],
  serviceBus: { namespace: 'sb-floci-lab', queues: [], topics: [] },
  eventHubs: { namespace: 'eh-floci-lab', hubs: [] },
  keyVaults: [],
  cosmos: { account: 'cosmos-floci-lab', databases: [] },
  tables: [],
  sql: { server: 'sql-floci-lab', databases: [] },
  caches: [],
};

describe('App shell', () => {
  let httpMock: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('renders the Floci Lab brand and mode tabs', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();

    httpMock.expectOne('/api/health').flush({ ok: true });
    // LabStore.init() awaits health, then GETs state — poll briefly for it.
    let flushed = false;
    for (let i = 0; i < 100 && !flushed; i++) {
      const reqs = httpMock.match('/api/state');
      if (reqs.length > 0) {
        reqs[0]!.flush(MIN_STATE);
        flushed = true;
      } else {
        await new Promise((r) => setTimeout(r, 5));
      }
    }
    expect(flushed).toBe(true);
    await fixture.whenStable();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.brand-name')?.textContent).toContain('Floci Lab');
    expect(el.querySelectorAll('.mode-tab').length).toBe(4);
    expect(el.querySelector('app-workspace')).toBeTruthy();
  });
});
