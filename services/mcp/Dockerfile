# The core service with the MCP server at /mcp, in one container.
# Build from the repository root:  docker build -f services/mcp/Dockerfile .
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 tesseract-ocr tesseract-ocr-ben \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY services/core/requirements.txt services/core/requirements.txt
RUN pip install --no-cache-dir -r services/core/requirements.txt pytesseract pillow sentry-sdk[fastapi]
# same layout as the repository: the MCP package finds services/core and scripts/verify_passport.py from it
COPY services/core/app services/core/app
COPY services/core/prompts services/core/prompts
COPY services/mcp/greenthread_mcp services/mcp/greenthread_mcp
COPY scripts/verify_passport.py scripts/verify_passport.py
ENV PORT=8000 PYTHONPATH=/app/services/mcp:/app/services/core
CMD ["sh", "-c", "uvicorn greenthread_mcp.asgi:app --host 0.0.0.0 --port ${PORT} --proxy-headers"]
