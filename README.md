# Ult Macro Board

A Trello-style board for the Ult Macro devs. Static site on GitHub Pages + a Cloudflare Worker backend.

- Access code checked by the Worker (stored as a Worker secret), login remembered for 14 days
- Lists and cards, drag and drop, assignees, colored tags, due dates, checklists, comments
- Search and filter by assignee or tag, JSON export / import

## Deploy the Worker (once)

```powershell
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put ACCESS_CODE
```

`wrangler deploy` prints the Worker URL (expected: `https://ultmacroboard.jackappleteam.workers.dev`).
If yours differs, set it in `config.js` → `WORKER_URL`.
`secret put` asks for the team access code. To change the code later, run it again (everyone is signed out).

## Publish the site

Repo → Settings → Pages → Deploy from a branch → `main` / `(root)`.
Site: `https://jackappleteam.github.io/ultmacroboard/`

## Notes

- Board data lives in a Cloudflare Durable Object (consistent, no lost edits). Changes appear within ~5 seconds.
- CORS only allows `https://jackappleteam.github.io` and `localhost:8000`; edit `ORIGINS` in `worker/worker.js` if you use another domain.
- Drag and drop is desktop-only; on touch devices open a card and use the List dropdown.
