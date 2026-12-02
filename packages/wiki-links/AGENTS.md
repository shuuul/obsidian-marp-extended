# Note wiki-link conversion

Follow the [workspace guidance](../AGENTS.md).

- Preserve the two rendering contracts. Preview emits an encoded Obsidian open link and export emits the display text. Keep preview URL changes compatible with [preview link handling](../../src/utilities/previewLinks.ts).
- Leave image embeds to the plugin's `FilePath` adapter and keep fenced and inline code intact via the shared scanner. Cover conversion changes in [wikiLinks.test.ts](../../tests/unit/wikiLinks.test.ts).
