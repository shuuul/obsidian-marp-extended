# npm workspace packages

Follow the [root guidance](../AGENTS.md). These private workspaces expose TypeScript directly through their `src/index.ts` exports. Install, build, and run Jest from the repository root.

- Import workspace packages by `@marp-extended/...` name. Keep Obsidian adapters and plugin state in `src/` at the repository root.
- When adding or renaming an export boundary, check the package manifest and the workspace mappings in [Jest config](../jest.config.js).

## Package guidance

- [Code fence scanner](code-fence-scanner/AGENTS.md)
- [Marp DSL](marp-dsl/AGENTS.md)
- [Note wiki-links](wiki-links/AGENTS.md)
- [Mermaid auto-fit](mermaid-autofit/AGENTS.md)
