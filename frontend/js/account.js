if (document.body.dataset.page === "index") {
  if (auth.isSignedIn()) window.location.href = "dashboard.html";
}

if (document.body.dataset.page === "login") {
  if (auth.isSignedIn()) window.location.href = "dashboard.html";

  const alertEl = document.getElementById("alert");
  const loginBtn = document.getElementById("loginBtn");
  const emailInput = document.getElementById("email");
  const rememberEmail = document.getElementById("rememberEmail");

  const savedEmail = localStorage.getItem("vault_email");
  if (savedEmail) { emailInput.value = savedEmail; rememberEmail.checked = true; }

  function showLogin() {
    document.getElementById("loginSection").style.display = "block";
    document.getElementById("dormantSection").style.display = "none";
  }

  document.getElementById("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const email = emailInput.value.trim();
    const password = document.getElementById("password").value;
    if (!email || !password) { showAlert(alertEl, "Please fill in all fields."); return; }
    if (rememberEmail.checked) localStorage.setItem("vault_email", email);
    else localStorage.removeItem("vault_email");
    await submitAccountForm(loginBtn, alertEl, "Signing in...", async () => {
      const res = await fetch(`${API}/api/user/login`, {
        method: "POST",
        headers: {"Content-Type": "application/x-www-form-urlencoded", "X-Vault": "browser"},
        body: new URLSearchParams({username: email, password})
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.access_token) {
        auth.signedIn();
        window.location.replace("dashboard.html");
      } else if (res.status === 403 && data.detail === "dormant") {
        document.getElementById("loginSection").style.display = "none";
        document.getElementById("dormantSection").style.display = "block";
        qs("#dormantSection button").focus();
      } else {
        const fallback = res.status >= 500 ? "Sign in is temporarily unavailable." : "Incorrect email or password.";
        showAlert(alertEl, typeof data.detail === "string" ? data.detail : fallback);
      }
    });
  });
  qs("#returnToLogin").onclick = showLogin;
}

if (document.body.dataset.page === "register") {
  if (auth.isSignedIn()) window.location.href = "dashboard.html";

  document.getElementById("requestForm").addEventListener("submit", async event => {
    event.preventDefault();
    const name = document.getElementById("regName").value.trim();
    const email = document.getElementById("regEmail").value.trim();
    const pw1 = document.getElementById("regPw1").value;
    const pw2 = document.getElementById("regPw2").value;
    const msg = document.getElementById("regMsg").value.trim();
    const a = document.getElementById("alert");

    if (!name || !email || !pw1 || !pw2) { showAlert(a, "Please fill in all required fields."); return; }
    if (pw1 !== pw2) { showAlert(a, "Passwords do not match."); return; }
    if (pw1.length < 10) { showAlert(a, "Password must be at least 10 characters."); return; }

    const btn = document.getElementById("submitBtn");
    await submitAccountForm(btn, a, "Submitting...", async () => {
      const res = await apiFetch("/api/user/request", {
        method: "POST",
        body: JSON.stringify({name, email, passwd1: pw1, passwd2: pw2, message: msg || null})
      });
      if (!res) return;
      if (res.ok) {
        document.getElementById("formSection").style.display = "none";
        document.getElementById("successSection").style.display = "block";
        qs("#successSection a").focus();
      } else {
        showAlert(a, await responseMessage(res, "Failed to submit request."));
      }
    });
  });
}

if (document.body.dataset.page === "reset_password") {
  let emailVal = "";

  document.getElementById("sendForm").addEventListener("submit", async event => {
    event.preventDefault();
    const email = document.getElementById("email").value.trim();
    const a = document.getElementById("alert1");
    if (!email) { showAlert(a, "Please enter your email."); return; }
    const btn = document.getElementById("sendBtn");
    await submitAccountForm(btn, a, "Sending...", async () => {
      const res = await fetch(`${API}/api/user/password/reset-request`, {method: "POST", headers: {"X-Vault": "browser", "Content-Type": "application/json"}, body: JSON.stringify({email})});
      if (res.ok) {
        emailVal = email;
        document.getElementById("step1").style.display = "none";
        document.getElementById("step2").style.display = "block";
        qs("#code").focus();
      } else {
        showAlert(a, await responseMessage(res, "Could not send the verification code."));
      }
    });
  });

  document.getElementById("resetForm").addEventListener("submit", async event => {
    event.preventDefault();
    const code = document.getElementById("code").value.trim();
    const newPass = document.getElementById("newPass").value;
    const newPass2 = document.getElementById("newPass2").value;
    const a = document.getElementById("alert2");
    if (!code || !newPass || !newPass2) { showAlert(a, "Please fill in all fields."); return; }
    if (!/^\d{6}$/.test(code)) { showAlert(a, "Enter the 6-digit verification code."); return; }
    if (newPass !== newPass2) { showAlert(a, "Passwords do not match."); return; }
    if (newPass.length < 10) { showAlert(a, "Password must be at least 10 characters."); return; }

    const btn = document.getElementById("resetBtn");
    await submitAccountForm(btn, a, "Resetting...", async () => {
      const res = await fetch(`${API}/api/user/password/reset`, {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-Vault": "browser"},
        body: JSON.stringify({email: emailVal, code, new_password: newPass, new_password2: newPass2})
      });
      if (res.ok) {
        btn.form.hidden = true;
        showAlert(a, "Password reset! Redirecting...", "success");
        setTimeout(() => window.location.href = "login.html", 1500);
      } else {
        showAlert(a, await responseMessage(res, "Invalid or expired code."));
      }
    });
  });

  document.getElementById("backBtn").addEventListener("click", () => {
    document.getElementById("step2").style.display = "none";
    document.getElementById("step1").style.display = "block";
    qs("#email").focus();
  });
}
