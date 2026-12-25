FROM python:3.12-slim
WORKDIR /srv
COPY pyproject.toml ./
COPY payments ./payments
RUN pip install --no-cache-dir .
RUN useradd --create-home runner
USER runner
EXPOSE 8000
CMD ["uvicorn", "payments.app:from_env", "--factory", "--host", "0.0.0.0", "--port", "8000"]
