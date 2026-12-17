# Flappy Fly

A mobile-first Flappy Bird-style game starring a cute housefly. Tap to flap, dodge newspapers, swatters and kitchen pipes, collect honey, and chase your best score.

Vanilla HTML, CSS and JavaScript. No dependencies, no build step, no image or audio files: everything is drawn on a canvas and synthesized with WebAudio.

## Play

Tap anywhere, click, or press Space to flap. After a crash, tap again or press **Fly again** to restart. The game pauses when its tab loses focus.

| Thing | What it does |
| --- | --- |
| Obstacle pair | +1 when you pass through the gap |
| Honey drop | +1 score, and +1 to your saved honey total |
| Shield bubble | Saves you from one hit |
| Slow-time star | Slows the game for about 4 seconds |
| "Close!" | You shaved an edge. Just for style |

Every 10 points the game gets slightly faster and the gaps slightly tighter, up to a limit. The sky moves from day to sunset to night as you score.

Medals: Bronze 10+, Silver 20+, Gold 30+, Platinum 40+.

## Run locally

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>.

## Deploy to GitHub Pages

In the repository, go to **Settings → Pages**, choose **Deploy from a branch**, and pick `main` and `/ (root)`. All paths are relative, so it works from a project subfolder.

## Releasing a change

Raise both `?v=` numbers in `index.html` so phones fetch the new files. The version label in the corner reads its number from the `game.js` one.

## Files

- `index.html`: page structure, menus and versioned asset links
- `style.css`: HUD, menus and layout
- `game.js`: game loop, drawing, sound and input. Difficulty settings are in `TUNE` near the top
