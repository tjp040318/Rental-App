# Putting HaiRent online

The app is one small Node server with no packages to install, so it runs on almost
any host. This is for a **demo** copy: it uses the sample data and keeps every change
in memory, so it starts fresh each time the host restarts it.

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

The server refuses to start on a public address without `DEMO_PASSWORD`, so an open
copy can't go up by accident. `/healthz` answers "ok" without the password so the host
can check it's running.

## Before real customers

This setup is for showing the product. Real use needs: real sign-in instead of
"View as", a database that lasts (Postgres), the connectors pointed at real accounts,
the payment, screening, e-signature and texting partners, backups, and a lawyer's review
of the North Carolina rules.
