# 0004: Documentation site

**Status:** Accepted (2026-12-10). Configuration added; not yet published.

## Decision

Publish the `docs/` folder to GitHub Pages with **MkDocs Material**, built by a GitHub Actions workflow.

## Reasons

- The Markdown files read correctly on GitHub and on the site, so there is one source.
- Material provides search, navigation, and admonitions with little configuration.
- The workflow publishes only the generated site from `docs/`, never private data or runtime output.

## Consequences

- `mkdocs.yml` defines navigation; new pages must be added there.
- `mkdocs build --strict` fails on broken internal links, which keeps cross-references accurate.
- To publish, set the repository's Pages source to **GitHub Actions** (see [repository layout](../reference/repository-layout.md)).
- Material for MkDocs reaches end of life on May 5, 2027 (notice printed by the build, December 2026). Its maintainers name Zensical as the successor, and it reads existing `mkdocs.yml` files. Revisit this decision before that date.
