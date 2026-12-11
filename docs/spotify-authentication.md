# Spotify connection recovery (v1.3.0)

Reported by Pratham Solanki (@schrodingercats-sudo), 2026-12-10 IST; source analysis assisted by ChatGPT (GPT-6.2).

The original connection waits for a Spotify session or window closure. Google explicitly disallows OAuth in developer-controlled embedded user agents. A successfully rendered rejection can leave the original connection waiting. This change blocks Google's embedded authorization navigation, explains alternatives, adds cancel and a five-minute interactive deadline, cleans up windows/listeners/temporary storage, and checks the initiating ByTune owner before saving a verified session. Existing network request timeouts apply during session verification; the interactive timer does not cover verification or Electron storage operations. Direct Spotify sign-in and public playlist/file imports are retained; their live behavior remains to be tested. Existing connected sessions are not deliberately removed on failed reconnect.

## Why not switch directly to OAuth?

ByTune currently reads unofficial web-player data, not official Spotify OAuth tokens. Opening the system browser cannot return the session expected by the existing integration. A supported migration requires a Spotify client registration, Authorization Code + S256 PKCE, state validation, registered loopback redirect, per-owner secure token storage, minimal scopes, and replacement of the data-reading layer. ByTune's own Google Drive flow in electron/google-auth.ts is a useful architecture reference. The Spotify Personal tier introduced in December 2026 is limited and requires a Premium app owner; public deployment requires eligible access and compliance with Spotify policy, including restrictions on cross-service integrations and data transfers. Do not assume feature parity or approval. A compliant import-only path may be preferable.

References:
- https://developers.google.com/identity/protocols/oauth2/policies
- https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow
- https://developer.spotify.com/personal/blog/2026-12-08-updates-to-spotify-for-developers
- https://developer.spotify.com/business/documentation/web-api/concepts/access-tiers
- https://developer.spotify.com/policy (updated policy effective January 7, 2027 for existing developers)

## Manual validation

On Windows, macOS and Linux, try Google sign-in (actionable rejection and idle UI), direct Spotify sign-in if offered (successful account connection), cancellation, retry, closing the window, loss of network, account switch and reset, and public playlist/file import. The patch does not make Google login work or bypass the provider restriction. No real account login was performed during development.
