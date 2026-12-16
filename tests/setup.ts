// The source uses `window.setTimeout` and friends (Obsidian's directory asks
// for them, for popout windows). The tests run in Node, which has no
// `window`; its own timers stand in.
(globalThis as { window?: unknown }).window ??= globalThis;
