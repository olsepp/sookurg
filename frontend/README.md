# Sookurg frontend

SvelteKit chat UI with an OpenLayers map panel and a chat history sidebar. See the
[root README](../README.md) for running the whole app and [CLAUDE.md](../CLAUDE.md) for how it
is built.

## Developing

```sh
npm install
npm run dev        # http://localhost:5173
```

The dev server forwards `/api` to the backend at `BACKEND_URL` (default
`http://localhost:8000`), so the browser talks to one origin.

## Testing on a phone (HTTPS)

The location features ("Kus ma olen?", GPS measuring) need a secure context, and `localhost` on
a phone is the phone. With `DEV_HTTPS=1` the dev server uses a self-signed certificate and
listens on every network interface:

```sh
DEV_HTTPS=1 npm run dev                      # bash
$env:DEV_HTTPS = '1'; npm run dev            # PowerShell
```

Vite prints the `Network:` addresses. On a phone in the same network, open
`https://<computer's LAN address>:5173` and accept the certificate warning once (the
certificate is self-signed, so the browser can't verify it). The backend stays on
`localhost:8000`; only the dev server needs to be reachable. If the phone can't connect, allow
Node.js through the computer's firewall for private networks.

Login works over it: the proxy keeps the browser's `Host` and sends `X-Forwarded-Proto`, so the
backend's origin check sees the same origin as the browser.

The map has its own layout on a phone (narrower than 64rem: the bar at the bottom, "Kihid"). It
also shows in a narrow desktop window, but check dragging, pinching, swiping the bar and GPS on a
phone: a mouse and a faked location don't show everything. The checklist is in
[specs/16-tasks.md](../specs/16-tasks.md), T10.

## Checks

```sh
npm run check      # svelte-check / types
npm run lint       # prettier --check + eslint
npm test           # vitest: node tests (*.spec.ts) and browser tests (*.svelte.spec.ts)
```
