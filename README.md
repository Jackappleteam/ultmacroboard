# Ult Macro Board

Trello-style board for the Ult Macro devs. Static site on GitHub Pages + Cloudflare Worker backend, Discord login.

- Log in with Discord (name + avatar are used everywhere); login lasts 14 days
- New accounts enter the team access code once to join; after that Discord login is enough
- Admins (`ADMIN_DISCORD_IDS` in `worker/wrangler.toml`) skip the code and can remove accounts under Team
- Lists, cards, drag and drop, assignees, tags, due dates, checklists, comments, filters

## One-time Discord setup

1. https://discord.com/developers/applications → New Application → OAuth2.
2. Add this redirect URL exactly: `https://ultmacroboard.jackappleteam.workers.dev/auth/discord/callback`
3. Copy the Client ID and Client Secret.

## Deploy the Worker

```powershell
cd worker
npx wrangler secret put DISCORD_CLIENT_ID
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put ACCESS_CODE
npx wrangler deploy
```

`ACCESS_CODE` is the team join code. Changing it only affects people who haven't joined yet.

## Site

Repo → Settings → Pages → `main` / `(root)` → https://jackappleteam.github.io/ultmacroboard/

## Link preview

Pasting the site link in Discord shows a component embed (container, image and link buttons). It is an inline
`<script id="discord:component-embed" type="application/json">` block in the `<head>` of `index.html` (max 3000 bytes,
link buttons only), with Open Graph tags as the fallback.

Discord caches previews for about 30 minutes; re-share the link with `?v=2` to refresh. Check it at https://discord.com/developers/embeds
