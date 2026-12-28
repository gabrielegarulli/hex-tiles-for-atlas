import type { EventRef, Plugin } from 'obsidian';

// Atlas VTT's plugin API (https://atlas-vtt.dev/docs/api/updates), as far as
// this plugin uses it. Atlas's own type file is AGPL-3.0, so these few types
// are written here instead of copied into an MIT repository.

/** Where Atlas VTT looks for a newer version: the repository's default branch. */
export const REPOSITORY = 'gabrielegarulli/hex-tiles-for-atlas';
/** The API that brought the updates window, in Atlas VTT 0.25. */
const NEEDS_API = { major: 0, minor: 4 };
/** The most releases Atlas VTT takes. */
const MAX_NOTES = 40;

export interface ReleaseNote {
  readonly version: string;
  /** `YYYY-MM-DD` */
  readonly date?: string;
  readonly markdown: string;
}

interface CompanionsApi {
  signIn(companion: {
    id: string;
    repository: string;
    needsApi: { major: number; minor: number };
    notes: readonly ReleaseNote[];
  }): () => void;
}

declare module 'obsidian' {
  interface Workspace {
    /** Atlas VTT has loaded, or loaded again after an update. */
    on(name: 'atlas-vtt:api-ready', callback: () => void): EventRef;
  }
}

/** CHANGELOG.md's releases: each `## 1.2.3` or `## 1.2.3 - 2026-12-28` heading and what is under it. */
export function parseChangelog(changelog: string): ReleaseNote[] {
  const notes: ReleaseNote[] = [];
  for (const section of changelog.replace(/\r\n/g, '\n').split(/^## /m).slice(1)) {
    const heading = /^(\d+\.\d+\.\d+)(?: - (\d{4}-\d{2}-\d{2}))?[ \t]*(?:\n|$)/.exec(section);
    const version = heading?.[1];
    if (!heading || !version) continue;
    const date = heading[2];
    notes.push({ version, ...(date ? { date } : {}), markdown: section.slice(heading[0].length).trim() });
  }
  return notes.slice(0, MAX_NOTES);
}

/**
 * Lists this plugin in Atlas VTT's updates window, which shows its release
 * notes and says when there is a newer version. Atlas VTT does the looking up.
 * Before 0.25 it has no such window, and nothing here happens: the rest of the
 * plugin doesn't depend on it.
 */
export function joinUpdateHub(plugin: Plugin, changelog: string): void {
  let unloaded = false;
  let signedInTo: unknown = null;
  let signOut: (() => void) | null = null;

  const join = (): void => {
    if (unloaded) return;
    // Each load of Atlas VTT has an API object of its own, to sign in to once.
    const api = findAtlasApi(plugin);
    if (!api || api === signedInTo) return;
    const companions = api.companions as Partial<CompanionsApi> | undefined;
    if (!companions?.signIn) return;
    signedInTo = api;
    try {
      signOut = companions.signIn({
        id: plugin.manifest.id,
        repository: REPOSITORY,
        needsApi: NEEDS_API,
        notes: parseChangelog(changelog),
      });
    } catch (err) {
      console.warn("[hex-tiles-for-atlas] Could not join Atlas VTT's updates window:", err);
    }
  };

  plugin.register(() => {
    unloaded = true;
    try {
      signOut?.();
    } catch {
      // Atlas VTT may have been unloaded first, and its list with it.
    }
  });
  plugin.registerEvent(plugin.app.workspace.on('atlas-vtt:api-ready', join));
  plugin.app.workspace.onLayoutReady(join);
}

function findAtlasApi(plugin: Plugin): { companions?: unknown } | null {
  const app = plugin.app as unknown as {
    plugins?: { plugins?: Record<string, { api?: { companions?: unknown } | null } | undefined> };
  };
  return app.plugins?.plugins?.['atlas-vtt']?.api ?? null;
}
