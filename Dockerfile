ARG RUNTIME=runtime
FROM python:3.11-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 libgomp1 libgl1 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt && python -m pip check
FROM ${RUNTIME} AS service
COPY requirements.txt .
RUN python -m pip install --no-index -r requirements.txt && python -m pip check
RUN mkdir -p /app/data && chown 10001:10001 /app/data
COPY app/ ./app/
COPY config.json .
COPY userscript/xiaochucaptcha.user.js ./userscript/
COPY userscript/xiaochucaptcha.meta.js ./userscript/
USER 10001:10001
ENV CAPTCHA_SERVER__HOST=0.0.0.0
EXPOSE 7070
HEALTHCHECK --interval=20s --timeout=6s --start-period=60s --retries=3 \
 CMD ["python","-m","app.probe"]
CMD ["python","-m","app"]
