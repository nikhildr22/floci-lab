import { Injectable, signal } from '@angular/core';

const STORAGE_KEY = 'floci-lab.progress.v1';

interface ProgressData {
  lessons: string[];
  challenges: string[];
  lessonAttempts: Record<string, number>;
  challengeAttempts: Record<string, number>;
}

function load(): ProgressData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ProgressData>;
      return {
        lessons: parsed.lessons ?? [],
        challenges: parsed.challenges ?? [],
        lessonAttempts: parsed.lessonAttempts ?? {},
        challengeAttempts: parsed.challengeAttempts ?? {},
      };
    }
  } catch {
    /* storage unavailable (private mode, file:// quirks) — fall through */
  }
  return { lessons: [], challenges: [], lessonAttempts: {}, challengeAttempts: {} };
}

/** Persisted learner progress: completions + attempt counters, in localStorage. */
@Injectable({ providedIn: 'root' })
export class ProgressStore {
  private readonly _completedLessons = signal<ReadonlySet<string>>(new Set());
  private readonly _solvedChallenges = signal<ReadonlySet<string>>(new Set());
  private readonly _lessonAttempts = signal<Record<string, number>>({});
  private readonly _challengeAttempts = signal<Record<string, number>>({});

  readonly completedLessons = this._completedLessons.asReadonly();
  readonly solvedChallenges = this._solvedChallenges.asReadonly();
  readonly lessonAttempts = this._lessonAttempts.asReadonly();
  readonly challengeAttempts = this._challengeAttempts.asReadonly();

  constructor() {
    const data = load();
    this._completedLessons.set(new Set(data.lessons));
    this._solvedChallenges.set(new Set(data.challenges));
    this._lessonAttempts.set(data.lessonAttempts);
    this._challengeAttempts.set(data.challengeAttempts);
  }

  isLessonDone(id: string): boolean {
    return this._completedLessons().has(id);
  }

  isChallengeDone(id: string): boolean {
    return this._solvedChallenges().has(id);
  }

  markLesson(id: string): void {
    if (this._completedLessons().has(id)) return;
    this._completedLessons.update((set) => new Set(set).add(id));
    this.persist();
  }

  markChallenge(id: string): void {
    if (this._solvedChallenges().has(id)) return;
    this._solvedChallenges.update((set) => new Set(set).add(id));
    this.persist();
  }

  bumpLessonAttempt(id: string): void {
    this._lessonAttempts.update((map) => ({ ...map, [id]: (map[id] ?? 0) + 1 }));
    this.persist();
  }

  bumpChallengeAttempt(id: string): void {
    this._challengeAttempts.update((map) => ({ ...map, [id]: (map[id] ?? 0) + 1 }));
    this.persist();
  }

  reset(): void {
    this._completedLessons.set(new Set());
    this._solvedChallenges.set(new Set());
    this._lessonAttempts.set({});
    this._challengeAttempts.set({});
    this.persist();
  }

  private persist(): void {
    try {
      const data: ProgressData = {
        lessons: [...this._completedLessons()],
        challenges: [...this._solvedChallenges()],
        lessonAttempts: this._lessonAttempts(),
        challengeAttempts: this._challengeAttempts(),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      /* ignore */
    }
  }
}
