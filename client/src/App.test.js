// The viewer page in jsdom: what it says and selects, the URL it keeps, the picker, the live
// updates, and the 3D scene's state through its read-only probe. Only the WebGL renderer is a
// stand-in; the 3MF files are read and placed by three as on the real page. What only a
// browser's engine shows (sizes, the theme's colours, the Tab order, the real server and
// OpenSCAD) is tested in tests/page.rs.
import { cleanup, fireEvent, render, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import App from './App.svelte';
import './app.css';
import {
  BOX,
  changeHeight,
  installSite,
  model,
  prefer,
} from './testing/site.js';

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal();
  /** The renderer, without WebGL: it keeps what it is told and draws nothing. */
  class WebGLRenderer {
    domElement = document.createElement('canvas');
    #pixelRatio = 1;
    setPixelRatio(ratio) {
      this.#pixelRatio = ratio;
    }
    getPixelRatio() {
      return this.#pixelRatio;
    }
    setSize() {}
    setAnimationLoop() {}
    render() {}
    dispose() {}
  }
  return { ...three, WebGLRenderer };
});

let site;
let view;
let history;

beforeEach(() => {
  site = installSite();
  prefer();
  globalThis.history.replaceState(null, '', '/');
  localStorage.clear();
  history = undefined;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete globalThis.__injected;
});

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const text = (selector) => $(selector)?.textContent;
const modelValue = () => $('#models').dataset.value;
const modelCount = () => Number($('#models').dataset.count);
const pathname = () => globalThis.location.pathname;
const probe = () => globalThis.__scadLive.getViewerState();
const until = (check) => waitFor(check, { timeout: 3000 });
const shows = (selector, expected) =>
  until(() => expect(text(selector)).toBe(expected));
const state = (expected) => shows('#state', expected);
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/**
 * Opens the page at `path`. With `track`, every address-bar write from then on is recorded,
 * so a test can tell a user `pushState` from an automatic `replaceState`.
 */
const open = (path = '/', { track = false } = {}) => {
  globalThis.history.replaceState(null, '', path);
  if (track) {
    history = [];
    for (const kind of ['pushState', 'replaceState']) {
      const original = globalThis.history[kind].bind(globalThis.history);
      vi.spyOn(globalThis.history, kind).mockImplementation(
        (data, unused, url) => {
          history.push([kind, url]);
          original(data, unused, url);
        },
      );
    }
  }
  view = render(App);
};

/** Loads the page again at the URL it shows. */
const reload = () => {
  view.unmount();
  view = render(App);
};

const sameCamera = (after, before) => {
  expect(after.zoom).toBe(before.zoom);
  after.position.forEach((value, index) =>
    expect(value).toBeCloseTo(before.position[index], 8),
  );
  after.target.forEach((value, index) =>
    expect(value).toBeCloseTo(before.target[index], 8),
  );
};

/** Clicks `element` as a person does: it takes the focus. */
const click = async (element) => {
  element.focus();
  await fireEvent.click(element);
};

const fill = (element, value) =>
  fireEvent.input(element, { target: { value } });

const key = (element, name, init = {}) =>
  fireEvent.keyDown(element, { key: name, ...init });

const openPicker = async () => {
  await until(() => expect($('#models').disabled).toBe(false));
  await click($('#models'));
  expect($('#model-picker').open).toBe(true);
  await until(() => expect(document.activeElement).toBe($('#model-search')));
};

const pickModel = async (path) => {
  await openPicker();
  await click($('#model-dirs [data-dir=""]'));
  await fill($('#model-search'), path);
  await click(
    $$('#model-results [data-kind="file"]').find((row) =>
      row.textContent.includes(path),
    ),
  );
  expect($('#model-picker').open).toBe(false);
};

const withNested = () => site.files.set('nested/second.3mf', BOX);

test('renders markup-like model names only as text', async () => {
  const filename = 'bad<img src=x onerror=window.__injected=1>.3mf';
  site.files.set(filename, new TextEncoder().encode('not an 3MF'));
  open('/');
  await until(() => expect(modelCount()).toBe(2));
  await pickModel(filename);
  await state(`Failed: ${filename}`);
  expect(text('#sync')).toContain(`Failed: ${filename}`);
  expect($$('#sync img')).toHaveLength(0);
  await openPicker();
  await fill($('#model-search'), filename);
  expect($$('#model-results img')).toHaveLength(0);
  expect(globalThis.__injected).toBeUndefined();
  await key($('#model-search'), 'Escape');
});

