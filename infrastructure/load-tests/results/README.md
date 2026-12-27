# Staged Benchmark Results

Artifacts written by `infrastructure/load-tests/staged-benchmark.sh` and
`scripts/collect-benchmark-evidence.mjs`. Each run creates a directory named
`<run-id>/` containing, per stage:

| File                               | Contents                                                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------- |
| `<stage>-k6-summary.json`          | Raw k6 summary (HTTP RPS, iteration rate, dropped iterations, p50/p95/p99, error/timeout rates) |
| `<stage>-k6.log`                   | Full k6 console output                                                                          |
| `<stage>-evidence.json`            | Normalized evidence plus raw Prometheus/kubectl/PostgreSQL/MongoDB snapshots                    |
| `<stage>-evidence.json.meta.json`  | Lightweight run metadata and invariant outcome                                                  |
| `<stage>-summary.md`               | Human-readable evidence summary                                                                 |
| `failure-injection-applied-at.txt` | Present when `FAILURE_INJECTION=1` on the sustained stage                                       |

The JSON schema is `infrastructure/load-tests/benchmark-evidence.schema.json`.
Evidence values are never fabricated: any unreachable source is recorded as
`available: false` with an error string. A benchmark report is only valid when
`executionMode` is `live`.

Inventory invariant (`availableQuantity + reservedQuantity + soldQuantity = quantity`
on the durable PostgreSQL `inventory_items` ledger) is asserted after every
stage; the harness aborts with exit code 2 on any violation.
