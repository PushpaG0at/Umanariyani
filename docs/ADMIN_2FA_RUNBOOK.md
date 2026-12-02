# Admin TOTP 2FA Rollout & Break-Glass Recovery Runbook

## Prerequisites Before Deployment
1. Ensure `ADMIN_EMAIL` in production `.env` lists all authorized admin email addresses (comma-separated, e.g. `admin@umanarayni.com,owner@umanarayni.com`). Production startup now fails fast if `ADMIN_EMAIL` is empty.
2. Run idempotent migrations before starting/reloading PM2 so `admin_break_glass_tokens`, `totp_secret`, `totp_enabled`, and review/order columns exist:
   ```bash
   npm run migrate
   ```

## What Each Admin Sees on First Login Post-Deploy
- If an admin opens `/admin.html` with an old non-TOTP cookie (or after signing in via storefront OTP on `/signin.html`), protected API calls return `403 ADMIN_2FA_REQUIRED` and `#adminLoginModal` opens automatically. **The admin is NOT locked out of enrollment**, because `/admin.html` and `POST /api/admin/login` are accessible without an active TOTP session.

## Step-by-Step First-Time Enrollment
1. Open `https://umanarayni.com/admin.html`.
2. In the **Admin Authentication** modal, enter your admin **Email** and **Password** (leave the 6-digit code blank) and click **Verify & Access Admin Dashboard**.
3. The server detects `totp_enabled = FALSE`, generates a Base32 secret, and displays the **First-time 2FA Setup** box (`#adminTotpSetupBox`) with your secret key.
4. Open Google Authenticator, 1Password, or Authy and choose **Enter a setup key** (time-based / 6 digits / 30s) using that secret.
5. Enter the 6-digit code shown in the authenticator app into **6-Digit Authenticator Code (TOTP)** (keeping your email and password filled) and click **Verify & Access Admin Dashboard** again.
6. The server verifies the first code, sets `totp_enabled = TRUE`, writes `ADMIN_TOTP_2FA_SETUP_COMPLETED` to `admin_audit_logs`, and issues a `totpVerified: true` HTTP-only session cookie. Subsequent logins require the current 6-digit code immediately.

## Lost Authenticator / Emergency Break-Glass Recovery on EC2
All recovery actions must be executed over SSH on the EC2 host and are recorded in `admin_audit_logs`:

1. Inspect admin accounts and TOTP enrollment status:
   ```bash
   node scripts/admin-break-glass.js status
   ```
2. **Preferred recovery (rotates TOTP secret for interactive browser login):**
   ```bash
   node scripts/admin-break-glass.js reset-totp <admin-email>
   ```
   Add the printed Base32 secret / `otpauth://` URI to the new authenticator app, verify using the printed 30-second test code, and log in normally at `/admin.html`.
3. **Single-use emergency API token (for automated or urgent 1-call API intervention):**
   ```bash
   node scripts/admin-break-glass.js issue-token <admin-email>
   ```
   Issues a 15-minute `Bearer` JWT tracked in `admin_break_glass_tokens` (`jti`). It is invalidated immediately on its first protected `/api/admin/*` request (`BREAK_GLASS_TOKEN_CONSUMED`) and any replay fails with `403 BREAK_GLASS_TOKEN_INVALID`.