test('restores the last valid selection', async () => {
  withNested();
  open('/');
  await until(() => expect(modelCount()).toBe(2));
  await pickModel('nested/second.3mf');
  await state('Ready');
  expect(pathname()).toBe('/nested/second.3mf');
  reload();
  await until(() => expect(modelValue()).toBe('nested/second.3mf'));
  expect(pathname()).toBe('/nested/second.3mf');
});

test('opens a nested model from its viewer URL', async () => {
  withNested();
  open('/nested/second.3mf');
  await state('Ready');
  expect(modelValue()).toBe('nested/second.3mf');
  expect(pathname()).toBe('/nested/second.3mf');
  await openPicker();
  expect($('#model-dirs [data-dir="nested"].current')).not.toBeNull();
  expect($$('#model-results [data-kind="file"]')).toHaveLength(1);
  expect($('#model-results [data-path="nested/second.3mf"]')).not.toBeNull();
  await key($('#model-search'), 'Escape');
});

test('walks model history with Back and Forward', async () => {
  withNested();
  open('/');
  await until(() => expect(modelValue()).toBe('box.3mf'));
  await pickModel('nested/second.3mf');
  expect(pathname()).toBe('/nested/second.3mf');
  globalThis.history.back();
  await until(() => expect(modelValue()).toBe('box.3mf'));
  expect(pathname()).toBe('/box.3mf');
  globalThis.history.forward();
  await until(() => expect(modelValue()).toBe('nested/second.3mf'));
  expect(pathname()).toBe('/nested/second.3mf');
});

test('keeps the inspector in the empty state', async () => {
  site.route = (path) =>
    path === '/api/models' ? Response.json([]) : undefined;
  open('/');
  await state('No 3MF files found');
  expect($('section.inspector')).not.toBeNull();
  expect($('#models').disabled).toBe(true);
  expect(text('#dimensions')).toBe('—');
});

test('SSE refreshes a changed model without moving the camera and refreshes add/unlink', async () => {
  open('/');
  await state('Ready');
  $('#models').focus();
  const before = probe().camera;
  await site.write('box.3mf', changeHeight(BOX, 40));
  await state('Updated');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 40.0 mm');
  sameCamera(probe().camera, before);
  expect(document.activeElement).toBe($('#models'));

  await site.write('added.3mf', BOX);
  await until(() => expect(modelCount()).toBe(2));
  await site.unlink('added.3mf');
  await until(() => expect(modelCount()).toBe(1));

  await site.unlink('box.3mf');
  await until(() => expect($('#models').disabled).toBe(true));
  await state('Missing: box.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 40.0 mm');
});

test('exposes only the read-only 3D regression probe', async () => {
  vi.stubGlobal('devicePixelRatio', 3);
  open('/');
  await state('Ready');
  const state_ = probe();
  expect(Object.keys(globalThis.__scadLive)).toEqual(['getViewerState']);
  expect(Object.isFrozen(state_) && Object.isFrozen(state_.camera)).toBe(true);
  expect(state_.camera.up).toEqual([0, 0, 1]);
  expect(state_.grids.map((grid) => grid.divisions)).toEqual([400, 40]);
  expect(state_.grids.map((grid) => grid.cellSize)).toEqual([1, 10]);
  expect(state_.grids.map((grid) => grid.size)).toEqual([400, 400]);
  for (const grid of state_.grids)
    expect(grid.rotationX).toBeCloseTo(Math.PI / 2, 8);
  expect(state_.pixelRatio).toBe(2);
  expect(state_.meshId).not.toBeNull();
  expect(state_.disposal).toEqual({ geometries: 0, materials: 0 });
  expect(state_.threeRevision).toBe('185');
});

