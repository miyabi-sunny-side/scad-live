// The server the page talks to, in place of the real one: a dist of 3MF files the test lays
// out, the model list and the files over `fetch`, and the live updates over `EventSource`,
// which the test sends as the watcher of the real server would.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import {
  strFromU8,
  strToU8,
  unzipSync,
  zipSync,
} from '../../vendor/examples/jsm/libs/fflate.module.js';

/** The 10 × 20 × 30 mm box the real server's fixture dist holds (npm test runs at the root). */
export const BOX = new Uint8Array(
  readFileSync(resolve('tests/fixtures/dist/box.3mf')),
);

/** `bytes`, a 3MF of the box, made `height` mm tall. */
export const changeHeight = (bytes, height) => {
  const files = unzipSync(bytes);
  const name = '3D/3dmodel.model';
  // TextEncoder answers with an array of another realm than jsdom's, which zipSync would take
  // for a directory
  files[name] = new Uint8Array(
    strToU8(
      strFromU8(files[name]).replace(/z="30(?:\.0+)?"/g, `z="${height}"`),
    ),
  );
  return zipSync(files);
};

/** An answer of the real server with a 3MF file. */
export const model = (body) =>
  new Response(body, { headers: { 'Content-Type': 'model/3mf' } });

/** What the real server answers on `pathname` from `files`. */
const serve = (files, pathname) => {
  if (pathname === '/api/models')
    return Response.json(
      [...files.keys()].filter((path) => /\.3mf$/i.test(path)).sort(),
    );
  if (pathname.startsWith('/models/')) {
    const path = pathname
      .slice('/models/'.length)
      .split('/')
      .map(decodeURIComponent)
      .join('/');
    const body = files.get(path);
    return body === undefined ? new Response('', { status: 404 }) : model(body);
  }
  return new Response('', { status: 404 });
};

/**
 * Puts the stand-in server in place of `fetch`, `Request` and `EventSource`, with a dist of
 * the box alone, and answers with what the test works it by.
 */
export function installSite() {
  const site = {
    /** The dist: path to the bytes of the file. */
    files: new Map([['box.3mf', BOX]]),
    /** Answers a request in place of the server, as a test sets it: `undefined` lets it through. */
    route: () => undefined,
    /** The pathnames requested, in order. */
    requests: [],
    /** The event streams the page opened. */
    sources: [],
    /** Whether a stream opens by itself, as the real server's does. */
    autoOpen: true,
    /** Sends a live update on the stream the page listens to, once it listens to one. */
    async emit(kind, path) {
      (await site.listening()).dispatch(
        'message',
        JSON.stringify({ kind, path }),
      );
    },
    /** The stream the page listens to, once it has opened one. */
    async listening() {
      for (let tries = 0; tries < 300; tries += 1) {
        const open = site.sources.filter((source) => !source.closed);
        if (open.length > 0) return open.at(-1);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('the page listens to no stream');
    },
    /** Writes `path` in the dist, and tells the page as the watcher does. */
    write(path, bytes) {
      const kind = site.files.has(path) ? 'change' : 'add';
      site.files.set(path, bytes);
      return site.emit(kind, path);
    },
    /** Removes `path` from the dist, and tells the page as the watcher does. */
    unlink(path) {
      site.files.delete(path);
      return site.emit('unlink', path);
    },
  };

  class EventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      this.listeners = new Map();
      site.sources.push(this);
      if (site.autoOpen) setTimeout(() => this.dispatch('open'));
    }
    addEventListener(type, listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    close() {
      this.closed = true;
    }
    dispatch(type, data) {
      for (const listener of this.listeners.get(type) ?? [])
        listener(data === undefined ? { type } : { type, data });
    }
  }

  // three's loader asks with a Request of a URL relative to the page, which Node's refuses
  class Request {
    constructor(input, init = {}) {
      this.url = new URL(input, globalThis.location.href).href;
      this.signal = init.signal;
    }
  }

  vi.stubGlobal('EventSource', EventSource);
  vi.stubGlobal('Request', Request);
  vi.stubGlobal('fetch', async (input) => {
    const url = new URL(
      typeof input === 'string' ? input : input.url,
      globalThis.location.href,
    );
    site.requests.push(url.pathname);
    return (await site.route(url.pathname)) ?? serve(site.files, url.pathname);
  });
  return site;
}

/**
 * Has the page see the system prefer what `preferences` says: `dark`, `reducedMotion`.
 */
export function prefer({ dark = true, reducedMotion = false } = {}) {
  vi.stubGlobal('matchMedia', (query) => ({
    media: query,
    matches: query.includes('reduce')
      ? reducedMotion
      : query.includes('dark')
        ? dark
        : false,
    addEventListener() {},
    removeEventListener() {},
  }));
}
