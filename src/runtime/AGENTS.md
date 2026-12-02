# Marp runtime

Follow the [plugin source guidance](../AGENTS.md).

- Keep `cliEngine.ts` and its dependencies runnable in Node without Obsidian, Electron, or a browser DOM. Keep host-dependent local path and process handling in the plugin-side `engineArtifact.ts` and `marpCli.ts`.
- Put common Core behavior in `marpEngine.ts` so browser preview and CLI export use the same semantic options. Keep `mermaidFallback.ts` synchronous for both hosts. The host-side async preparation can use official Mermaid for unsupported diagram types.
- Preserve content verification for installed and materialized engine artifacts. Run `npm test -- --runInBand tests/unit/marpEngine.test.ts tests/unit/engineArtifact.test.ts` for focused coverage. From the repository root, `npm run build` checks the standalone bundle for Obsidian imports and exercises its render smoke probe.