test('changes grid pitch through the inspector slider', async () => {
  open('/');
  await state('Ready');
  expect(text('#grid-pitch-value')).toBe('1 mm');

  await fill($('#grid-pitch'), '4');
  await shows('#grid-pitch-value', '10 mm');
  let grids = probe().grids;
  expect(grids.map((grid) => grid.cellSize)).toEqual([10, 100]);
  expect(grids.map((grid) => grid.divisions)).toEqual([40, 4]);
  expect(grids.map((grid) => grid.size)).toEqual([400, 400]);

  await fill($('#grid-pitch'), '0');
  await shows('#grid-pitch-value', '0.5 mm');
  grids = probe().grids;
  expect(grids.map((grid) => grid.cellSize)).toEqual([0.5, 5]);
  expect(grids.map((grid) => grid.divisions)).toEqual([800, 80]);
});

test('ignores leftover localStorage and replaceStates / to the first model', async () => {
  localStorage.setItem('scad-live:model', 'nested/ghost.3mf');
  open('/');
  await until(() => expect(modelValue()).toBe('box.3mf'));
  expect(pathname()).toBe('/box.3mf');
  await state('Ready');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');
  expect(localStorage.getItem('scad-live:model')).toBe('nested/ghost.3mf');
});

test('recovers when the initial model scan fails', async () => {
  let scans = 0;
  site.route = (path) => {
    if (path !== '/api/models') return undefined;
    scans += 1;
    return scans <= 2 ? new Response('failed', { status: 500 }) : undefined;
  };
  open('/recovery.3mf');
  await state('Failed to scan models');
  await until(() => expect(scans).toBeGreaterThanOrEqual(2));
  await site.write('recovery.3mf', BOX);
  await until(() => expect(modelCount()).toBe(2));
  expect(modelValue()).toBe('recovery.3mf');
  expect(pathname()).toBe('/recovery.3mf');
  await state('Ready');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');
  expect(scans).toBeGreaterThanOrEqual(3);
});

test('reconnects after the first SSE request aborts and applies an actual event', async () => {
  site.autoOpen = false;
  open('/');
  await until(() => expect(site.sources).toHaveLength(1));
  (await site.listening()).dispatch('error');
  await state('Reconnecting');
  (await site.listening()).dispatch('open');
  await state('Ready');
  await site.write('box.3mf', changeHeight(BOX, 40));
  await state('Updated');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 40.0 mm');
});

test('retains a valid mesh through corruption and recovers on a later change', async () => {
  open('/');
  await state('Ready');
  const before = probe();
  await site.write('box.3mf', new TextEncoder().encode('not an 3MF'));
  await state('Failed: box.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');
  const failed = probe();
  expect(failed.meshId).toBe(before.meshId);
  expect(failed.camera.up).toEqual(before.camera.up);
  sameCamera(failed.camera, before.camera);

  await site.write('box.3mf', changeHeight(BOX, 40));
  await state('Updated');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 40.0 mm');
  const recovered = probe();
  expect(recovered.meshId).not.toBe(before.meshId);
  // every discarded single-part model releases both its geometry and its material
  expect(recovered.disposal.materials).toBeGreaterThanOrEqual(
    before.disposal.materials + 1,
  );
  expect(recovered.disposal.materials).toBe(recovered.disposal.geometries);
});

test('does not let a stale model response overwrite a newer selection', async () => {
  const second = changeHeight(BOX, 40);
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  site.route = async (path) => {
    if (path === '/api/models')
      return Response.json(['first.3mf', 'second.3mf']);
    if (path === '/models/first.3mf') {
      await firstGate;
      return model(BOX);
    }
    if (path === '/models/second.3mf') return model(second);
    return undefined;
  };
  open('/');
  await until(() => expect(modelCount()).toBe(2));
  await pickModel('second.3mf');
  await shows('#dimensions', '10.0 × 20.0 × 40.0 mm');
  const secondState = probe();
  releaseFirst();
  await until(() =>
    expect(probe().disposal.geometries).toBe(
      secondState.disposal.geometries + 1,
    ),
  );
  expect(modelValue()).toBe('second.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 40.0 mm');
  expect(probe().meshId).toBe(secondState.meshId);
});

/** A 50 mm tall `pending.3mf` in the dist, whose file is held back until it is released. */
const pendingModel = (body) => {
  site.files.set('pending.3mf', changeHeight(BOX, 50));
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const served = { done: false };
  site.route = async (path) => {
    if (path !== '/models/pending.3mf') return undefined;
    await gate;
    served.done = true;
    return model(body);
  };
  return { release, served };
};

