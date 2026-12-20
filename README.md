# Emberfall

An original medieval browser strategy game. Google sign-in required; one admin (you) controls everything.
No npm packages needed, just Node 18+.

## 1. Get a Google Client ID
1. Go to https://console.cloud.google.com/apis/credentials
2. Create credentials, then OAuth client ID, then type "Web application".
3. Under "Authorized JavaScript origins" add your site URL (e.g. `https://yourdomain.com`, and `http://localhost:3000` for testing).
4. Copy the Client ID.

## 2. Run
```
GOOGLE_CLIENT_ID="xxxx.apps.googleusercontent.com" ADMIN_EMAIL="you@gmail.com" node server.js
```
Open http://localhost:3000 and sign in with the Google account matching ADMIN_EMAIL.
That account always has the Admin tab.

## Admin powers
- Grant or remove resources, set building levels
- Ban or unban players, reset villages
- Promote or demote other admins
- Change world speed (affects production and build times)

## Deploying
Use any Node host (Render, Railway, a VPS). Set the env vars above plus `NODE_ENV=production`
(secure cookies; needs HTTPS). Data is saved in `data.json` next to the server, so use a persistent disk.

`DEV_LOGIN=1` enables a Google-free login for local testing only. Never set it in production.
