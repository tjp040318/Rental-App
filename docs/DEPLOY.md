# Putting HaiRent online

The app is one small Node server with no packages to install, so it runs on almost
any host. This is for a **demo** copy: it uses the sample data and saves every change in
`data/hairent.db` (set `HAIRENT_DATA` to another path, or `memory` to keep nothing). The
first start moves the sample's dates to the current month; Setup → Demo guide → Reset the
demo starts over with this month's dates.

On Render, a service's own files are wiped when it redeploys or restarts, so the demo goes
back to the start then. That's fine for showing it. To keep changes across deploys, add a
persistent disk to the service (a paid add-on) and point `HAIRENT_DATA` at a file on it.

## What you need first

- An account with a host. Render (render.com) is the easiest because this repository
  already has a `render.yaml`. Fly.io, Railway or any server that runs Docker also work.
  The free plans are enough for a demo, though a free Render service sleeps when nobody
  visits and takes about a minute to wake.
- A password for the demo. Anyone with the link and the password can switch to any role,
  so share it only with people you'd show the product to.

## Render, step by step

1. Sign in to Render and connect your GitHub account.
2. Choose **New**, then **Blueprint**, and pick the `Rental-App` repository.
3. When it asks for `DEMO_PASSWORD`, type the password you want.
4. Wait for the first build (a few minutes). Render shows the address, something like
   `https://hairent-demo.onrender.com`.
5. Open it. Your browser asks for a user name and password: any user name works, the
   password is the one from step 3.

Every push to `main` rebuilds it.

## Anywhere else (Docker)

```
docker build -t hairent .
docker run -p 3000:3000 -e DEMO_PASSWORD=pick-one hairent
```

## Settings

| Setting | What it does | Default |
|---------|--------------|---------|
| `PORT` | The port to listen on. Most hosts set this for you. | 3000 |
| `HOST` | The address to listen on. `0.0.0.0` makes it reachable from outside. | 127.0.0.1 (your computer only) |
| `DEMO_PASSWORD` | Turns on the password prompt for every page. | Off |
| `ALLOW_OPEN` | Set to `1` to start on a public address with no password. Not recommended. | Off |
| `HAIRENT_DEMO` | `off` hides the sample sign-in buttons, turns off "View as" and stops staff opening residents' pages. | On |
| `ACCOUNT_PASSWORD` | Needed when `HAIRENT_DEMO=off`: the password for the accounts (12 characters or more). | |
| `ANTHROPIC_API_KEY` | Turns on AI help (repair estimates first). A pay-per-use key, billed per request. Keep it in the host's secret settings, never in the code. | Off |
| `AI_MODEL` | Which model to use. Required with the key; there's no built-in default, so you choose (and pay for) it on purpose. | |
| `AI_PROVIDER` | `none` turns AI off even with a key set. | `anthropic` when a key is set |
| `AI_TIMEOUT_MS` | How long to wait for an AI answer before going on without it. | 30000 |
| `COOKIE_SECURE` | `1` marks the sign-in cookie for https only. It's also set when the host says the visit came over https. | Off |

Every page also needs a sign-in. In demo mode the sign-in page lists sample accounts
with the password `demo`, so the server refuses to start on a public address in demo
mode without `DEMO_PASSWORD`; an open copy can't go up by accident. `/healthz` answers "ok" without the password so the host
can check it's running.

## Before real customers

This setup is for showing the product. Real use needs: Google or Microsoft sign-in,
password reset and two-step codes, a staff invite screen, a database that lasts (Postgres), the connectors pointed at real accounts,
the payment, screening, e-signature and texting partners, backups, and a lawyer's review
of the North Carolina rules.
