# Tower Dive

Jump off an 800 m brutalist tower with no parachute, glide through the storm, and hit a floodlit pool 900 m out. Land in the pool to survive; flare under 60 km/h for a clean entry and a better rating. Three AI rivals (VANTA, KESTREL, GHOST) dive with you. Multiplayer: every diver online sees everyone else in the air, with a shared leaderboard.

## ▶ Play now

**[https://tower-dive.onrender.com](https://tower-dive.onrender.com)**

> Hosted on Render's free plan: if nobody has played for a while, the first load can take up to a minute while the server wakes up.

## Controls

| Key | Action |
| --- | --- |
| Space | Jump / redeploy |
| W | Tap: push forward faster. Hold: tip steeper. Hold 5+ s: straight down (90°) |
| S | Flare (bleeds speed; hold too long and you stall) |
| A / D | Carve left / right |
| R | Reset |
| B | Toggle the 3 AI rivals (on title screen) |

Phones get on-screen buttons.

## After landing

You stay in the pool and watch the others come in: **1** wave, **2** dance, **3** laugh, **4** flex, **C** watch a rival, **Enter** results. Results appear automatically once everyone has landed.

## Multiplayer rooms

Use the panel at the top right:

1. **Create room** gives you a 4-character code and an invite link.
2. Friends **Join** with the code, or by opening the link.
3. Everyone clicks **Ready up**. When all are ready, the host clicks **Start round**.
4. A 3-2-1 countdown runs and everyone jumps together with the same wind.
5. Results show when the last diver lands. Ready up again for the next round.

Players who aren't in a room share an "open sky" and see each other.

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
