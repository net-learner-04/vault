from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

from config import DATABASE_URL

engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False, "timeout": 30})
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def run_migrations():
    """Add missing columns to existing SQLite databases."""
    additions = {
        "users": {
            "upload_limit": "BIGINT",
            "dek_wrapped": "VARCHAR",
            "dek_nonce": "VARCHAR",
            "dek_tag": "VARCHAR",
            "kek_salt": "VARCHAR",
            "dek_wrapped_recovery": "VARCHAR",
            "dek_nonce_recovery": "VARCHAR",
            "dek_tag_recovery": "VARCHAR",
        },
        "files": {
            "enc_iv": "VARCHAR",
        },
        "shared_links": {
            "dek_wrapped": "VARCHAR",
            "dek_nonce": "VARCHAR",
            "dek_tag": "VARCHAR",
        },
    }
    with engine.connect() as conn:
        for table, columns in additions.items():
            try:
                existing = {row[1] for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}
            except Exception:
                continue
            for column, ddl in columns.items():
                if column not in existing:
                    conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
        for table in Base.metadata.sorted_tables:
            for index in table.indexes:
                index.create(conn, checkfirst=True)
        conn.commit()
