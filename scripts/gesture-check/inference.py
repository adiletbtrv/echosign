"""Vercel entrypoint for the internal inference service."""

import os
from hmac import compare_digest
from pathlib import Path

from echosign_ml.app import create_app
from fastapi import Request
from fastapi.responses import JSONResponse

app = create_app(str(Path(__file__).resolve().parent / "private"))
key = os.environ.get("INFERENCE_KEY")
expected_authorization = f"Bearer {key}".encode() if key else None


@app.middleware("http")
async def authenticate(request: Request, call_next):
    authorization = request.headers.getlist("authorization")
    if (
        expected_authorization is None
        or len(authorization) != 1
        or not compare_digest(authorization[0].encode("latin-1"), expected_authorization)
    ):
        return JSONResponse(
            status_code=401,
            content={"code": "UNAUTHORIZED"},
            headers={"Cache-Control": "no-store", "WWW-Authenticate": "Bearer"},
        )

    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response
