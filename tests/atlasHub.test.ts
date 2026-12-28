import type { Plugin } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import ownChangelog from '../CHANGELOG.md?raw';
import manifest from '../manifest.json';
import { joinUpdateHub, parseChangelog, REPOSITORY } from '../src/atlasHub';

const CHANGELOG = '# Changelog\n\n## 1.1.0 - 2026-12-20\n\n### New\n\n- Two.\n\n## 1.0.0\n\n- One.\n';

/** A plugin in an Obsidian where Atlas VTT may come, go and come back. */
function setUp(api?: unknown) {
  const atlas: { api?: unknown } = { api };
  const ready: (() => void)[] = [];
  const layout: (() => void)[] = [];
  const cleanups: (() => void)[] = [];
  const plugin = {
    manifest: { id: 'hex-tiles-for-atlas' },
    app: {
      plugins: { plugins: { 'atlas-vtt': atlas } },
      workspace: {
        on: (name: string, cb: () => void) => {
          if (name === 'atlas-vtt:api-ready') ready.push(cb);
          return {};
        },
        onLayoutReady: (cb: () => void) => layout.push(cb),
      },
    },
    register: (cb: () => void) => cleanups.push(cb),
    registerEvent: () => undefined,
  };
  const run = (list: (() => void)[]) => () => list.forEach((cb) => cb());
  return {
    plugin: plugin as unknown as Plugin,
    atlas,
    apiReady: run(ready),
    layoutReady: run(layout),
    unload: run(cleanups),
  };
}

function hub() {
  const signOut = vi.fn();
  const signIn = vi.fn((_companion: unknown) => signOut);
  return { api: { companions: { signIn } }, signIn, signOut };
}

describe('parseChangelog', () => {
  it('reads each release, with its date when it has one', () => {
    expect(parseChangelog(CHANGELOG)).toEqual([
      { version: '1.1.0', date: '2026-12-20', markdown: '### New\n\n- Two.' },
      { version: '1.0.0', markdown: '- One.' },
    ]);
  });

  it('reads Windows line endings the same', () => {
    expect(parseChangelog(CHANGELOG.replace(/\n/g, '\r\n'))).toEqual(parseChangelog(CHANGELOG));
  });

  it('leaves out a heading that is not a release', () => {
    expect(parseChangelog('## Unreleased\n\n- Soon.\n\n## 1.0.0\n\n- One.').map((n) => n.version)).toEqual(['1.0.0']);
  });

  it("reads this repository's changelog, within Atlas VTT's limits", () => {
    const notes = parseChangelog(ownChangelog);
    expect(notes[0]?.version).toBe(manifest.version);
    for (const note of notes) {
      expect(note.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(note.markdown.length).toBeGreaterThan(0);
      expect(note.markdown.length).toBeLessThanOrEqual(20_000);
    }
  });
});

describe('joinUpdateHub', () => {
  it('signs in once, however often Atlas VTT says it is ready', () => {
    const { api, signIn } = hub();
    const env = setUp(api);
    joinUpdateHub(env.plugin, CHANGELOG);
    env.layoutReady();
    env.apiReady();
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(signIn).toHaveBeenCalledWith({
      id: 'hex-tiles-for-atlas',
      repository: REPOSITORY,
      needsApi: { major: 0, minor: 4 },
      notes: parseChangelog(CHANGELOG),
    });
  });

  it('signs in when Atlas VTT loads later, and again when it reloads', () => {
    const env = setUp();
    joinUpdateHub(env.plugin, CHANGELOG);
    env.layoutReady();
    const first = hub();
    env.atlas.api = first.api;
    env.apiReady();
    const second = hub();
    env.atlas.api = second.api;
    env.apiReady();
    expect(first.signIn).toHaveBeenCalledTimes(1);
    expect(second.signIn).toHaveBeenCalledTimes(1);
    env.unload();
    expect(second.signOut).toHaveBeenCalledTimes(1);
  });

  it('does nothing on an Atlas VTT without the updates window', () => {
    const env = setUp({ apiVersion: { major: 0, minor: 3 } });
    joinUpdateHub(env.plugin, CHANGELOG);
    expect(() => {
      env.layoutReady();
      env.apiReady();
      env.unload();
    }).not.toThrow();
  });

  it('does not sign in after the plugin is turned off', () => {
    const { api, signIn } = hub();
    const env = setUp(api);
    joinUpdateHub(env.plugin, CHANGELOG);
    env.unload();
    env.layoutReady();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('carries on when signing in fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const env = setUp({ companions: { signIn: () => { throw new Error('no'); } } });
    joinUpdateHub(env.plugin, CHANGELOG);
    expect(env.layoutReady).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
