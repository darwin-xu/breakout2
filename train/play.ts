import { chromium, Page } from "playwright";
import { createServer, ViteDevServer } from "vite";
import fs from "node:fs";
import path from "node:path";
import type { GameSnapshot } from "../src/game";

type Action = -1 | 0 | 1;
interface Model {
    q: Record<string, [number, number, number]>;
    epsilon: number;
    episodes: number;
}

const MODEL_PATH = resolveModelPath();
const PORT = 4173;
const ACTIONS: Action[] = [-1, 0, 1];

async function main(): Promise<void> {
    const model = loadModel();
    const server = await startDevServer();

    const browser = await chromium.launch({ headless: false, args: ["--use-gl=swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 800, height: 640 } });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForSelector("#game-canvas");

    await startAI(page, model);

    await browser.close();
    await server.close();
}

async function startAI(page: Page, model: Model): Promise<void> {
    const maxScore = await page.evaluate(({ model: m, actions }) => {
        const g: { __name?: (v: unknown) => unknown } = globalThis as unknown as { __name?: (v: unknown) => unknown };
        if (!g.__name) {
            g.__name = (target: unknown) => target; // guard for esbuild/tsx helpers when serialized
        }

        const api = window.breakoutAPI;
        if (!api) {
            throw new Error("breakoutAPI missing");
        }
        const game = api;
        const canvas = document.getElementById("game-canvas") as HTMLCanvasElement;
        const width = canvas.width;
        const height = canvas.height;

        game.reset();
        game.start();

        const ACTIONS: Action[] = actions;

        function bin(value: number, buckets: number): number {
            const clamped = Math.max(0, Math.min(0.9999, value));
            return Math.floor(clamped * buckets);
        }
        function velBin(v: number): number {
            const abs = Math.abs(v);
            if (abs < 30) {
                return 0;
            }
            return v > 0 ? 1 : 2; // 1 = positive, 2 = negative
        }
        function encodeState(state: GameSnapshot): string {
            const bx = bin(state.ball.x / width, 12);
            const by = bin(state.ball.y / height, 12);
            const vx = velBin(state.ball.vx);
            const vy = velBin(state.ball.vy);
            const px = bin(state.paddle.x / width, 12);
            const bricksAlive = state.bricks.filter(b => b.alive).length;
            const bricksRatio = bricksAlive / Math.max(1, state.bricks.length);
            const br = bin(bricksRatio, 6);
            const lives = Math.max(0, Math.min(3, state.lives));
            return [bx, by, vx, vy, px, br, lives].join("|");
        }
        function getQ(key: string): [number, number, number] {
            return m.q[key] ?? [0, 0, 0];
        }
        function chooseAction(state: GameSnapshot): Action {
            const key = encodeState(state);
            const q = getQ(key);
            const allEqual = q[0] === q[1] && q[1] === q[2];
            if (allEqual) {
                // If policy is flat/untrained for this state, just chase the ball.
                if (state.ball.x < state.paddle.x - 4) return ACTIONS[0];
                if (state.ball.x > state.paddle.x + 4) return ACTIONS[2];
                return ACTIONS[1];
            }
            let best = 0;
            for (let i = 1; i < q.length; i++) {
                if (q[i] > q[best]) {
                    best = i;
                }
            }
            return ACTIONS[best];
        }

        let bestScore = 0;

        return new Promise<number>(resolve => {
            let lastLives = game.getState().lives;
            let waitUntil = 0;
            let done = false;
            const paddleLerp = 0.1; // smooth paddle movement

            function step(): void {
                if (done) {
                    return;
                }
                const state = game.getState();

                if (!state.running) {
                    if (performance.now() >= waitUntil) {
                        game.start();
                    }
                }

                const action = chooseAction(state);
                const target = state.paddle.x + action * 0.12 * width;
                const desired = Math.max(0, Math.min(1, target / width));
                const current = state.paddle.x / width;
                const nx = current + (desired - current) * paddleLerp;
                game.setPaddleNormalized(nx);

                game.step(16); // advance ~1 frame worth of ms

                const next = game.getState();
                if (next.lives < lastLives) {
                    waitUntil = performance.now() + 800; // pause before next serve
                }
                lastLives = next.lives;

                const bricksAlive = next.bricks.filter(b => b.alive).length;
                if (next.score > bestScore) {
                    bestScore = next.score;
                }

                if (next.lives <= 0 || bricksAlive === 0) {
                    done = true;
                    resolve(bestScore);
                    return;
                }

                requestAnimationFrame(step);
            }

            requestAnimationFrame(step);
        });
    }, { model, actions: ACTIONS });

    console.log(`AI finished one game. Max score: ${maxScore}`);
}

function loadModel(): Model {
    try {
        const raw = fs.readFileSync(MODEL_PATH, "utf8");
        const parsed = JSON.parse(raw) as Model;
        if (!parsed.q) {
            throw new Error("Invalid model format");
        }
        return parsed;
    } catch (err) {
        console.error("Model not found or invalid. Train first with npm run train.");
        process.exit(1);
    }
}

function resolveModelPath(): string {
    const arg = process.argv[2];
    const envPath = process.env.MODEL_PATH;

    if (arg && !arg.includes("/") && !arg.includes("\\")) {
        const fileName = arg.endsWith(".json") ? arg : `${arg}.json`;
        return path.resolve(process.cwd(), "train", fileName);
    }

    const chosen = arg || envPath || path.resolve(process.cwd(), "train", "model.json");
    return path.isAbsolute(chosen) ? chosen : path.resolve(process.cwd(), chosen);
}

async function startDevServer(): Promise<ViteDevServer> {
    const server = await createServer({
        configFile: path.resolve(process.cwd(), "vite.config.ts"),
        server: {
            port: PORT,
            host: "127.0.0.1",
            open: false
        }
    });
    await server.listen();
    return server;
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
