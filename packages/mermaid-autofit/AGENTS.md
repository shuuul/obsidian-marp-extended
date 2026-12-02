# Mermaid auto-fit

Follow the [workspace guidance](../AGENTS.md).

- Limit folding to supported linear flowcharts. Fold wide LR chains into rows and tall TD chains into columns. Keep ordinary rendering for disabled auto-fit and ineligible diagrams.
- Use the [unit suite](../../tests/unit/mermaidAutofit.test.ts) for chain and layout logic. Check SVG geometry and labels through the real renderer with `npm test -- --runInBand --selectProjects integration` from the repository root.
