"""Standalone local SQLite server launcher for Playwright E2E tests.

Never touches Neon or production environment files.
"""
import os
import pathlib
import sys

BACKEND_DIR = pathlib.Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

DB_PATH = BACKEND_DIR / ".e2e_test.db"
if DB_PATH.exists():
    DB_PATH.unlink()

os.environ["DATABASE_URL"] = f"sqlite:///{DB_PATH.as_posix()}"
os.environ["APP_ENV"] = "development"
os.environ["SEED_DEMO_DATA"] = "false"
os.environ["BACKEND_CORS_ORIGINS"] = "http://127.0.0.1:3010,http://localhost:3010"
os.environ["SECRET_KEY"] = "e2e-only-test-secret-key-at-least-64-characters-long-1234567890abcd"
os.environ["PLATFORM_ADMIN_EMAIL"] = "e2e-platform@noram.example.com"
os.environ["PLATFORM_ADMIN_PASSWORD"] = "E2ePlatform!2026"

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(line_buffering=True)
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(line_buffering=True)

from app.core.database import Base, SessionLocal, engine  # noqa: E402
from app.db.seed import seed_initial_platform  # noqa: E402
import uvicorn  # noqa: E402


def main() -> None:
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_initial_platform(db)
    finally:
        db.close()

    uvicorn.run("app.main:app", host="127.0.0.1", port=8010, log_level="info")


if __name__ == "__main__":
    main()
