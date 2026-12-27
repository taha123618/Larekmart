# Runbook: MLOps Alerts

**Alerts:** `HighFeatureDriftDetected`, `MLInferenceLatencyHigh`, `MLTrainingQualityGateRejected`

## Diagnosis

- Query the live diagnostics endpoint for the affected ML service:

  ```bash
  kubectl exec -n larekmart deploy/<fraud-service|recommendation-service> -- \
    wget -qO- http://localhost:<port>/api/v1/<service>/mlops/status
  ```

- Check metrics: `ml_feature_drift_psi`, inference latency histogram, model version gauge,
  quality gate pass/fail.
- Inspect MLflow run history and retraining CronJob logs
  (`infrastructure/kubernetes/base/mlops/retraining-cronjobs.yaml`).

## Mitigation

- **Feature drift PSI ≥ 0.25**: trigger retraining via CronJob (`kubectl create job --from=cronjob/<retrain> <name> -n larekmart`);
  verify dataset validation passes; if quality gate fails, production model must stay on the
  previous registered version (do not promote failed artifact).
- **Inference latency**: check pod CPU/memory, batch size, feature-store/DB latency; scale replicas
  if resource bound; fallback path must remain low-latency.
- **Quality gate rejected**: inspect validation report and params (`params.yaml`), fix data/schema
  drift; never bypass the gate.

## Verify

PSI < 0.10 or retraining complete with passing gate, latency back within SLO,
`/mlops/status` shows healthy model version and no alerts.
