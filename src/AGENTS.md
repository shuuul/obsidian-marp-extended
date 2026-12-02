# Plugin source

Follow the [root guidance](../AGENTS.md). The [runtime guidance](runtime/AGENTS.md) covers the standalone CLI engine and export runtime.

- Register Obsidian views, commands, and editor hooks through the plugin lifecycle in `main.ts`. Keep the active driver pane stationary when changing preview sync. See [preview sync behavior](../docs/preview_sync.md).
- Put shared Markdown transformations in `utilities/marpMarkdown.ts` and preparation or ordered deck CSS in `utilities/marpPreparation.ts`. The preview view owns its iframe and export owns CLI staging and style serialization.
- When export needs transformed Markdown, preserve the temporary source and cleanup behavior in `utilities/marpExport.ts`. Check both the ordinary and temporary-source paths when changing file resolution.
- Keep saved settings compatible by updating `utilities/settings.ts` defaults and checking the consumers when editing the settings tab.
