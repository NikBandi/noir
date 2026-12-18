/**
 * Inline "How do I get these?" steps for Settings → Accounts. Keep in step with docs/CALENDAR_SETUP.md
 * (the app can't open repo files, so the essentials live here too). Links open in the system browser
 * through `oauth_open_link`, which only allows the hosts used below.
 */
export interface SetupStep { text: string; link?: { label: string; url: string }; code?: string }

export const GOOGLE_STEPS: SetupStep[] = [
  { text: "Open Google Cloud Console, pick the project menu at the top and choose New project. Name it \"Noir\" and create it.",
    link: { label: "Open Google Cloud Console", url: "https://console.cloud.google.com/projectcreate" } },
  { text: "With that project selected, open APIs & Services → Library, search for Google Calendar API and click Enable.",
    link: { label: "Google Calendar API", url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" } },
  { text: "Open Google Auth Platform and click Get started. App name: Noir. Pick your email as support email. Audience: External. Add your email as contact, accept the policy and click Create.",
    link: { label: "Google Auth Platform", url: "https://console.cloud.google.com/auth/overview" } },
  { text: "Go to Audience → Test users → Add users, add every Google address you'll connect, and save.",
    link: { label: "Audience", url: "https://console.cloud.google.com/auth/audience" } },
  { text: "Go to Clients → Create client. Application type: Desktop app. Name: Noir desktop. Click Create.",
    link: { label: "Clients", url: "https://console.cloud.google.com/auth/clients" } },
  { text: "Copy the Client ID and the Client secret into the fields above (download the JSON too: Google may show the secret only once). Then click Connect." },
  { text: "In the browser, Google warns that it hasn't verified the app: click Continue, tick the Google Calendar permission, and continue." },
  { text: "While the app is in Testing, Google expires the sign-in after 7 days and you'll be asked to reconnect. To stop that, open Audience and click Publish app (In production). You don't need Google's verification for personal use: you'll just keep seeing the \"unverified app\" screen when connecting." },
];

export const OUTLOOK_STEPS: SetupStep[] = [
  { text: "Open the Microsoft Entra admin center and sign in. (Personal Outlook.com account with no directory? Create a free Azure account with it first; that gives you one.)",
    link: { label: "Open Microsoft Entra", url: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" } },
  { text: "Go to App registrations → New registration. Name: Noir." },
  { text: "Supported account types: Accounts in any organizational directory and personal Microsoft accounts." },
  { text: "Redirect URI: choose the platform Public client/native (mobile & desktop) (called \"Mobile and desktop applications\" under Authentication) and enter:", code: "http://localhost" },
  { text: "Click Register. Then open Authentication, set Allow public client flows to Yes, and save." },
  { text: "Open API permissions → Add a permission → Microsoft Graph → Delegated permissions. Add Calendars.ReadWrite, User.Read and offline_access, then click Add permissions." },
  { text: "Open Overview, copy the Application (client) ID into the field above and click Connect. Outlook needs no secret." },
  { text: "Work or school account? Your organization may need an admin to approve the app before you can sign in." },
];
