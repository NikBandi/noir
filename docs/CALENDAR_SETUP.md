# Connecting Google Calendar and Outlook to Noir

Noir talks to Google and Microsoft directly from your PC. There is no Noir server, so each person
registers their own (free) OAuth app once and pastes its ID into **Settings → Accounts**. This
takes about 10 minutes per provider.

What Noir asks for:

| Provider | Scopes | What it allows |
|---|---|---|
| Google | `openid`, `email`, `https://www.googleapis.com/auth/calendar` | Your email address, and reading and writing your calendars |
| Microsoft | `offline_access`, `User.Read`, `Calendars.ReadWrite` | Staying signed in, your name and email, and reading and writing your calendars |

Sign-in happens in your normal browser (PKCE + a one-time `http://127.0.0.1` / `http://localhost`
redirect). Refresh tokens and the Google client secret are kept in **Windows Credential Manager**
(entries named `Noir Calendar Sync`). They never reach Noir's web view, and Noir never writes them
to files or logs.

---

## Google Calendar

The console's names changed in 2025: the old "OAuth consent screen" page is now **Google Auth
Platform** (Branding, Audience, Clients, Data access).

1. **Create a project.** Open <https://console.cloud.google.com/projectcreate>, name it `Noir`
   (no organization needed) and click **Create**. Make sure the new project is selected in the
   project menu at the top.
2. **Enable the Google Calendar API.** Open
   <https://console.cloud.google.com/apis/library/calendar-json.googleapis.com> and click **Enable**.
3. **Set up the consent screen.** Open <https://console.cloud.google.com/auth/overview> and click
   **Get started**:
   - App information: app name `Noir`, user support email: your address.
   - Audience: **External**.
   - Contact information: your address.
   - Accept the Google API Services User Data Policy, then click **Create**.