test('keeps Missing when a stale success lands after the file is unlinked', async () => {
  const pending = pendingModel(changeHeight(BOX, 50));
  open('/');
  await state('Ready');
  await until(() => expect(modelCount()).toBe(2));
  const ready = probe();

  await pickModel('pending.3mf');
  await state('Loading');
  // the selected path never changes here, so learning of the absence is what has to disown
  // the read that is still in flight for that same path
  await site.unlink('pending.3mf');
  await state('Missing: pending.3mf');

  pending.release();
  // the disowned read still parses and then throws its own geometry away, which is the
  // deterministic proof that it finished
  await until(() =>
    expect(probe().disposal.geometries).toBe(ready.disposal.geometries + 1),
  );
  expect(text('#state')).toBe('Missing: pending.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');
  const after = probe();
  // the mesh on screen is the same object, not a redraw of a file known to be gone
  expect(after.meshId).toBe(ready.meshId);
  // the stale 3MF owns materials as well as geometry; both are released
  expect(after.disposal.materials).toBe(ready.disposal.materials + 1);
});

test('keeps Missing when a stale failure lands after the file is unlinked', async () => {
  const pending = pendingModel(new TextEncoder().encode('not an 3MF'));
  const warn = vi.spyOn(console, 'warn');
  open('/');
  await state('Ready');
  await until(() => expect(modelCount()).toBe(2));
  const ready = probe();

  await pickModel('pending.3mf');
  await state('Loading');
  await site.unlink('pending.3mf');
  await state('Missing: pending.3mf');

  pending.release();
  await until(() => expect(pending.served.done).toBe(true));
  await settle();
  // `Failed: pending.3mf` would be the older, less informative news
  expect(text('#state')).toBe('Missing: pending.3mf');
  // a disowned read reports nothing at all
  expect(
    warn.mock.calls.filter((call) =>
      String(call[0]).includes('Could not load pending.3mf'),
    ),
  ).toEqual([]);
  expect(probe().meshId).toBe(ready.meshId);
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');
});

test('keeps the selection while the selected model is unlinked and reloads it on return', async () => {
  site.files.set('next.3mf', changeHeight(BOX, 50));
  open('/');
  await until(() => expect(modelValue()).toBe('box.3mf'));
  await state('Ready');
  $('#models').focus();
  const before = probe();

  await site.unlink('box.3mf');
  await state('Missing: box.3mf');
  await until(() => expect(modelCount()).toBe(1));
  expect(modelValue()).toBe('box.3mf');
  expect(pathname()).toBe('/box.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');
  expect(document.activeElement).toBe($('#models'));
  // the mesh itself stays on screen, not merely its dimension text
  expect(probe().meshId).toBe(before.meshId);

  // a different height on return: the new dimensions prove the file was really re-read,
  // and a refit would move the camera along with them
  await site.write('box.3mf', changeHeight(BOX, 60));
  await state('Updated');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 60.0 mm');
  await until(() => expect(modelCount()).toBe(2));
  expect(modelValue()).toBe('box.3mf');
  expect(pathname()).toBe('/box.3mf');
  sameCamera(probe().camera, before.camera);
});

test('keeps the selection through a full dist rebuild, including a reload', async () => {
  site.files.set('alt.3mf', changeHeight(BOX, 50));
  open('/');
  await until(() => expect(modelCount()).toBe(2));
  await pickModel('box.3mf');
  await state('Ready');
  expect(pathname()).toBe('/box.3mf');

  // the usual build script empties dist before OpenSCAD writes it again
  await site.unlink('box.3mf');
  await site.unlink('alt.3mf');
  await state('Missing: box.3mf');
  expect(modelValue()).toBe('box.3mf');
  expect(pathname()).toBe('/box.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 30.0 mm');

  await site.write('box.3mf', BOX);
  await site.write('alt.3mf', changeHeight(BOX, 50));
  await state('Updated');
  await until(() => expect(modelCount()).toBe(2));
  expect(modelValue()).toBe('box.3mf');

  reload();
  await state('Ready');
  expect(modelValue()).toBe('box.3mf');
  expect(pathname()).toBe('/box.3mf');
});

