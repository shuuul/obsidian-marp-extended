# Packaged assets

Follow the [root guidance](../AGENTS.md).

- Edit the default slide and Mermaid CSS in `themes/` and `mermaid-themes/`. Run `npm run sync:themes` from the repository root and include the regenerated [packaged theme module](../src/utilities/packagedDefaultThemeCss.ts) with CSS changes.
- Preserve Marp's `/* @theme name */` metadata in slide themes. Check both Kami language variants and its declared slide sizes when changing typography or layout. See the [theme inventory](Themes.md) and [Kami rendering tests](../tests/unit/kamiTheme.test.ts).
