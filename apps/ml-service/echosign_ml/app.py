import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from threading import BoundedSemaphore

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .contracts import InferenceRequest, InferenceResult
from .model import Recognizer

logger = logging.getLogger(__name__)


def create_app(model_dir: str | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        configured_dir = model_dir if model_dir is not None else os.getenv("MODEL_DIR")
        app.state.recognizer = None
        if configured_dir:
            try:
                app.state.recognizer = Recognizer.load(Path(configured_dir))
            except Exception as error:  # noqa: BLE001 - Stay unready on any artifact loading error.
                logger.error("ML artifact unavailable (%s)", type(error).__name__)
        yield

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    slots = BoundedSemaphore(2)

    @app.exception_handler(RequestValidationError)
    async def invalid_input(_request: Request, _error: RequestValidationError):
        return JSONResponse(status_code=422, content={"code": "INVALID_WINDOW"})

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/ready")
    def ready():
        if app.state.recognizer is None:
            raise HTTPException(status_code=503, detail="MODEL_UNAVAILABLE")
        return {"status": "ready", "modelVersion": app.state.recognizer.manifest.model_version}

    @app.post("/v1/inference", response_model=InferenceResult)
    def infer(request: InferenceRequest):
        if all(frame.left is None and frame.right is None for frame in request.frames):
            return InferenceResult(status="no_hands")
        recognizer = app.state.recognizer
        if recognizer is None:
            raise HTTPException(status_code=503, detail="MODEL_UNAVAILABLE")
        if not slots.acquire(blocking=False):
            raise HTTPException(status_code=503, detail="MODEL_BUSY")
        try:
            return recognizer.predict(request)
        except Exception as error:
            logger.error("ML inference failed (%s)", type(error).__name__)
            raise HTTPException(status_code=503, detail="MODEL_UNAVAILABLE") from error
        finally:
            slots.release()

    return app


app = create_app()
