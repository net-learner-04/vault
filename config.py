from dotenv import load_dotenv
import os
from pathlib import Path

load_dotenv()


# Resolve relative upload paths from the project, even when started elsewhere.
PROJECT_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = str((PROJECT_DIR / (os.getenv("UPLOAD_DIR") or "data")).resolve())


# Username of the auto-created admin account.
ADMIN_USERNAME: str = "admin"
# Maximum number of non-admin accounts allowed.
MAX_ACCOUNT: int = 10
# Number of failed logins before account lockout.
MAX_FAILED_LOGIN: int = 5
# How long the account stays locked after too many failures.
LOCKOUT_MINUTES: int = 15
# Days of inactivity before an account is marked dormant.
DORMANT_DAYS: int = 30


# How long a login session stays valid (1440 = 24 hours).
ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440


# Display name shown in the From field of outgoing emails.
MAIL_FROM_NAME: str = "Vault"


# Secret used to protect shared file keys.
SECRET_KEY: str = os.getenv("SECRET_KEY", "")
# Server secret used to recover a user's encryption key during a forgot-password
# reset. Defaults to SECRET_KEY when not set explicitly.
if not SECRET_KEY.strip() or SECRET_KEY == "change_me_to_a_long_random_string":
    raise RuntimeError("Set SECRET_KEY before starting Vault. Keep the original key on existing installations.")
RECOVERY_KEY: str = os.getenv("RECOVERY_KEY", "") or SECRET_KEY
if RECOVERY_KEY == "change_me_to_another_random_string":
    raise RuntimeError("Configure RECOVERY_KEY. Preserve existing key material when upgrading.")
# SQLAlchemy connection string to the SQLite database file.
DATABASE_URL: str = os.getenv("DATABASE_URL", "")
# API key from SendGrid for sending emails.
SENDGRID_API_KEY: str = os.getenv("SENDGRID_API_KEY", "")
# Password for the auto-created admin account.
ADMIN_PASSWORD: str = os.getenv("ADMIN_PASSWORD", "")
if ADMIN_PASSWORD == "change_me" or len(ADMIN_PASSWORD.encode()) > 72:
    raise RuntimeError("Choose a unique ADMIN_PASSWORD of at most 72 UTF-8 bytes.")
# Email address for the auto-created admin account.
ADMIN_EMAIL: str = os.getenv("ADMIN_EMAIL", "")
# Sender email address shown in outgoing emails.
MAIL_FROM: str = os.getenv("MAIL_FROM", "")
