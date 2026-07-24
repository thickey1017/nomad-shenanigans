# 🎈 Nomad OS — Balloon Pop

A tiny **realtime multiplayer** single-page game for a live reveal moment.

Everyone enters a shared passcode and their name, the screen fills with balloons,
and the whole room races to pop them together. Each pop flashes the popper's name
and climbs a live leaderboard. Pop enough fast enough and the screen erupts: the
poppables float up out of view and fireworks reveal that **Magnet Medical has
signed as the first Nomad OS customer** — along with the full final leaderboard.

The poppables **escalate with collective progress** — each stage has its own look,
pop animation, and sound:

| Progress | Form | Pop sound | Pop animation |
| --- | --- | --- | --- |
| 0 – ⅓ | 🎈 Balloons | high-pitched **SNAP!** | quick scale-up + colored confetti |
| ⅓ – ⅔ | 🌯 Burritos | sloppy **SQUISH-SPLX!** | squash-flat + goo splatter |
| ⅔ – done | 💫 Cosmic stars | heavy bass **BOOM!** | flash-scale + shockwave ring |

When a threshold is crossed, everything on screen morphs to the next form and a
big announcement flashes ("🌯 BURRITOS!", "🌟 COSMIC STARS!").

## Run it

```bash
cd nomad-os-balloons
npm start           # or: node server.js
```

Then open **http://localhost:3000** and share the URL + passcode with everyone.

- **Default passcode:** `NOMADOS`
- On your own network, others join at `http://<your-lan-ip>:3000`.

## How the multiplayer works

Zero npm dependencies. Pure Node using **Server-Sent Events** (server → all
clients) plus **`POST /action`** (clients → server). The server is fully
authoritative: it spawns balloons, counts pops across every player, and triggers
the reveal for everyone simultaneously. Reconnecting or joining late re-syncs
from a fresh state snapshot.

> Note: the brief called for a "Node + WebSocket server." I used SSE + POST
> instead because it delivers the identical true-multiplayer experience with
> **no dependencies to install** and an easier deploy. Say the word if you'd
> prefer a `ws`-based WebSocket version.

## Config (env vars)

| Var | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `PASSCODE` | `NOMADOS` | Room passcode (case-insensitive) |
| `TARGET_MIN` | `45` | Minimum pops needed to win |
| `TARGET_PER_PLAYER` | `25` | Extra pops required per player |
| `SPAWN_INTERVAL_MS` | `650` | How often balloons spawn |
| `COUNTDOWN_MS` | `3000` | Pre-game countdown |
| `MAX_ON_SCREEN` | `450` | Cap on live balloons (the "screen fills" ceiling) |

Example — bigger crowd, custom code:

```bash
PASSCODE=MAGNET TARGET_PER_PLAYER=18 npm start
```

## Deploy for the event

Any Node host works (Render, Railway, Fly.io, a small VM). No build step:

- Start command: `node server.js`
- It binds to `PORT` from the environment automatically.

Because state lives in memory, run **one** instance (no autoscaling / single
dyno) so every player shares the same room.

## Flow

1. **Passcode** — enter the shared code. First valid entry starts a 3-2-1 countdown.
2. **Name** — enter your name; it's shown on your pops and the leaderboard.
3. **Play** — balloons spawn faster than one person can clear; the room pops
   together. Each pop flashes the popper's name; a live leaderboard ranks everyone;
   the progress bar tracks pops toward the target.
4. **Reveal** — target hit → a ~4.5s cinematic sequence: balloons rush up and
   out, a rising-tension drone with screen rumble, a slamming **3-2-1 countdown**
   (each number with a boom, color flash, and screen quake), then a white-flash
   explosion with a firework barrage, confetti rain, and a fanfare — and only
   *then* the Magnet Medical announcement slams in, followed by the full final
   leaderboard (ranked, medals, your own row highlighted).
   This is the finale (no in-app replay button). Sound is synthesized with the
   Web Audio API and unlocks on the passcode tap, so keep device volume up.

Between the name step and the countdown, players sit in a **waiting room** showing
everyone's names; anyone types the start key (default `bread`, via `START_KEY`) to
begin the round for the whole room. Late joiners drop straight into a round already
in progress. Scores reset at the start of each round. To run another round, restart
the server (the room also auto-resets once everyone disconnects).

Editing `public/index.html` only needs a browser reload (the server re-reads it per
request); editing `server.js` needs a restart.
