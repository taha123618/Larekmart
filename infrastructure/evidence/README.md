# Hyperscale Readiness Evidence Inventory

This directory holds the machine-checkable evidence inventory for Larekmart's
hyperscale readiness milestones M1–M6. It does **not** store fabricated metrics:
live runtime results are written only by real cluster runs, under the artifact
patterns declared in the manifest.

| File                                 | Purpose                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------ |
| `hyperscale-readiness-evidence.json` | Source of truth mapping every milestone to its artifacts, gates, and pending live evidence |
| `hyperscale-evidence.schema.json`    | JSON Schema (draft 2020-12) for the evidence inventory                                     |
| `README.md`                          | This operator guide                                                                        |

## Validation

```bash
node scripts/verify-hyperscale-evidence.mjs
```

The gate verifies that:

- the manifest validates against its schema shape, required fields and enums,
- every milestone artifact exists in the repository,
- every gate script and validation command script exists, is executable and is
  referenced by the CI `validate-infra` job,
- all eleven hyperscale verification scripts are present and invoked,
- every live evidence item is honestly marked `runtime-validation-required`
  with an existing harness/script/collector/schema and acceptance criteria,
- no live evidence artifacts have been committed prematurely or with an
  invalid `executionMode`,
- `docs/HYPERSCALE-VALIDATION-EVIDENCE.md` documents the same inventory.

## Live evidence rules

1. A benchmark report is valid only when `executionMode` is `live` (see
   `infrastructure/load-tests/benchmark-evidence.schema.json`).
2. `scripts/region-failover.sh` and `scripts/backup-restore-drill.sh` emit
   `dry-run` reports in dry-run mode and never fabricate measurements.
3. Once a real run produces `infrastructure/evidence/failover-report.json`,
   `infrastructure/evidence/backup-restore-drill-report.json`, a benchmark run
   under `infrastructure/load-tests/results/<run-id>/`, or a chaos finding under
   `infrastructure/chaos/findings/`, update the matching `liveEvidence` item's
   status and link the artifact in the same change.
4. Static gates prove code, manifest, routing, schema and CI wiring. They do not
   prove live throughput, failover timing, restore duration, chaos resilience or
   multi-cell isolation.

## Adding a milestone or live artifact

1. Add the artifacts and gates to `hyperscale-readiness-evidence.json`.
2. Keep the JSON Schema in sync if the shape changes.
3. Reference the new hash/run id from `docs/HYPERSCALE-VALIDATION-EVIDENCE.md`.
4. Run `node scripts/verify-hyperscale-evidence.mjs`.
