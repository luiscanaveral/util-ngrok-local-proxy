# troca-local-proxy

Local dev proxy using ngrok for Troca services.

## Tunnels

| Tunnel | Port | Service |
|---|---|---|
| `troca-app` | 3000 | Next.js app |
| `troca-supabase` | 54321 | Supabase API (Kong) |
| `troca-glitchtip` | 8000 | GlitchTip error tracking |

## Commands

```sh
node start.mjs start     # Start ngrok tunnels + update configs
node start.mjs restart   # Kill ports, start dev server + ngrok
node start.mjs urls      # Show current tunnel URLs
node start.mjs usage     # Show tunnel connection & request metrics
```
