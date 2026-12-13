#!/usr/bin/env node
/* Floci Lab content validator — end-to-end, against the live API.
 *
 * Usage:
 *   npm run api                       # terminal 1: API on http://localhost:5080
 *   npx tsx scripts/validate-content.mjs
 *
 * Env:
 *   FLOCI_API_URL   API base URL (default http://localhost:5080)
 *
 * Exit codes: 0 = all expectations hold · 1 = validation failures ·
 *             2 = API unreachable, or content cannot be loaded (run under tsx)
 *
 * What it does:
 *   1. Structural checks on the TypeScript curriculum data (unique ids,
 *      non-info lesson steps have checks, minimum counts, non-empty icons).
 *   2. Replays the "solution path" of every lesson step against the API and
 *      runs each step's checks server-side via POST /api/check.
 *   3. For every challenge: starter (setup + yaml) MUST fail its goal, then
 *      the solution (setup + solution.ops, solution.yaml) MUST pass it.
 *   4. For every template: setup + pipeline run must not produce HTTP
 *      transport errors (run status is informational only).
 * Execution is sequential; lessons/challenges continue after a failure so
 * the summary reports everything that is broken in one pass.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API_BASE = (process.env.FLOCI_API_URL ?? 'http://localhost:5080').replace(/\/+$/, '');
const TIMEOUT_MS = 15000;
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app', 'data');

/* The lab's seeded dev secret (LabEngine.StorageConnectionString / SPEC §1).
   Used only as a fallback when a set-setting step resolves through a
   `secretName` check but the lesson setup has no matching setSecret op. */
const KNOWN_SECRETS = {
  STORAGE_CONNECTION_STRING:
    'DefaultEndpointsProtocol=http;AccountName=devstoreaccount1;AccountKey=FAKEDEVLOCALKEY000000000000000000000000000000000000000000000000000000000000000==;BlobEndpoint=http://127.0.0.1:4577/devstoreaccount1;QueueEndpoint=http://127.0.0.1:4577/devstoreaccount1-queue;TableEndpoint=http://127.0.0.1:4577/devstoreaccount1-table;',
};

/* ------------------------------------------------------------------ http */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function describeError(e) {
  if (e instanceof HttpError) return `HTTP ${e.status}: ${e.message}`;
  return e?.message ? String(e.message) : String(e);
}

