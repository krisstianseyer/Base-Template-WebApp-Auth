# Ports

Base port 16000 (registered in ~/.agents/ports-registry.md).

| Port | Service |
| ---- | ------- |
| 16000 | Client (Vite dev server) |
| 16010 | API server (`PORT`) |
| 16020 | Postgres (bound to 127.0.0.1) |
| 16030 | Mailpit SMTP (bound to 127.0.0.1) |
| 16040 | Mailpit HTTP UI (bound to 127.0.0.1) |
| 16050 | Optional local Caddy edge (`--profile edge`) |
| 16500 | Admin client (Vite dev server) |

Vite is pinned with `strictPort`, so a busy port fails loudly instead of drifting.

The edge profile exposes `http://app.localhost:16050` and
`http://admin.localhost:16050`, mirroring the deployed same-origin routing
(`/api` and `/r` to the API; `/admin/api` to the API on the admin host).