test('replaceStates the / fallback and pushStates only a user pick', async () => {
  site.files.set('next.3mf', BOX);
  open('/', { track: true });
  await state('Ready');
  await until(() => expect(modelCount()).toBe(2));
  expect(pathname()).toBe('/box.3mf');
  expect(history).toEqual([['replaceState', '/box.3mf']]);

  await pickModel('next.3mf');
  expect(pathname()).toBe('/next.3mf');
  await state('Ready');
  expect(history).toEqual([
    ['replaceState', '/box.3mf'],
    ['pushState', '/next.3mf'],
  ]);
});

test('never touches history for a canonical URL or an unlinked selection', async () => {
  site.files.set('next.3mf', changeHeight(BOX, 50));
  open('/box.3mf', { track: true });
  await state('Ready');
  await until(() => expect(modelCount()).toBe(2));
  expect(history).toEqual([]);

  await site.unlink('box.3mf');
  await state('Missing: box.3mf');
  expect(pathname()).toBe('/box.3mf');
  expect(history).toEqual([]);
});

test('keeps a non-canonically encoded model and only replaceStates its spelling', async () => {
  // `+` is legal in a pathname but is not what encodeURIComponent writes, so the spelling has
  // to be corrected. The `z` name keeps this model out of the fallback slot, so staying
  // selected cannot be confused with falling back to the first model.
  site.files.set('z+w.3mf', changeHeight(BOX, 70));
  open('/z+w.3mf', { track: true });
  await state('Ready');
  await until(() => expect(modelCount()).toBe(2));
  expect(modelValue()).toBe('z+w.3mf');
  expect(text('#dimensions')).toBe('10.0 × 20.0 × 70.0 mm');
  expect(pathname()).toBe('/z%2Bw.3mf');
  expect(history).toEqual([['replaceState', '/z%2Bw.3mf']]);
});

test('filters many models in the picker dialog', async () => {
  const listed = Array.from({ length: 120 }, (_, index) => {
    const group = String(Math.floor(index / 10)).padStart(2, '0');
    const name = String(index).padStart(3, '0');
    return `batch-${group}/part-${name}.3mf`;
  });
  listed[57] = 'batch-05/target-needle.3mf';
  site.route = (path) =>
    path === '/api/models'
      ? Response.json(listed)
      : path.startsWith('/models/')
        ? model(BOX)
        : undefined;

  open('/');
  await state('Ready');
  await openPicker();
  await click($('#model-dirs [data-dir=""]'));
  expect($$('#model-results [data-kind="file"]')).toHaveLength(120);
  await fill($('#model-search'), 'needle');
  expect(
    $$('#model-results [data-kind="file"][data-matched="true"]'),
  ).toHaveLength(1);
  expect(
    $$('#model-results [data-kind="file"][data-matched="false"]'),
  ).toHaveLength(119);
  const rows = $$('#model-results [data-kind="file"]');
  expect(rows[0].dataset.path).toBe('batch-05/target-needle.3mf');
  expect(rows.at(-1).classList.contains('dimmed')).toBe(true);
  await key($('#model-search'), 'Enter');
  expect($('#model-picker').open).toBe(false);
  await until(() => expect(modelValue()).toBe('batch-05/target-needle.3mf'));
  expect(pathname()).toBe('/batch-05/target-needle.3mf');
  expect(document.activeElement).toBe($('#models'));
});

test('clicking a dimmed picker row still selects that model', async () => {
  withNested();
  open('/nested/second.3mf');
  await until(() => expect(modelValue()).toBe('nested/second.3mf'));
  await openPicker();
  await click($('#model-dirs [data-dir=""]'));
  await fill($('#model-search'), 'second');
  const dimmed = $('#model-results [data-matched="false"]');
  expect(dimmed.dataset.path).toBe('box.3mf');
  await click(dimmed);
  expect($('#model-picker').open).toBe(false);
  await until(() => expect(modelValue()).toBe('box.3mf'));
  expect(pathname()).toBe('/box.3mf');
});

test('omits reserved-prefix models from selection and the picker', async () => {
  site.route = (path) =>
    path === '/api/models'
      ? Response.json(['api/hidden.3mf', 'box.3mf', 'static/hidden.3mf'])
      : path.startsWith('/models/')
        ? model(BOX)
        : undefined;
  open('/');
  await state('Ready');
  expect(modelValue()).toBe('box.3mf');
  expect(modelCount()).toBe(1);
  expect(pathname()).toBe('/box.3mf');
  await openPicker();
  expect($$('#model-results [data-kind="file"]')).toHaveLength(1);
  expect($('#model-results [data-path="box.3mf"]')).not.toBeNull();
  expect($('#model-results [data-path="api/hidden.3mf"]')).toBeNull();
  await key($('#model-search'), 'Escape');
});

