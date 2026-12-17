from sendgrid import SendGridAPIClient
from sendgrid.helpers.mail import Mail
from datetime import datetime, timedelta
from config import SENDGRID_API_KEY, MAIL_FROM, MAIL_FROM_NAME
import secrets
from threading import Lock

verify_store = {}
_lock = Lock()


def _generate_code():
    return f"{secrets.randbelow(1000000):06d}"


def _build_html(title: str, message: str, code: str, expire_minutes: int):
    return f"""
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>{title}</title>
</head>
<body style="margin:0;padding:0;background:#07091a;font-family:'Helvetica Neue',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#07091a;padding:48px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">

          <tr>
            <td align="center" style="padding-bottom:32px;">
              <table cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background:linear-gradient(135deg,#6366f1,#8b5cf6);border-radius:12px;padding:10px 14px;vertical-align:middle;">
                    <span style="font-size:18px;">&#9729;</span>
                  </td>
                  <td style="padding-left:10px;vertical-align:middle;">
                    <span style="color:#f0f0ff;font-size:1.15rem;font-weight:800;letter-spacing:-0.4px;">{MAIL_FROM_NAME}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:40px 36px;">

              <p style="margin:0 0 8px;color:#a5b4fc;font-size:0.75rem;font-weight:700;letter-spacing:0.1em;text-transform:uppercase;">{title}</p>
              <h1 style="margin:0 0 16px;color:#f0f0ff;font-size:1.5rem;font-weight:800;letter-spacing:-0.5px;line-height:1.2;">{message}</h1>
              <p style="margin:0 0 28px;color:#a0a0c0;font-size:0.9rem;line-height:1.6;">Use the verification code below. It expires in <strong style="color:#f0f0ff;">{expire_minutes} minutes</strong>.</p>

              <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;">
                <tr>
                  <td align="center" style="background:rgba(99,102,241,0.12);border:1px solid rgba(99,102,241,0.25);border-radius:12px;padding:24px;">
                    <span style="color:#f0f0ff;font-size:2.5rem;font-weight:800;letter-spacing:0.35em;font-variant-numeric:tabular-nums;">{code}</span>
                  </td>
                </tr>
              </table>

              <table width="100%" cellpadding="0" cellspacing="0" style="background:rgba(244,63,94,0.08);border:1px solid rgba(244,63,94,0.18);border-radius:10px;margin-bottom:8px;">
                <tr>
                  <td style="padding:12px 16px;color:#fb7185;font-size:0.82rem;line-height:1.5;">
                    If you did not request this code, you can safely ignore this email. Do not share this code with anyone.
                  </td>
                </tr>
              </table>

            </td>
          </tr>

          <tr>
            <td align="center" style="padding-top:28px;">
              <p style="margin:0;color:#555580;font-size:0.76rem;line-height:1.6;">
                This email was sent by {MAIL_FROM_NAME} &middot; Your private cloud storage<br/>
                &copy; {datetime.now().year} {MAIL_FROM_NAME}. All rights reserved.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
"""


def _send_email(to: str, subject: str, html: str):
    message = Mail(
        from_email=(MAIL_FROM, MAIL_FROM_NAME),
        to_emails=to,
        subject=subject,
        html_content=html
    )
    sg = SendGridAPIClient(SENDGRID_API_KEY)
    sg.send(message)


def invalidate(email):
    with _lock:
        verify_store.pop(email, None)


def send_reset_code(to: str):
    now = datetime.now()
    with _lock:
        previous = verify_store.get(to)
        if previous and previous["resend"] > now:
            return
        code = _generate_code()
        verify_store[to] = {"code": code, "attempts": 5,
                            "resend": now + timedelta(minutes=1),
                            "expire": now + timedelta(minutes=5)}
    html = _build_html(
        title="Password Reset",
        message="Reset your password",
        code=code,
        expire_minutes=5
    )
    _send_email(to, f"[{MAIL_FROM_NAME}] Reset your password", html)


def verify_code(email: str, code: str, code_type: str = None):
    with _lock:
        entry = verify_store.get(email)
        if not entry or code_type != "reset":
            return False
        if datetime.now() >= entry["expire"]:
            del verify_store[email]
            return False
        if not entry["attempts"]:
            return False
        entry["attempts"] -= 1
        if not secrets.compare_digest(entry["code"].encode(), code.encode()):
            return False
        del verify_store[email]
        return True
