# A Quest

A small daily riddle game. One quest unlocks each day, and the map reveals the way step by step.

## How it stays secret
- `quests.source.json` holds riddles, answers and the destination in plain text. It is **gitignored and must never be pushed**.
- `node tools/build.mjs` encrypts it into `quests.enc.json` (AES-GCM + PBKDF2). This is the only quest file that gets published.
- Each riddle can only be decrypted with the previous answer, and the final reveal only with the last answer. Reading the page source gives nothing away.
- Progress is saved in the browser (`localStorage`). On a new device she logs in again and re-enters past answers.

## Edit quests
1. Edit `quests.source.json`. Answers ignore case, accents, spaces and punctuation; list several spellings in `answers`.
2. `node tools/build.mjs`
3. Commit and push `quests.enc.json`.

Optional reward fields: `place` (label on the map), `message`, `fragment` (shown in "Clues collected"), `image` (URL), and for the last day `destination` and `details`.

## Test locally
```
python3 -m http.server 8000
open "http://localhost:8000/?today=2026-12-10"
```
`?today=` fakes the date, and **only works on localhost**. To reset progress, run `localStorage.clear()` in the browser console.

## Hosting
GitHub Pages: Settings → Pages → Deploy from branch `main` / root.