test('shows empty state when every listed model is under a reserved prefix', async () => {
  site.route = (path) =>
    path === '/api/models' ? Response.json(['static/only.3mf']) : undefined;
  open('/');
  await state('No 3MF files found');
  expect($('#models').disabled).toBe(true);
  expect(pathname()).toBe('/');
});

test('browses nested directories and cancels with Escape', async () => {
  withNested();
  open('/');
  await until(() => expect(modelCount()).toBe(2));
  await openPicker();
  expect($('#model-dirs [data-dir=""].current')).not.toBeNull();
  expect($$('#model-results [data-kind="file"]')).toHaveLength(2);
  await click($('#model-dirs [data-dir="nested"]'));
  expect($('#model-results [data-path="nested/second.3mf"]')).not.toBeNull();
  expect($$('#model-results [data-kind="file"]')).toHaveLength(1);
  await key($('#model-search'), 'Escape');
  expect($('#model-picker').open).toBe(false);
  expect(document.activeElement).toBe($('#models'));
  expect(modelValue()).toBe('box.3mf');
});

test('filters directories match-only, clears query and keeps focus on dir click', async () => {
  site.files.set('clamp/mug-holder/mug_holder.3mf', BOX);
  site.files.set('gridfinity-bin/4u/2x4.3mf', BOX);
  site.files.set('gridfinity-bin/9u/2x4.3mf', BOX);
  open('/clamp/mug-holder/mug_holder.3mf');
  await state('Ready');

  await openPicker();
  // Starts in dirs pane with sticky ../ at the top
  expect($('.pane.dirs.pane-active')).not.toBeNull();
  expect($('#model-dirs [data-kind="parent"]')).not.toBeNull();

  // Single input narrows directories (match-only) and files (dimmed) together
  await fill($('#model-search'), 'grid 9u');
  expect($('#model-dirs [data-kind="parent"]')).toBeNull();
  const dirRows = $$('#model-dirs [data-kind="dir"]');
  expect(dirRows.map((row) => row.dataset.dir)).toEqual(['gridfinity-bin/9u']);
  expect($$('#model-results [data-matched="true"]')).toHaveLength(0);
  expect($$('#model-results [data-matched="false"]')).toHaveLength(1);

  // Clicking a directory clears the query, keeps focus on input, and moves active pane to files
  await click(dirRows[0]);
  expect($('#model-search').value).toBe('');
  expect(document.activeElement).toBe($('#model-search'));
  expect($('.pane.files.pane-active')).not.toBeNull();
  expect(
    $$('#model-results [data-kind="file"]').map((r) => r.dataset.path),
  ).toEqual(['gridfinity-bin/9u/2x4.3mf']);
  await key($('#model-search'), 'Escape');
});