/** JSON request with timeout. Throws HttpError on non-2xx. */
async function api(requestPath, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${API_BASE}${requestPath}`, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timedOut = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    throw new Error(timedOut ? `request timed out after ${TIMEOUT_MS}ms` : describeError(e));
  }
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!res.ok) {
    const message =
      json?.error?.message ??
      (typeof json?.error === 'string' ? json.error : undefined) ??
      json?.message ??
      (text ? text.slice(0, 300) : `HTTP ${res.status}`);
    throw new HttpError(res.status, message);
  }
  if (text && json === null) {
    throw new Error(`non-JSON response from ${requestPath}: ${text.slice(0, 200)}`);
  }
  return json;
}

async function checkApi(checks, yaml) {
  const resp = await api('/api/check', { method: 'POST', body: { checks, yaml: yaml ?? '' } });
  const results = Array.isArray(resp?.results) ? resp.results : [];
  const passed = typeof resp?.passed === 'boolean' ? resp.passed : results.every((r) => r.passed);
  return { passed, results: results.map((r) => ({ label: r?.label ?? '(unlabeled)', passed: r?.passed === true, detail: r?.detail ?? '' })) };
}

/** Run the pipeline; HTTP errors are reported, not thrown. */
async function runPipelineMaybe(yaml) {
  if (!yaml || !String(yaml).trim()) return { skipped: true };
  try {
    const resp = await api('/api/pipeline/run', { method: 'POST', body: { yaml } });
    return { run: resp?.run ?? null, state: resp?.state ?? null };
  } catch (e) {
    return { error: describeError(e) };
  }
}

/* ------------------------------------------------------------ data loading */

async function loadDataModule(fileName) {
  const filePath = path.join(DATA_DIR, fileName);
  if (!existsSync(filePath)) return { missing: true, mod: null };
  try {
    const mod = await import(pathToFileURL(filePath).href);
    return { missing: false, mod };
  } catch (e) {
    if (e?.code === 'ERR_UNKNOWN_FILE_EXTENSION' || /Unknown file extension/.test(e?.message ?? '')) {
      console.error(`[FAIL] Cannot import TypeScript data (${fileName}) with plain node.`);
      console.error('       Re-run with:  npx tsx scripts/validate-content.mjs');
      process.exit(2);
    }
    throw e;
  }
}

/** Pick the first named array export, else any exported array, else null. */
function pickArray(mod, names) {
  if (!mod) return { name: null, value: null };
  for (const n of names) if (Array.isArray(mod[n])) return { name: n, value: mod[n] };
  for (const [k, v] of Object.entries(mod)) if (Array.isArray(v)) return { name: k, value: v };
  return { name: null, value: null };
}

/** Reference data may be sections (each with cards) or a flat card list. */
function extractReference(mod) {
  if (!mod) return { sections: [], cards: [] };
  let sections = [];
  let flat = [];
  const consider = (v) => {
    if (!Array.isArray(v) || v.length === 0) return;
    if (!sections.length && v.some((i) => i && Array.isArray(i.cards))) sections = v;
    else if (!flat.length && v.some((i) => i && typeof i === 'object' && 'body' in i && !Array.isArray(i.cards))) flat = v;
  };
  for (const n of ['REFERENCE_SECTIONS', 'REFERENCE', 'REFERENCE_CARDS', 'SECTIONS', 'CARDS']) consider(mod[n]);
  for (const v of Object.values(mod)) consider(v);
  const cards = sections.length ? sections.flatMap((s) => (Array.isArray(s?.cards) ? s.cards : [])) : flat;
  return { sections, cards };
}

function normalizeChecks(check) {
  if (check === undefined || check === null) return [];
  const arr = Array.isArray(check) ? check : [check];
  return arr.filter((c) => c && typeof c === 'object');
}

const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
const enc = encodeURIComponent;

/* ------------------------------------------------------- structural checks */

const structuralProblems = [];
function structural(scope, message) {
  structuralProblems.push(`${scope}: ${message}`);
  console.log(`  [FAIL] ${scope}: ${message}`);
}

function checkUniqueIds(items, scope) {
  const seen = new Set();
  for (const item of items) {
    const id = item?.id;
    if (!nonEmpty(id)) {
      structural(scope, `item without a non-empty id: ${JSON.stringify(item)?.slice(0, 80)}`);
      continue;
    }
    if (seen.has(id)) structural(scope, `duplicate id '${id}'`);
    seen.add(id);
  }
}

function checkIcons(items, scope) {
  for (const item of items) {
    if (!nonEmpty(item?.icon)) structural(scope, `'${item?.id ?? '?'}' has an empty/missing icon`);
  }
}

function checkCount(label, actual, min, present, fileName) {
  if (!present) {
    console.log(`  [SKIP] ${label}: ${fileName} not found — section skipped (${actual} items, needs >= ${min} once authored)`);
    return;
  }
  if (actual < min) structural(label, `only ${actual} item(s), need >= ${min}`);
  else console.log(`  [OK]   ${label}: ${actual} (need >= ${min})`);
}

/* ------------------------------------------------------------ yaml fixups */

/** Collect the text expectations of the yaml-oriented checks in a step. */
function yamlExpectations(checks) {
  const exp = { contains: [], notContains: [], mustContain: [], forbidden: [] };
  for (const c of checks) {
    if (c.type === 'yamlContains') exp.contains.push(...(c.patterns ?? []));
    else if (c.type === 'yamlNotContains') exp.notContains.push(...(c.patterns ?? []));
    else if (c.type === 'secretScan') {
      exp.mustContain.push(...(c.mustContain ?? []));
      exp.forbidden.push(...(c.forbidden ?? []));
    }
  }
  return exp;
}

function yamlUnsatisfied(text, exp) {
  const out = [];
  for (const p of exp.contains) if (!text.includes(p)) out.push(`yamlContains '${p}'`);
  for (const p of exp.mustContain) if (!text.includes(p)) out.push(`mustContain '${p}'`);
  for (const p of exp.notContains) if (text.includes(p)) out.push(`yamlNotContains '${p}' (still present)`);
  for (const p of exp.forbidden) if (text.includes(p)) out.push(`forbidden '${p}' (still present)`);
  return out;
}

/**
 * Deterministic edit-yaml fixups keyed on the step's check patterns:
 *  - `workingDirectory: X` missing -> insert after the zip script line
 *  - `variables:` / `appName: hello-lab`-style patterns -> add variables block
 *  - `AzureWebJobsStorage=$(SECRET)` / secretScan mustContain `$(SECRET)`
 *    -> rewrite the AzureWebJobsStorage line (drops any inline leaked key)
 */
function applyYamlFixups(yaml, checks) {
  const exp = yamlExpectations(checks);
  const applied = [];
  let text = yaml ?? '';

  /* 1. workingDirectory after the zip step */
  const wdPatterns = [...exp.contains, ...exp.mustContain].filter((p) => /^workingDirectory:\s*\S+\s*$/.test(p));
  for (const pattern of wdPatterns) {
    if (text.includes(pattern)) continue;
    const value = pattern.match(/^workingDirectory:\s*(\S+)\s*$/)[1];
    const lines = text.split('\n');
    const idx = lines.findIndex((l) => /(?:^|\s)script:\s*[^\n]*\bzip\b/.test(l) || /^\s*-\s*zip\b/.test(l));
    if (idx < 0) continue;
    const m = lines[idx].match(/^(\s*)(-\s+)?/);
    const indent = (m?.[1] ?? '') + (m?.[2] ? '  ' : '');
    if (/^\s*workingDirectory:/.test(lines[idx + 1] ?? '')) lines[idx + 1] = `${indent}workingDirectory: ${value}`;
    else lines.splice(idx + 1, 0, `${indent}workingDirectory: ${value}`);
    text = lines.join('\n');
    applied.push(`inserted '${pattern}' after the zip step`);
  }

  /* 2. variables block */
  const referenced = (key) => text.includes(`$(${key})`);
  const varPatterns = [...exp.contains, ...exp.mustContain].filter((p) => {
    const m = p.match(/^([A-Za-z_][\w]*):\s+\S/);
    if (!m) return false;
    if (m[1] === 'workingDirectory' || m[1] === 'AzureWebJobsStorage') return false;
    return exp.contains.includes('variables:') || referenced(m[1]);
  });
  for (const pattern of varPatterns) {
    if (text.includes(pattern)) continue;
    const lines = text.split('\n');
    const key = pattern.match(/^([A-Za-z_][\w]*):/)[1];
    const varIdx = lines.findIndex((l) => /^variables:\s*$/.test(l));
    if (varIdx >= 0) {
      let lastChild = varIdx;
      let childIndent = '  ';
      const existing = new Set();
      for (let i = varIdx + 1; i < lines.length; i++) {
        const cm = lines[i].match(/^(\s+)([A-Za-z_][\w]*):/);
        if (!cm) {
          if (lines[i].trim() === '') continue;
          break;
        }
        existing.add(cm[2]);
        childIndent = cm[1];
        lastChild = i;
      }
      if (!existing.has(key)) {
        lines.splice(lastChild + 1, 0, `${childIndent}${pattern}`);
        text = lines.join('\n');
        applied.push(`added '${pattern}' to the existing variables block`);
      }
    } else {
      const triggerIdx = lines.findIndex((l) => /^trigger:/.test(l));
      const missing = varPatterns.filter((p) => !text.includes(p));
      const block = ['variables:', ...missing.map((p) => `  ${p}`)];
      lines.splice(triggerIdx >= 0 ? triggerIdx + 1 : 0, 0, ...block);
      text = lines.join('\n');
      applied.push(`prepended variables block (${missing.join(', ')})`);
      break;
    }
  }

  /* 3. AzureWebJobsStorage secret reference */
  let desiredRef = null;
  for (const p of exp.contains) {
    const m = p.match(/^AzureWebJobsStorage\s*=\s*(\$\([^)]+\))$/);
    if (m) desiredRef = m[1];
  }
  if (!desiredRef) {
    for (const p of exp.mustContain) if (/^\$\([^)]+\)$/.test(p)) { desiredRef = p; break; }
  }
  if (
    !desiredRef &&
    exp.forbidden.some((f) => f.includes('AccountKey=') || f.includes('DefaultEndpointsProtocol=')) &&
    /AzureWebJobsStorage=/.test(text)
  ) {
    desiredRef = '$(STORAGE_CONNECTION_STRING)';
  }
  if (desiredRef) {
    const lines = text.split('\n');
    let changed = false;
    let found = false;
    lines.forEach((l, i) => {
      const m = l.match(/^(\s*(?:-\s*)?)AzureWebJobsStorage\s*=.*/);
      if (!m) return;
      found = true;
      const repl = `${m[1]}AzureWebJobsStorage=${desiredRef}`;
      if (repl !== l) { lines[i] = repl; changed = true; }
    });
    if (!found) {
      const ai = lines.findIndex((l) => /appSettings:/.test(l));
      if (ai >= 0) {
        const indent = `${lines[ai].match(/^(\s*)/)?.[1] ?? ''}  `;
        lines.splice(ai + 1, 0, `${indent}AzureWebJobsStorage=${desiredRef}`);
        changed = true;
      }
    }
    if (changed) {
      text = lines.join('\n');
      applied.push(`set AzureWebJobsStorage=${desiredRef}`);
    }
  }

  return { yaml: text, applied, unsatisfied: yamlUnsatisfied(text, exp) };
}

/* ------------------------------------------------------------ step actions */

function collectSecrets(ops) {
  const map = new Map();
  for (const op of ops ?? []) {
    if (String(op?.op ?? '').toLowerCase() === 'setsecret' && nonEmpty(op.name)) map.set(op.name, op.value ?? '');
  }
  return map;
}

function firstAppName(state) {
  return state?.apps?.[0]?.name ?? 'hello-lab';
}

/** Simulate one lesson step's task. Returns {state?, yaml?, notes, skipped?}. */
async function simulateStep(step, checks, ctx) {
  const task = step.task;
  const notes = [];
  if (!task) return { notes: ['no task (check-only step)'] };

  switch (task.kind) {
    case 'create-app': {
      const d = task.defaults ?? {};
      const body = { name: d.name, stack: d.stack };
      if (d.runtime !== undefined) body.runtime = d.runtime;
      if (d.scriptRoot !== undefined) body.scriptRoot = d.scriptRoot;
      if (d.settings !== undefined) body.settings = d.settings;
      const state = await api('/api/apps', { method: 'POST', body });
      notes.push(`created app '${d.name}'`);
      return { state, notes };
    }

    case 'set-setting': {
      const settingCheck =
        checks.find((c) => c.type === 'setting' && c.key === task.key) ?? checks.find((c) => c.type === 'setting');
      const app = task.app ?? settingCheck?.app ?? firstAppName(ctx.state);
      let value = task.value;
      let source = 'task.value';
      if (value === undefined && settingCheck) {
        if (typeof settingCheck.value === 'string') {
          value = settingCheck.value;
          source = 'check value';
        } else if (settingCheck.secretName) {
          if (ctx.secrets.has(settingCheck.secretName)) {
            value = ctx.secrets.get(settingCheck.secretName);
            source = `secret ${settingCheck.secretName} from lesson setup`;
          } else if (KNOWN_SECRETS[settingCheck.secretName] !== undefined) {
            value = KNOWN_SECRETS[settingCheck.secretName];
            source = `known Floci dev secret ${settingCheck.secretName}`;
          }
        }
      }
      if (value === undefined || value === null) {
        return {
          skipped: `set-setting '${task.key}': no value on the task and no resolvable check/secret value`,
          notes,
        };
      }
      const state = await api(`/api/apps/${enc(app)}/settings/${enc(task.key)}`, {
        method: 'PUT',
        body: { value: String(value) },
      });
      notes.push(`set ${task.key} on ${app} (${source})`);
      return { state, notes };
    }

    case 'edit-yaml': {
      const fx = applyYamlFixups(ctx.yaml, checks);
      if (fx.unsatisfied.length && fx.applied.length === 0) {
        return {
          skipped: `edit-yaml auto-fix unavailable for: ${fx.unsatisfied.join('; ')}`,
          notes,
          yaml: fx.yaml,
        };
      }
      for (const a of fx.applied) notes.push(`yaml fix: ${a}`);
      return { notes, yaml: fx.yaml };
    }

    case 'run-pipeline': {
      const resp = await api('/api/pipeline/run', { method: 'POST', body: { yaml: ctx.yaml } });
      const run = resp?.run;
      notes.push(run ? `pipeline ${run.id ?? ''} -> ${run.status ?? '?'}`.trim() : 'pipeline ran');
      return { state: resp?.state ?? ctx.state, notes };
    }

    case 'invoke': {
      const invokeCheck = checks.find((c) => c.type === 'invoke');
      const app = task.app ?? invokeCheck?.app ?? firstAppName(ctx.state);
      const fn = task.function ?? invokeCheck?.function ?? ctx.state?.repo?.functionName ?? 'HelloHttp';
      const slot = task.slot ?? invokeCheck?.slot ?? 'production';
      const params = new URLSearchParams();
      const name = task.name ?? invokeCheck?.queryName;
      if (name !== undefined && name !== null && name !== '') params.set('name', String(name));
      params.set('slot', String(slot));
      const resp = await api(`/api/apps/${enc(app)}/invoke/${enc(fn)}?${params.toString()}`);
      const result = resp?.result;
      notes.push(`invoked ${fn} on ${app}/${slot}${result ? ` -> HTTP ${result.status}` : ''}`);
      return { state: resp?.state ?? ctx.state, notes };
    }

    case 'swap': {
      const swapCheck = checks.find((c) => c.type === 'swap');
      const app = task.app ?? swapCheck?.app ?? firstAppName(ctx.state);
      const source = swapCheck?.source ?? 'staging';
      const target = swapCheck?.target ?? 'production';
      const state = await api(`/api/apps/${enc(app)}/swap`, { method: 'POST', body: { source, target } });
      notes.push(`swapped ${app}: ${source} -> ${target}`);
      return { state, notes };
    }

    case 'cli': {
      const command = task.placeholder ?? task.command ?? '';
      if (!String(command).trim()) return { skipped: 'cli task has no placeholder/command to run', notes };
      const resp = await api('/api/cli', { method: 'POST', body: { command: String(command) } });
      if (resp?.exitCode !== 0) notes.push(`cli exited ${resp?.exitCode} for: ${command}`);
      else notes.push(`cli ok: ${command}`);
      return { state: resp?.state ?? ctx.state, notes };
    }

    default:
      return { skipped: `unknown task kind '${task.kind}'`, notes };
  }
}

/* ------------------------------------------------------------- validation */

async function validateLesson(lesson) {
  const steps = Array.isArray(lesson.steps) ? lesson.steps : [];
  const out = { id: lesson.id, total: steps.length, passed: 0, failed: 0, skipped: 0, notRun: 0, skips: [], failures: [] };

  let state;
  try {
    state = await api('/api/lab/setup', { method: 'POST', body: { ops: lesson.setup ?? [] } });
  } catch (e) {
    out.failures.push(`setup failed: ${describeError(e)}`);
    out.failed = steps.filter((s) => !s.info).length || steps.length;
    out.notRun = steps.length - out.failed;
    return out;
  }

  let yaml = lesson.yaml ?? '';
  const secrets = collectSecrets(lesson.setup);

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const stepLabel = `${lesson.id}/${step?.id ?? `#${i + 1}`}`;
    if (step?.info) {
      out.passed++;
      continue;
    }
    const checks = normalizeChecks(step?.check);
    if (!checks.length) {
      out.failed++;
      out.failures.push(`${stepLabel}: non-info step has no checks (structural rule)`);
      out.notRun = steps.length - i - 1;
      break;
    }

    let notes = [];
    let skippedReason = null;
    try {
      const r = await simulateStep(step, checks, { state, yaml, secrets });
      if (r.state) state = r.state;
      if (r.yaml !== undefined) yaml = r.yaml;
      notes = r.notes ?? [];
      skippedReason = r.skipped ?? null;
    } catch (e) {
      if (e instanceof HttpError && e.status >= 400 && e.status < 500) {
        notes.push(`action HTTP ${e.status}: ${e.message}`);
      } else {
        out.failed++;
        out.failures.push(`${stepLabel}: action failed (${describeError(e)})`);
        out.notRun = steps.length - i - 1;
        break;
      }
    }

    if (skippedReason) {
      out.skipped++;
      out.skips.push(`${stepLabel}: ${skippedReason}`);
      continue;
    }

    let resp;
    try {
      resp = await checkApi(checks, yaml);
    } catch (e) {
      out.failed++;
      out.failures.push(`${stepLabel}: check request failed (${describeError(e)})`);
      out.notRun = steps.length - i - 1;
      break;
    }

    if (resp.passed) {
      out.passed++;
    } else {
      out.failed++;
      const failed = resp.results.filter((r) => !r.passed);
      if (notes.length) out.failures.push(`${stepLabel}: notes: ${notes.join(' | ')}`);
      if (failed.length) {
        for (const f of failed) out.failures.push(`${stepLabel}: check FAIL '${f.label}' — ${f.detail}`);
      } else {
        out.failures.push(`${stepLabel}: checks failed (no per-check detail returned)`);
      }
      out.notRun = steps.length - i - 1;
      break; // continue with the next lesson
    }
  }
  return out;
}

async function validateChallenge(ch) {
  const out = { id: ch.id, starterOk: false, solutionOk: false, problems: [], notes: [] };
  const goal = normalizeChecks(ch.goal);
  const starterYaml = ch.yaml ?? '';

  /* Starter: setup + yaml must FAIL the goal. */
  try {
    await api('/api/lab/setup', { method: 'POST', body: { ops: ch.setup ?? [] } });
    const run = await runPipelineMaybe(starterYaml);
    if (run.error) out.notes.push(`starter pipeline HTTP error: ${run.error}`);
    else if (run.run) out.notes.push(`starter pipeline -> ${run.run.status ?? '?'}`);
    const resp = await checkApi(goal, starterYaml);
    if (resp.passed) out.problems.push('starter already passes goal (broken starter)');
    else out.starterOk = true;
  } catch (e) {
    out.problems.push(`starter setup/check error: ${describeError(e)}`);
  }

  /* Solution: setup + solution.ops, solution.yaml must PASS the goal. */
  try {
    const ops = [...(ch.setup ?? []), ...(ch.solution?.ops ?? [])];
    const solYaml = ch.solution?.yaml ?? starterYaml;
    await api('/api/lab/setup', { method: 'POST', body: { ops } });
    const run = await runPipelineMaybe(solYaml);
    if (run.error) out.problems.push(`solution pipeline HTTP error: ${run.error}`);
    else if (run.run) out.notes.push(`solution pipeline -> ${run.run.status ?? '?'}`);
    const resp = await checkApi(goal, solYaml);
    if (resp.passed) {
      out.solutionOk = true;
    } else {
      const failed = resp.results.filter((r) => !r.passed).map((f) => `'${f.label}' — ${f.detail}`);
      out.problems.push(`solution does not pass goal${failed.length ? `: ${failed.join(' | ')}` : ''}`);
    }
  } catch (e) {
    out.problems.push(`solution setup/check error: ${describeError(e)}`);
  }

  return out;
}

async function validateTemplate(t) {
  const out = { id: t.id, ok: true, problems: [], note: '' };
  try {
    await api('/api/lab/setup', { method: 'POST', body: { ops: t.setup ?? [] } });
  } catch (e) {
    out.ok = false;
    out.problems.push(`setup failed: ${describeError(e)}`);
    return out;
  }
  const run = await runPipelineMaybe(t.yaml ?? '');
  if (run.skipped) out.note = 'no yaml to run';
  else if (run.error) {
    out.ok = false;
    out.problems.push(`pipeline HTTP error: ${run.error}`);
  } else {
    out.note = `run ${run.run?.id ?? '?'} -> ${run.run?.status ?? '?'}`;
  }
  return out;
}

/* ------------------------------------------------------------------- main */

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Usage: npx tsx scripts/validate-content.mjs');
    console.log('Env:   FLOCI_API_URL (default http://localhost:5080) — API must be running.');
    console.log('Exit:  0 pass · 1 validation failures · 2 API unreachable / cannot load content.');
    return;
  }

  console.log('Floci Lab — content validator');
  console.log(`API: ${API_BASE}`);
  console.log('');

  /* Load curriculum data (challenges/templates/reference degrade gracefully). */
  const lessonsMod = await loadDataModule('lessons.ts');
  const challengesMod = await loadDataModule('challenges.ts');
  const templatesMod = await loadDataModule('templates.ts');
  const referenceMod = await loadDataModule('reference.ts');

  const lessons = pickArray(lessonsMod.mod, ['LESSONS', 'lessons', 'default']).value ?? [];
  const challenges = pickArray(challengesMod.mod, ['CHALLENGES', 'challenges', 'default']).value ?? [];
  const templates = pickArray(templatesMod.mod, ['TEMPLATES', 'LAB_TEMPLATES', 'SANDBOX_TEMPLATES', 'templates', 'default']).value ?? [];
  const reference = extractReference(referenceMod.mod);

  /* Structural checks */
  console.log('== Structural checks ==');
  if (lessonsMod.missing) structural('lessons', 'src/app/data/lessons.ts is missing — cannot validate lessons');
  const lessonsPresent = !lessonsMod.missing;
  checkCount('lessons', lessons.length, 5, lessonsPresent, 'lessons.ts');
  checkCount('challenges', challenges.length, 5, !challengesMod.missing, 'challenges.ts');
  checkCount('templates', templates.length, 3, !templatesMod.missing, 'templates.ts');
  checkCount('reference cards', reference.cards.length, 10, !referenceMod.missing, 'reference.ts');

  if (lessonsPresent) {
    checkUniqueIds(lessons, 'lessons');
    checkIcons(lessons, 'lessons');
    for (const lesson of lessons) {
      const steps = Array.isArray(lesson?.steps) ? lesson.steps : [];
      if (!steps.length) structural(`lesson '${lesson?.id}'`, 'has no steps');
      const stepIds = new Set();
      steps.forEach((step, i) => {
        const label = `lesson '${lesson?.id}' step '${step?.id ?? `#${i + 1}`}'`;
        if (step?.id) {
          if (stepIds.has(step.id)) structural(label, 'duplicate step id within lesson');
          stepIds.add(step.id);
        }
        if (!step?.info && !normalizeChecks(step?.check).length) {
          structural(label, 'non-info step has no check(s)');
        }
      });
    }
  }
  if (!challengesMod.missing) {
    checkUniqueIds(challenges, 'challenges');
    checkIcons(challenges, 'challenges');
    for (const ch of challenges) {
      if (!normalizeChecks(ch?.goal).length) structural(`challenge '${ch?.id}'`, 'goal is empty/missing');
      if (!ch?.solution || typeof ch.solution !== 'object') {
        structural(`challenge '${ch?.id}'`, 'solution is missing');
      } else if (!Array.isArray(ch.solution.text) || !ch.solution.text.length) {
        structural(`challenge '${ch?.id}'`, 'solution.text is empty/missing');
      }
    }
  }
  if (!templatesMod.missing) {
    checkUniqueIds(templates, 'templates');
    checkIcons(templates, 'templates');
    for (const t of templates) {
      if (typeof t?.yaml !== 'string') structural(`template '${t?.id}'`, 'yaml is not a string');
    }
  }
  if (!referenceMod.missing) {
    checkUniqueIds(reference.cards, 'reference cards');
    checkIcons(reference.cards, 'reference cards');
    checkIcons(reference.sections, 'reference sections');
  }
  console.log('');

  /* API must be reachable */
  let healthy = false;
  try {
    const h = await api('/api/health');
    healthy = h?.ok === true;
    if (!healthy) throw new Error(`unexpected /api/health response: ${JSON.stringify(h)?.slice(0, 120)}`);
  } catch (e) {
    console.error(`[FAIL] API unreachable at ${API_BASE} (${describeError(e)}).`);
    console.error('       Start it first:  npm run api     (separate terminal)');
    console.error('       Then re-run:     npx tsx scripts/validate-content.mjs');
    process.exit(2);
  }

  /* Lessons */
  console.log('== Lessons ==');
  const lessonResults = [];
  for (const lesson of lessons) {
    const r = await validateLesson(lesson);
    lessonResults.push(r);
    const attempted = r.passed + r.failed + r.skipped;
    console.log(
      `  ${r.failed ? '[FAIL]' : '[OK]  '} ${String(r.id).padEnd(22)} ${r.passed}/${attempted} steps ` +
        `(skipped ${r.skipped}, failed ${r.failed}, not-run ${r.notRun})`,
    );
    for (const f of r.failures) console.log(`         ${f}`);
    for (const s of r.skips) console.log(`         [SKIP] ${s}`);
  }
  console.log('');

  /* Challenges */
  console.log('== Challenges ==');
  const challengeResults = [];
  if (challengesMod.missing) {
    console.log('  [SKIP] challenges.ts not found — no challenge validation');
  } else {
    for (const ch of challenges) {
      const r = await validateChallenge(ch);
      challengeResults.push(r);
      const ok = r.starterOk && r.solutionOk;
      console.log(
        `  ${ok ? '[OK]  ' : '[FAIL]'} ${String(r.id).padEnd(22)} starter-fails=${r.starterOk ? 'yes' : 'NO'} ` +
          `solution-passes=${r.solutionOk ? 'yes' : 'NO'}`,
      );
      for (const p of r.problems) console.log(`         ${p}`);
      for (const n of r.notes) console.log(`         note: ${n}`);
    }
  }
  console.log('');

  /* Templates */
  console.log('== Templates ==');
  const templateResults = [];
  if (templatesMod.missing) {
    console.log('  [SKIP] templates.ts not found — no template validation');
  } else {
    for (const t of templates) {
      const r = await validateTemplate(t);
      templateResults.push(r);
      console.log(`  ${r.ok ? '[OK]  ' : '[FAIL]'} ${String(r.id).padEnd(22)} ${r.note}`.trimEnd());
      for (const p of r.problems) console.log(`         ${p}`);
    }
  }
  console.log('');

  /* Summary */
  const lessonStepsPassed = lessonResults.reduce((a, r) => a + r.passed, 0);
  const lessonStepsAttempted = lessonResults.reduce((a, r) => a + r.passed + r.failed + r.skipped, 0);
  const lessonStepsFailed = lessonResults.reduce((a, r) => a + r.failed, 0);
  const lessonStepsSkipped = lessonResults.reduce((a, r) => a + r.skipped, 0);
  const challengeStarterOk = challengeResults.filter((r) => r.starterOk).length;
  const challengeSolutionOk = challengeResults.filter((r) => r.solutionOk).length;
  const challengeBad = challengeResults.filter((r) => !r.starterOk || !r.solutionOk).length;
  const templatesOk = templateResults.filter((r) => r.ok).length;
  const templatesBad = templateResults.length - templatesOk;

  console.log('================ SUMMARY ================');
  console.log(`Structural problems : ${structuralProblems.length}`);
  console.log(
    `Lessons             : ${lessonResults.length} lesson(s), ${lessonStepsPassed}/${lessonStepsAttempted} steps passed ` +
      `(${lessonStepsSkipped} skipped, ${lessonStepsFailed} failed)`,
  );
  console.log(
    challengesMod.missing
      ? 'Challenges          : n/a (challenges.ts missing)'
      : `Challenges          : starter-fails ${challengeStarterOk}/${challengeResults.length}, ` +
          `solution-passes ${challengeSolutionOk}/${challengeResults.length}`,
  );
  console.log(
    templatesMod.missing
      ? 'Templates           : n/a (templates.ts missing)'
      : `Templates           : ${templatesOk}/${templateResults.length} ok (no HTTP transport errors)`,
  );
  console.log(`Reference cards     : ${reference.cards.length}`);
  if (lessonStepsSkipped) {
    console.log('Lesson skips:');
    for (const r of lessonResults) for (const s of r.skips) console.log(`  - ${s}`);
  }
  const failed =
    structuralProblems.length > 0 || lessonStepsFailed > 0 || challengeBad > 0 || templatesBad > 0;
  console.log('========================================');
  console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(`[FAIL] validator crashed: ${e?.stack ?? e}`);
  process.exit(1);
});