4. **Add yourself as a test user.** Open **Audience** (<https://console.cloud.google.com/auth/audience>)
   → **Test users** → **Add users**. Enter every Google address you'll connect to Noir, then **Save**.
   While the app is in *Testing*, only these addresses can sign in.
5. *(Optional)* **Declare the scope.** Under **Data access** → **Add or remove scopes**, add
   `.../auth/calendar` and save. Test users can sign in without this step, but it keeps the consent
   screen tidy.
6. **Create the client.** Open **Clients** (<https://console.cloud.google.com/auth/clients>) →
   **Create client**:
   - Application type: **Desktop app**
   - Name: `Noir desktop`
   - Click **Create**.
7. **Copy the Client ID and Client secret.** Click **Download JSON** too: Google now shows a new
   client secret in full only once. A desktop app's "secret" isn't really secret (Google says so
   itself), but Noir still stores it in Credential Manager instead of a file.
8. In Noir, open **Settings → Accounts → Google Calendar**, paste both values and click **Connect**.
9. Your browser opens. Choose your account. Google warns **"Google hasn't verified this app"**:
   click **Continue**. **Tick the "See, edit, share, and permanently delete all the calendars…"
   box** (Google may leave it unticked), then click **Continue**. When the tab says *You're
   connected*, close it. Noir comes back to the front and starts the first sync.

### The 7-day limit (Testing mode)

While the app's publishing status is **Testing**, Google expires refresh tokens after **7 days**.
Noir will then show *Reconnect needed* (calendar header) and a **Reconnect** button in Settings.
Click it, sign in again, and everything carries on. Nothing is lost.

To get rid of the weekly sign-in, publish the app: **Audience** → **Publish app** → confirm
(status becomes **In production**). You don't need to submit it for Google's verification for
personal use. Unverified production apps keep showing the "unverified app" screen when you
connect and are limited to 100 users, but their refresh tokens don't expire after 7 days. (Tokens
can still be revoked if you change your Google password or remove Noir's access at
<https://myaccount.google.com/permissions>.)

---

## Microsoft Outlook (Microsoft Entra)

Works for Outlook.com / Hotmail / Live accounts and for work or school Microsoft 365 accounts.

1. **Open App registrations.** Go to
   <https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade>
   (Microsoft Entra admin center → **Identity** → **Applications** → **App registrations**) and
   sign in.
   - *Personal account and Entra says you have no access or no directory?* Sign up for a free Azure
     account (<https://azure.microsoft.com/free>) with the same Microsoft account. That creates a
     directory you can register apps in. You don't need a paid subscription for this.
2. Click **New registration**:
   - **Name:** `Noir`
   - **Supported account types:** **Accounts in any organizational directory (Any Microsoft Entra
     ID tenant – Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)**
   - **Redirect URI:** platform **Public client/native (mobile & desktop)**, value
     `http://localhost`
     (On the **Authentication** page this platform is listed as **Mobile and desktop
     applications**. If you skip it here, add it there: **Add a platform → Mobile and desktop
     applications → Custom redirect URI `http://localhost`**.)
   - Click **Register**.
3. **Allow public client flows.** Open **Authentication** (or **Authentication (Preview)** →
   **Settings**), set **Allow public client flows** to **Yes**, and click **Save**.
   Noir is a public client: it uses no client secret, so don't create one.
4. **API permissions.** Open **API permissions** → **Add a permission** → **Microsoft Graph** →
   **Delegated permissions**, and add:
   - `Calendars.ReadWrite`
   - `User.Read` (usually already there)
   - `offline_access`
   
   Click **Add permissions**. Personal accounts don't need admin consent. For a work or school
   account, your organization's admin may have to click **Grant admin consent** (or approve the app
   when you first sign in).
5. **Copy the Application (client) ID** from **Overview**.
6. In Noir, open **Settings → Accounts → Outlook**, paste the ID and click **Connect**. Sign in in
   the browser and accept the permissions. When the tab says *You're connected*, close it.

Entra accepts any port on a `http://localhost` redirect for this platform, which is why Noir can
use a random free port each time.

---

## How sync behaves

- **When:** every 5 minutes, whenever the Noir window gets focus (at most once a minute), and from
  **Sync now** in the calendar header ("Synced 2m ago").
- **What:** every visible calendar of each connected account. The first sync loads events from 60
  days back to a year ahead. After that only changes are fetched (Google `syncToken`, Microsoft
  Graph `calendarView/delta`). Once a month the window moves forward with a full refresh.
- **Edits in Noir** to Google or Outlook events are saved locally at once and sent in the
  background. Only the fields you changed are sent. If you're offline, they wait in a queue and
  retry with backoff (15 s doubling up to 30 min).
- **New events:** pick the calendar in the event editor (Noir, or any calendar you can write to).
  The default is set under **Settings → Accounts → New events go to**.
- **Conflicts:** if the event changed at the provider since Noir last saw it (etag), the
  provider's version wins and Noir shows a notice.
- **Read-only calendars** (holidays, calendars shared with you without edit rights) are shown but
  can't be dragged, edited or deleted.
- **Hiding** a calendar in the calendar side panel hides its events everywhere in Noir and pauses
  pulling it.
- **Disconnect** removes the account's calendars and events from Noir only; nothing is deleted at
  Google or Microsoft. For Google, Noir also revokes its access.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Error 403: access_denied`, "has not completed the Google verification process" | Add your address under **Audience → Test users** (step 4). |
| "Calendar access wasn't granted" | Connect again and tick the calendar permission box on Google's consent screen. |
| `redirect_uri_mismatch` (Google) | The client must be type **Desktop app**, not Web application. |
| `AADSTS50011` redirect URI mismatch (Microsoft) | Add `http://localhost` under **Mobile and desktop applications** (step 2). |
| `AADSTS7000218` "client_assertion or client_secret" required | Set **Allow public client flows** to **Yes** (step 3). |
| `AADSTS50020` / "account doesn't exist in tenant" | Supported account types must include **personal Microsoft accounts** (step 2). Change it under **Authentication** → **Supported accounts**. |
| "Reconnect needed" every week | Google app is in Testing: publish it (see *The 7-day limit*). |
| Browser didn't open or you closed the tab | Click **Cancel** next to *Waiting for the browser…* and connect again. |
