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

const MODEL_PATH = path.resolve(process.cwd(), "train", "model.json");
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

    console.log("AI playback running. Close the browser or press Ctrl+C to stop.");

    // Keep process alive until browser closes.
    await browser.contexts()[0].pages()[0].waitForEvent("close");
    await browser.close();
    await server.close();
}

async function startAI(page: Page, model: Model): Promise<void> {
    await page.evaluate(({ model: m, actions }) => {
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
            let best = 0;
            for (let i = 1; i < q.length; i++) {
                if (q[i] > q[best]) {
                    best = i;
                }
            }
            return ACTIONS[best];
        }

        function tick(): void {
            const state = game.getState();
            if (!state.running) {
                game.start();
            }
            const action = chooseAction(state);
            const target = state.paddle.x + action * 0.12 * width;
            const nx = Math.max(0, Math.min(1, target / width));
            game.setPaddleNormalized(nx);
            requestAnimationFrame(tick);
        }

        requestAnimationFrame(tick);
    }, { model, actions: ACTIONS });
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
