from fastapi import APIRouter, Depends

from app.core.security import verify_admin_role

router = APIRouter(prefix="/api/v1/fraud/mlops", tags=["MLOps"])


@router.get(
    "/status",
    dependencies=[Depends(verify_admin_role)],
)
async def get_mlops_status():
    """
    Returns live MLOps health for fraud-service: active model version & SHA-256 hash,
    quality gate status, per-feature PSI drift, inference latency p99, and total predictions.
    Requires an admin JWT or the internal service secret.
    """
    from app.engine.ml_engine import ml_engine

    return ml_engine.get_standard_mlops_status()
