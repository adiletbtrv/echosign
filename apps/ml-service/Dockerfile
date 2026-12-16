FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8000
WORKDIR /app
COPY pyproject.toml ./
COPY echosign_ml/ ./echosign_ml/
RUN pip install --no-cache-dir . && useradd --system --no-create-home inference
USER inference
EXPOSE 8000
CMD ["sh", "-c", "exec uvicorn echosign_ml.app:app --host 0.0.0.0 --port \"$PORT\" --no-access-log"]