test('navigates directories and files with Ctrl+J/K/H/L, Tab, and repeated ../ Enter', async () => {
  site.files.set('gridfinity-bin/goods/cable-holder/divider_3.3mf', BOX);
  site.files.set('gridfinity-bin/goods/card_case.3mf', BOX);
  site.files.set('gridfinity-bin/4u/2x4.3mf', BOX);
  site.files.set('trash-can/lid.3mf', BOX);
  open('/gridfinity-bin/goods/cable-holder/divider_3.3mf');
  await state('Ready');

  await openPicker();
  expect($('.pane.dirs.pane-active')).not.toBeNull();
  expect($('#model-dirs [data-kind="parent"].active')).not.toBeNull();

  // Repeated Enter on ../ steps up parent -> grandparent while staying on dirs pane
  await key($('#model-search'), 'Enter');
  expect(
    $('#model-dirs [data-dir="gridfinity-bin/goods"].current'),
  ).not.toBeNull();
  expect($('.pane.dirs.pane-active')).not.toBeNull();
  expect($('#model-dirs [data-kind="parent"].active')).not.toBeNull();

  await key($('#model-search'), 'Enter');
  expect($('#model-dirs [data-dir="gridfinity-bin"].current')).not.toBeNull();
  expect($('.pane.dirs.pane-active')).not.toBeNull();

  // Ctrl+J / Ctrl+K move through directories and prevent browser defaults
  const ctrlJAllowed = await key($('#model-search'), 'j', { ctrlKey: true });
  expect(ctrlJAllowed).toBe(false);
  expect($('#model-dirs [data-dir=""].active')).not.toBeNull();

  // Ctrl+L switches to files pane; Ctrl+H returns to dirs pane (idempotent)
  await key($('#model-search'), 'l', { ctrlKey: true });
  expect($('.pane.files.pane-active')).not.toBeNull();
  await key($('#model-search'), 'h', { ctrlKey: true });
  await key($('#model-search'), 'h', { ctrlKey: true });
  expect($('.pane.dirs.pane-active')).not.toBeNull();

  // Tab toggles between dirs and files
  await key($('#model-search'), 'Tab');
  expect($('.pane.files.pane-active')).not.toBeNull();
  await key($('#model-search'), 'Tab');
  expect($('.pane.dirs.pane-active')).not.toBeNull();

  // Type another directory, press Enter to switch scope & clear query -> lands on files pane
  await fill($('#model-search'), 'trash');
  expect($('#model-dirs [data-dir="trash-can"].active')).not.toBeNull();
  await key($('#model-search'), 'Enter');
  expect($('#model-search').value).toBe('');
  expect($('.pane.files.pane-active')).not.toBeNull();
  expect(
    $('#model-results [data-path="trash-can/lid.3mf"].active'),
  ).not.toBeNull();

  // IME composition does not hijack Enter
  await key($('#model-search'), 'Enter', { isComposing: true });
  expect($('#model-picker').open).toBe(true);

  // Confirming file closes picker and selects the model
  await key($('#model-search'), 'Enter');
  expect($('#model-picker').open).toBe(false);
  await until(() => expect(modelValue()).toBe('trash-can/lid.3mf'));
  expect(pathname()).toBe('/trash-can/lid.3mf');
});

test('auto-falls back to the opposite pane when the active pane has zero matches', async () => {
  site.files.set('gridfinity-bin/4u/2x4.3mf', BOX);
  site.files.set('gridfinity-bin/4u/3x5.3mf', BOX);
  site.files.set('trash-can/lid.3mf', BOX);
  open('/gridfinity-bin/4u/2x4.3mf');
  await state('Ready');

  await openPicker();
  expect($('.pane.dirs.pane-active')).not.toBeNull();
  // Typing a filename with no matching directory falls back to files pane
  await fill($('#model-search'), '3x5');
  expect($$('#model-dirs [data-kind="dir"]')).toHaveLength(0);
  expect($('.pane.files.pane-active')).not.toBeNull();
  expect(
    $('#model-results [data-path="gridfinity-bin/4u/3x5.3mf"].active'),
  ).not.toBeNull();

  // Typing a directory outside current scope falls back to dirs pane
  await fill($('#model-search'), 'trash');
  expect($$('#model-results [data-matched="true"]')).toHaveLength(0);
  expect($('.pane.dirs.pane-active')).not.toBeNull();
  expect($('#model-dirs [data-dir="trash-can"].active')).not.toBeNull();

  await key($('#model-search'), 'Escape');
});

test('disables orbit damping when reduced motion is requested', async () => {
  prefer({ reducedMotion: true });
  open('/');
  await state('Ready');
  expect(probe().damping).toBe(false);
});

test('reports a later SSE refresh failure without an unhandled rejection', async () => {
  const rejections = [];
  const record = (event) => rejections.push(event.reason);
  globalThis.addEventListener('unhandledrejection', record);
  try {
    open('/');
    await state('Ready');
    site.route = (path) =>
      path === '/api/models'
        ? new Response('failed', { status: 500 })
        : undefined;
    await site.write('later.3mf', BOX);
    await state('Failed to refresh models');
    await settle();
    expect(rejections).toEqual([]);
  } finally {
    globalThis.removeEventListener('unhandledrejection', record);
  }
});

test('normalizes an old STL viewer URL', async () => {
  open('/box.stl', { track: true });
  await state('Ready');
  expect(pathname()).toBe('/box.3mf');
  expect(modelCount()).toBe(1);
  expect(history).toEqual([['replaceState', '/box.3mf']]);
});
