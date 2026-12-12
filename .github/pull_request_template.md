## Plan section

<!-- Which plan and section this implements, e.g. "docs/greenthread-backend-plan-3.md, phase J: GreenThread MCP server". Required. -->

## What changed

## Migrations

<!-- New migration files (existing tables change only through new migrations). Write "none" if there are none. -->

## Tests

- [ ] SQL tests (`./scripts/test_db.sh`)
- [ ] Core tests (`services/core`: `python -m pytest -q tests`)
- [ ] Verifier tests (`python -m pytest -q scripts/tests`)
- [ ] `npm run typecheck && npm test && npm run build`
- [ ] Types regenerated after a migration (`./scripts/gen_types.sh`)
- [ ] `./scripts/check_secrets.sh`

## Data and keys

- [ ] No rate, calorific value or emission factor added without a cited source (otherwise a TODO)
- [ ] No API key or production credential in the diff
