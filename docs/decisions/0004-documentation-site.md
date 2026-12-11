# Documentation site

**Status:** Accepted (2026-12-10). Configuration added; not yet published.

## Decision

Publish the `docs/` folder to GitHub Pages with MkDocs and the [mkdocs-shadcn](https://github.com/asiffer/mkdocs-shadcn) theme, built by a GitHub Actions workflow.

## Reasons

- The Markdown files read correctly on GitHub and on the site, so there is one source.
- mkdocs-shadcn provides search, navigation, admonitions, and dark mode, and uses the default shadcn/ui neutral colors. Its CSS variables mean `docs/assets/stylesheets/theme.css` can take any theme from ui.shadcn.com.
- The workflow publishes only the generated site from `docs/`, never private data or runtime output.

## Consequences

- `mkdocs.yml` defines navigation; new pages must be added there.
- `mkdocs build --strict` fails on broken internal links, which keeps cross-references accurate.
- To publish, set the repository's Pages source to **GitHub Actions** (see [repository layout](../reference/repository-layout.md)).
- The theme is pinned to `mkdocs-shadcn>=0.13,<0.14` in `requirements-docs.txt` because it is pre-1.0. Template overrides in `overrides/` may need updates when the pin moves.
