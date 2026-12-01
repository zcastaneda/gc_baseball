# GameChanger Play-by-Play & Pitch Sync (Firefox Add-on + Private Google Sheets Analytics)

Capture baseball **play-by-play** and **pitch-by-pitch** logs from your logged-in [`web.gc.com`](https://web.gc.com) session in **Firefox**, sync them **privately** to your own Google Sheet using **Google OAuth 2.0 (`drive.file` least-privilege scope)**, and analyze them in an interactive dashboard.

---

## Security Architecture (Zero Public URLs, Zero Full-Drive Access)

- **No public Web App ("Anyone" access is completely eliminated):** The add-on talks directly to `https://sheets.googleapis.com/v4/spreadsheets` using your own Google OAuth 2.0 session.
- **Least-privilege `drive.file` scope:** Google strictly restricts the add-on to **only the single spreadsheet it creates** (`GameChanger Pitch & Play Log`). It cannot read, list, or edit any other file or spreadsheet in your Google Drive.
- **Private Testing-mode OAuth app:** Only the Google email address(es) you explicitly add as **Test Users** in your own Google Cloud project can sign in.
- **Memory-only short-lived tokens:** Access tokens live only in `browser.storage.session` (wiped automatically when Firefox closes, never written to disk) and can be revoked with one click (**Sign Out & Revoke**).
- **Stable Gecko Add-on ID:** `manifest.json` pins `gamechanger-pitch-sync@local.dev` so your Firefox OAuth Redirect URI stays permanent across reloads.

---

## Setup Guide for Firefox (Firefox 128+)

### 1. Load the Add-on in Firefox
1. Open Firefox and go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `gamechanger-sync/extension/manifest.json`.
3. Click the extension icon in your Firefox toolbar (pin it via the puzzle icon if desired).
4. If Firefox shows the **Firefox Site Permission Needed** card at the top, click **Grant web.gc.com & Google Sheets Access** once (Firefox MV3 requires explicit user consent for host permissions).
5. Open the **Private Sync** tab and click **Copy** next to **Your Extension Redirect URI** (looks like `https://<hash>.extensions.allizom.org/oauth2`).

> **Making the install permanent in Firefox:** Temporary add-ons loaded in `about:debugging` unload when Firefox restarts. To install permanently in standard Firefox Release without publishing publicly, zip the `extension/` folder contents and upload it as **Unlisted / Self-Distribution** on [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) (free, automated signing in ~2 minutes) to get a privately signed `.xpi` file you can drag into Firefox once.

### 2. Create Your Private Google Cloud OAuth Client (Free, 3 Minutes)
1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a new project (e.g., `GameChanger Personal Sync`).
2. Go to **APIs & Services → Library**, search for **Google Sheets API**, and click **Enable**.
3. Go to **Google Auth Platform / OAuth consent screen**:
   - Choose **External** (for personal Gmail) — keep Publishing status as **Testing** (do NOT publish publicly!).
   - Under **Test users**, add **only your own Gmail address**.
   - Under **Scopes**, add `https://www.googleapis.com/auth/drive.file`.
4. Go to **Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**
   - Under **Authorized redirect URIs**, paste your Firefox Redirect URI (`https://<hash>.extensions.allizom.org/oauth2`) from Step 1.
   - Click **Create** and copy the **Client ID** (`....apps.googleusercontent.com`). *(No Client Secret is needed.)*

### 3. Sign In & Create Your Dedicated Sheet
1. Open the add-on popup → **Private Sync** tab.
2. Paste your **Client ID** and click **Sign In with Google**.
3. Click **Create Dedicated Sheet** — the add-on creates a brand-new private Google Sheet (`GameChanger Pitch & Play Log`) with 6 formatted tabs (`Sheet_Dashboard`, `Games`, `Plate_Appearances`, `Pitches`, `Pitcher_Summary`, `Batter_Summary`), KPI formulas, and a native Google Sheets chart, and gives you a direct **Open ↗** link.

### 4. Capture Games on GameChanger & Open the Dashboard
1. Sign into [`web.gc.com`](https://web.gc.com) in Firefox, open a game, and click its **Plays** tab.
2. Click the floating **⚾ Capture Plays** pill or **Capture Current Game** in the popup.
3. Click **Dashboard ↗** in the popup to analyze captured games or pull live data privately from your Google Sheet.

---

## Running Automated Tests

```bash
node --test tests/parser.test.js
```
