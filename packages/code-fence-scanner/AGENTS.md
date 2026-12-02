# Code fence scanner

Follow the [workspace guidance](../AGENTS.md).

- Keep fence matching shared across the DSL, wiki-links, Mermaid, and preview sync. Preserve marker identity, minimum closing length, up to three leading spaces, and whitespace-only closing suffixes.
- Match inline code by backtick run length so literal Markdown inside a span stays intact. Cover scanner changes in [codeFenceScanner.test.ts](../../tests/unit/codeFenceScanner.test.ts) and check affected consumers.
