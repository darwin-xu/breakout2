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
