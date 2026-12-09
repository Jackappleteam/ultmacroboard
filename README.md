# Ult Macro Board

Trello-style board for the Ult Macro devs. Static site on GitHub Pages + Cloudflare Worker backend, Discord login.

- Anyone can view the board (read-only, no login needed)
- Team members sign in with Discord (name + avatar are used everywhere) to edit; login lasts 14 days
- Admins (`ADMIN_DISCORD_IDS` in `worker/wrangler.toml`) add allowed Discord IDs under Team, and can remove accounts.
  Anyone on the allowed list joins automatically the first time they sign in. Existing members keep their access.
- Images on cards (upload, paste or drop; resized in the browser, stored in the Worker's Durable Object, shown as a card cover and a gallery with a lightbox)
- Activity log (team members only): every create, edit, move and delete is recorded by the Worker (newest 5,000 kept) with filters for person, action, area, time and text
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
npx wrangler deploy
```

The old `ACCESS_CODE` secret is no longer used; you can delete it with `npx wrangler secret delete ACCESS_CODE`.

## Site

Repo → Settings → Pages → `main` / `(root)` → https://jackappleteam.github.io/ultmacroboard/

## Link preview

Pasting the site link in Discord shows a component embed (container, image and link buttons). It is an inline
`<script id="discord:component-embed" type="application/json">` block in the `<head>` of `index.html` (max 3000 bytes,
link buttons only), with Open Graph tags as the fallback.

Discord caches previews for about 30 minutes; re-share the link with `?v=2` to refresh. Check it at https://discord.com/developers/embeds
