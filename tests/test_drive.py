"""Run in a fresh process with python -B -m unittest discover -s tests."""
import io
import os
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from cryptography.exceptions import InvalidTag
from fastapi import HTTPException, UploadFile
from starlette.requests import Request
from starlette.responses import Response

sandbox = tempfile.TemporaryDirectory()
os.environ.update(UPLOAD_DIR=sandbox.name, SECRET_KEY="temporary-test-only",
                  DATABASE_URL="sqlite:///" + sandbox.name + "/test.db")
import auth
import crypto
import db
import files
import mailer
import trash
import uploads
import users
from models import Files
from schemas import FileCopyBody, FolderCreate


def tearDownModule():
    db.engine.dispose()
    sandbox.cleanup()


class DriveTests(unittest.TestCase):
    def setUp(self):
        db.Base.metadata.drop_all(db.engine)
        db.Base.metadata.create_all(db.engine)
        db.run_migrations()
        self.db = db.SessionLocal()
        self.addCleanup(self.db.close)
        self.user = users.create_user_record(self.db, "member", "hash", "user@example.org")
        self.dek = crypto.generate_dek()

    def upload(self, name="demo.txt", data=b"test", **options):
        return uploads.upload_file(UploadFile(io.BytesIO(data), filename=name),
                                   db=self.db, current_user=self.user, dek=self.dek, **options)["id"]

    def row(self, key):
        return self.db.get(Files, key)

    def folder(self, name):
        return files.create_folder(FolderCreate(folder_name=name), self.db, self.user)["folder_id"]

    def test_nested_restore_and_collision(self):
        key = self.upload(relative="A/B/demo.txt")
        child = self.row(key).parent_id
        parent = self.row(child).parent_id
        trash.recycle(self.db, self.user, {key, parent})
        self.assertTrue(all(self.row(i).is_deleted for i in (parent, child, key)))
        self.assertEqual([p.id for p in trash.get_trash(self.db, self.user)], [parent])
        self.folder("A")
        trash.restore_file(parent, self.db, self.user)
        self.assertEqual(self.row(parent).file_name, "A (1)")
        self.assertTrue(Path(self.row(key).file_path).is_file())
        self.assertFalse(self.row(key).is_deleted)

    def test_independent_and_expired_trash(self):
        key = self.upload(relative="A/B/test.txt")
        parent = self.row(key).parent_id
        trash.recycle(self.db, self.user, {key})
        trash.recycle(self.db, self.user, {parent})
        self.row(parent).deleted_at = datetime.now() - timedelta(days=32)
        self.db.commit()
        trash.clean_old_trash(self.db)
        self.assertIsNone(self.row(parent))
        trash.restore_file(key, self.db, self.user)
        self.assertIsNone(self.row(key).parent_id)

    def test_limits(self):
        self.user.storage_limit = 5
        self.db.commit()
        key = self.upload()
        with self.assertRaises(HTTPException):
            self.upload()
        with self.assertRaises(HTTPException):
            files.copy_file(FileCopyBody(file_id=key), self.db, self.user)
        trash.recycle(self.db, self.user, {key})
        self.upload()
        with self.assertRaises(HTTPException):
            trash.restore_file(key, self.db, self.user)
        self.assertTrue(self.row(key).is_deleted)

    def test_rollback(self):
        key = self.upload()
        old = Path(self.row(key).file_path)
        before = old.read_bytes()
        with patch.object(self.db, "commit", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                self.upload(data=b"changed", conflict="replace")
            with self.assertRaises(RuntimeError):
                trash.recycle(self.db, self.user, {key})
        self.assertEqual(old.read_bytes(), before)
        self.assertFalse(self.row(key).is_deleted)

    def test_chunked_roundtrip_and_integrity(self):
        payload = b"a" * uploads.PART + b"tail"
        key = uploads.begin(len(payload), self.db, self.user)["key"]
        for offset in (0, uploads.PART):
            uploads.append_part(key, offset, UploadFile(io.BytesIO(payload[offset:offset+uploads.PART])),
                                self.user, self.dek)
        item = self.row(uploads.finish(key, "big.bin", db=self.db, user=self.user, dek=self.dek)["id"])
        self.assertEqual(b"".join(crypto.iter_decrypted(item.file_path, self.dek, item.enc_iv, uploads.PART-1)), b"atail")
        with open(item.file_path, "r+b") as out:
            out.write(bytes([Path(item.file_path).read_bytes()[0] ^ 1]))
        with self.assertRaises(InvalidTag):
            next(crypto.iter_decrypted(item.file_path, self.dek, item.enc_iv))

    def test_legacy_ciphertext(self):
        iv = crypto.new_file_iv()
        cipher = crypto.Cipher(crypto.algorithms.AES(self.dek[:32]), crypto.modes.CTR(iv)).encryptor()
        path = Path(self.user.storage_path) / "existing"
        path.write_bytes(cipher.update(b"original") + cipher.finalize())
        self.assertEqual(b"".join(crypto.iter_decrypted(path, self.dek, crypto.b64e(iv))), b"original")

    def test_session_revoked_on_lock(self):
        req = Request({"type": "http", "headers": []})
        key = auth.issue_session(self.db, self.user, self.dek, req, Response())
        req = Request({"type": "http", "headers": [(b"authorization", ("Bearer " + key).encode())]})
        self.assertEqual(auth.get_current_dek(auth.resolve_session(req, self.db)), self.dek)
        users.lock_user(self.db, self.user)
        users.unlock_user(self.db, self.user)
        with self.assertRaises(HTTPException):
            auth.resolve_session(req, self.db)

    def test_password_recovery_preserves_files(self):
        users._store_dek_keys(self.user, self.dek, "first-password")
        self.db.commit()
        key = self.upload()
        users.reset_user_dek_for_password(self.db, self.user, "second-password")
        dek = crypto.unwrap_dek(self.user, "second-password")
        item = self.row(key)
        self.assertEqual(b"".join(crypto.iter_decrypted(item.file_path, dek, item.enc_iv)), b"test")

    def test_existing_schema_upgrade_is_repeatable(self):
        from sqlalchemy import create_engine
        engine = create_engine("sqlite:///:memory:")
        self.addCleanup(engine.dispose)
        with engine.begin() as connection:
            connection.exec_driver_sql("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)")
            connection.exec_driver_sql("INSERT INTO users VALUES (7, 'existing')")
        db.Base.metadata.create_all(engine)
        with patch.object(db, "engine", engine):
            db.run_migrations()
            db.run_migrations()
        with engine.connect() as connection:
            self.assertEqual(connection.exec_driver_sql("SELECT id, name, upload_limit FROM users").one(),
                             (7, "existing", None))

    def test_owner_and_upload_limit(self):
        self.user.upload_limit = 3
        self.db.commit()
        with self.assertRaises(HTTPException):
            self.upload()
        item = self.upload(data=b"ok")
        other = users.create_user_record(self.db, "other", "hash", "two@example.org")
        with self.assertRaises(HTTPException):
            files.copy_items(self.db, other, {item}, None)
        with self.assertRaises(HTTPException):
            trash.recycle(self.db, other, {item})

    def test_old_trash_folder_in_original_location(self):
        item = self.upload(relative="Legacy/doc.txt")
        root = self.row(item).parent_id
        self.row(root).is_deleted = self.row(item).is_deleted = True
        self.db.commit()
        trash.restore_file(root, self.db, self.user)
        self.assertEqual(self.row(root).file_name, "Legacy")
        self.assertFalse(self.row(item).is_deleted)
        self.assertTrue(Path(self.row(item).file_path).is_file())

    def test_missing_empty_home_is_recreated_on_upload(self):
        directory = Path(self.user.storage_path)
        directory.rmdir()
        self.assertIsNone(uploads.upload_check("demo.txt", None, self.db, self.user)["id"])
        self.assertFalse(directory.exists())
        self.assertTrue(Path(self.row(self.upload()).file_path).is_file())

    def test_missing_existing_home_requires_storage_recovery(self):
        key = self.upload()
        directory = Path(self.user.storage_path)
        directory.rename(directory.with_name(directory.name + "-original"))
        with self.assertRaises(HTTPException) as error:
            self.upload()
        self.assertEqual(error.exception.status_code, 503)
        self.assertFalse(directory.exists())
        self.assertEqual(self.row(key).file_name, "demo.txt")

    def test_storage_errors_have_actionable_messages(self):
        import errno
        for code, status in [(errno.EACCES, 503), (errno.ENOSPC, 507)]:
            with patch.object(uploads.tempfile, "NamedTemporaryFile", side_effect=OSError(code, "test")), \
                    self.assertLogs(level="ERROR"), self.assertRaises(HTTPException) as error:
                self.upload()
            self.assertEqual(error.exception.status_code, status)

    def test_duplicate_check_is_scoped_and_safe(self):
        first = self.upload(relative="notes/lab.pdf")
        folder = self.row(first).parent_id
        self.assertIsNone(uploads.upload_check("lab.pdf", None, self.db, self.user)["id"])
        self.assertEqual(uploads.upload_check("notes/lab.pdf", None, self.db, self.user)["id"], first)
        self.assertEqual(uploads.upload_check("lab.pdf", folder, self.db, self.user)["id"], first)
        for suffix in (1, 2):
            other = self.upload(relative="notes/lab.pdf")
            self.assertEqual(self.row(other).file_name, f"lab ({suffix}).pdf")
        with self.assertRaises(HTTPException):
            self.upload(relative="notes/lab.pdf", conflict="replace", expected=other)
        self.assertEqual(self.upload(relative="notes/lab.pdf", conflict="replace", expected=first), first)

    def test_duplicate_names_and_replacement(self):
        key = self.upload()
        duplicate = self.upload()
        self.assertEqual(self.row(duplicate).file_name, "demo (1).txt")
        link = files.create_share_link(files.ShareCreate(file_id=key), self.db, self.user, self.dek)
        self.assertTrue(link["url"])
        self.assertEqual(self.upload(data=b"second", conflict="replace"), key)
        self.assertFalse(files.list_shared_links(self.db, self.user))
        self.assertEqual(self.row(key).file_size, 6)

    def test_reset_codes(self):
        email = self.user.email
        with patch.object(mailer, "_send_email"), patch.object(mailer, "_generate_code", return_value="123456"):
            mailer.send_reset_code(email)
            self.assertTrue(mailer.verify_code(email, "123456", "reset"))
            self.assertFalse(mailer.verify_code(email, "123456", "reset"))
            mailer.send_reset_code(email)
            for _ in range(5):
                self.assertFalse(mailer.verify_code(email, "000000", "reset"))
            self.assertFalse(mailer.verify_code(email, "123456", "reset"))
