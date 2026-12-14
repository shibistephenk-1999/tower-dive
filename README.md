# Tower Dive

A silly 3D browser game: jump off a huge tower and glide into the swimming pool far below. No parachute.

Controls: Space = jump, W = dive, S = flare, A/D = steer, R = restart.

Built with Three.js (loaded from a CDN). Multiplayer uses a small Node server (`server.js`) with WebSockets (`ws`).

## Run locally

```
npm install
npm start
```

Open http://localhost:3000 (set `PORT` to change). Open it in several tabs to see other players. Health check: `/healthz`.

## Enabling multiplayer in the page

`index.html` must load the client script (after the game script that defines `window.towerDive`):

```html
<script type="module" src="multiplayer.js"></script>
```

The game exposes `window.towerDive` with `getState()`, `setRemotePlayers(list)` and `onFinish`. Without the server the game still works solo.

## Deploy on Render

1. Push this repo to GitHub.
2. In Render choose New > Web Service (or New > Blueprint, which reads `render.yaml`) and select the repo.
3. Runtime Node, build command `npm install`, start command `npm start`, health check path `/healthz`, plan Free.

Render provides `PORT`; WebSockets work on the same port over wss. Free instances sleep when idle, and the leaderboard is in memory (resets on restart).
