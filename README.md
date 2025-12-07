# Breakout (TypeScript + Vite)

Arcade-style Breakout built with TypeScript and Vite. Mouse-first controls with keyboard fallback, arcade-like visuals, full-ball collision, paddle-angle bounce, and simple sound effects.

## Run

```sh
npm install
npm run dev
```

Build for static hosting:

```sh
npm run build
npm run preview
```

### Train (headless)

Uses Playwright to run the game in a headless Chromium page with `?headless=1`, driving it via the exposed `window.breakoutAPI` and updating a tiny Q-table after every episode.

```sh
npm run playwright:install   # one-time: download headless Chromium
npm run train                 # optional: npm run train path/to/custom-model.json
```

### Watch AI play (uses trained model)

```sh
npm run ai:play               # optional: npm run ai:play path/to/custom-model.json
```

This launches a visible Chromium window, loads `train/model.json`, and drives the paddle in real time using the learned Q-table. Train first if you have no model yet.

Artifacts:
- Training model is saved after each episode to `train/model.json` and loaded automatically on the next run.
- Adjust episode count, rewards, and discretization in `train/train.ts`.

## Controls
- Mouse: move paddle.
- Keyboard: Left/Right arrows or A/D to move; Space to launch or restart.

## Features
- Single-level brick wall with top/side/back margins and bottom gutter under the paddle.
- Bounce angles: center hits go straight up; edge hits deflect sharply.
- Full ball collision (circle vs rect) for walls, paddle, and bricks.
- Sounds on brick hits and when the ball drops.
- Stops on drop; press space or click to serve again. Automatically resets after clearing all bricks or losing all lives.
- Original-inspired art: black playfield, rainbow rows, white paddle/ball, pixel font HUD.

## Training Interface
An AI-controllable API is exposed on `window.breakoutAPI`:

```ts
interface BreakoutAPI {
    reset(): void;              // Rebuild bricks, reset score/lives, park ball on paddle
    start(): void;              // Serve ball (auto-resets if win/lose state)
    step(deltaMs: number): void;// Advance the simulation by delta milliseconds
    setPaddleNormalized(nx: number): void; // 0..1 -> left..right paddle placement
    getState(): GameSnapshot;   // Snapshot of ball/paddle/bricks/running/score/lives
}
```

`setPaddleNormalized` and `step` are enough for simple scripted agents; call `start` after `reset` to serve.
