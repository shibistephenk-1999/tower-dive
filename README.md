# Tower Dive

Jump off an 800 m brutalist tower with no parachute, glide through the storm, and hit a floodlit pool 900 m out. Enter the water under 60 km/h vertical or it is concrete. Multiplayer: every diver online sees everyone else in the air, with a shared leaderboard.

## Controls

| Key | Action |
| --- | --- |
| Space | Jump / redeploy |
| W | Push forward (faster, steeper) |
| S | Flare (bleeds speed; hold too long and you stall) |
| A / D | Carve left / right |
| R | Reset |

Phones get on-screen buttons.

## Play locally

Needs Node 18 or newer. There is nothing to install.

```
node server.js
```

Open http://localhost:3000. Open a second tab to see multiplayer.

## Deploy on Render (free)

1. Push this folder to GitHub:
   ```
   git init && git add . && git commit -m "Tower Dive" && gh repo create tower-dive --public --source=. --push
   ```
2. One-click deploy: https://render.com/deploy?repo=https://github.com/shibistephenk-1999/tower-dive

Render reads `render.yaml` (Node, free plan, `node server.js`, health check `/healthz`).

## Files

- `index.html`: the game (Three.js from CDN)
- `multiplayer.js`: browser multiplayer client and leaderboard
- `server.js`: zero-dependency HTTP + WebSocket server
- `render.yaml`: Render blueprint
