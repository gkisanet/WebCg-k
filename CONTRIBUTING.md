# Contributing

Use the Node and pnpm versions pinned in `.node-version` and `package.json`.
Follow [SETUP.md](docs/SETUP.md) to create a local environment. Use synthetic
data in tests. Never commit local accounts, tokens, screenshots of production
workspaces, database exports, or customer assets.

Changes should explain the user-visible behavior and verification performed.
Run `corepack pnpm check`, `corepack pnpm test` and `corepack pnpm build`.
For API/database changes, also run `corepack pnpm test:db:up` and
`corepack pnpm test:api`. Database migrations live in `apps/api/migrations`;
add new migrations instead of editing applied ones.

Public API changes must update the corresponding `docs/v2/*.openapi.json`
using the `contract:v2:*` scripts. UI and renderer behavior can be checked
with the Playwright configurations in the repository. Browser and software
tests do not substitute for CasparCG, DeckLink or on-air equipment acceptance.

New dependencies and copied assets must retain their license and attribution.
By submitting a contribution for inclusion, you agree to provide it under
Apache-2.0, except for explicitly identified third-party material.
