# Documentation site

If you fork the sample, use the same Markdown on GitHub and in a navigable site. MkDocs builds `docs/`, and GitHub Actions publishes the generated site to GitHub Pages when your fork has Pages enabled.

## Reasons

- The [MkDocs theme](https://github.com/asiffer/mkdocs-shadcn) provides navigation and search without a separate web application.
- The workflow publishes the generated site, not runtime files outside the documentation tree.

## Consequences

- `mkdocs.yml` defines navigation; new pages must be added there.
- Run `mkdocs build --strict` before publishing to catch build and link warnings.
- To publish, set the repository's Pages source to **GitHub Actions** (see [repository layout](../reference/repository-layout.md)).
- The theme is pinned to `mkdocs-shadcn>=0.13,<0.14` in `requirements-docs.txt` because it is pre-1.0. Template overrides in `overrides/` may need updates when the pin moves.
