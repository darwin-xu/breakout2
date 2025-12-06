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

interface StepOutcome {
    nextState: GameSnapshot;
    width: number;
    height: number;
}

const MODEL_PATH = path.resolve(process.cwd(), "train", "model.json");
const PORT = 4173;
const HEADLESS_URL = `http://127.0.0.1:${PORT}/?headless=1`;
const ACTIONS: Action[] = [-1, 0, 1];
const MAX_STEPS_PER_EPISODE = 2000;
const DT_MS = 16;
const ALPHA = 0.2;
const GAMMA = 0.98;

async function main(): Promise<void> {
    const model = loadModel();
    const server = await startDevServer();
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    await page.goto(HEADLESS_URL);
    await page.waitForSelector("#game-canvas");

    const episodes = 5; // adjust as needed
    for (let ep = 0; ep < episodes; ep++) {
        const stats = await runEpisode(page, model);
        saveModel(model);
        console.log(`Episode ${model.episodes} steps=${stats.steps} reward=${stats.reward.toFixed(2)} bricksCleared=${stats.bricksCleared}`);
    }

    await browser.close();
    await server.close();
}

async function runEpisode(page: Page, model: Model): Promise<{ steps: number; reward: number; bricksCleared: number }> {
    await page.evaluate(() => {
        const api = window.breakoutAPI;
        if (!api) {
            throw new Error("breakoutAPI missing");
        }
        api.reset();
        api.start();
    });

    let snapshot = await readState(page);
    let stateKey = encodeState(snapshot.nextState, snapshot.width, snapshot.height);
    let lastScore = snapshot.nextState.score;
    let lastLives = snapshot.nextState.lives;
    let totalReward = 0;
    let steps = 0;
    let cleared = 0;

    while (steps < MAX_STEPS_PER_EPISODE) {
        const actionIndex = chooseAction(model, stateKey);
        const action = ACTIONS[actionIndex];
        const outcome = await stepOnce(page, action);

        const scoreDelta = outcome.nextState.score - lastScore;
        const livesDelta = outcome.nextState.lives - lastLives;
        lastScore = outcome.nextState.score;
        lastLives = outcome.nextState.lives;

        const brickCount = outcome.nextState.bricks.filter(b => b.alive).length;
        const reward = scoreDelta * 1 - (livesDelta < 0 ? 50 : 0) - 0.01;
        totalReward += reward;

        const nextKey = encodeState(outcome.nextState, outcome.width, outcome.height);
        const done = brickCount === 0 || outcome.nextState.lives <= 0 || (!outcome.nextState.running && livesDelta < 0);
        const bestNext = Math.max(...getQ(model, nextKey));
        const qValues = getQ(model, stateKey);
        qValues[actionIndex] = (1 - ALPHA) * qValues[actionIndex] + ALPHA * (reward + (done ? 0 : GAMMA * bestNext));
        model.q[stateKey] = qValues;

        stateKey = nextKey;
        steps += 1;

        if (scoreDelta > 0) {
            cleared += scoreDelta / 10;
        }
        if (done) {
            break;
        }
    }

    model.epsilon = Math.max(0.05, model.epsilon * 0.995);
    model.episodes += 1;

    return { steps, reward: totalReward, bricksCleared: cleared };
}

async function stepOnce(page: Page, action: Action): Promise<StepOutcome> {
    return page.evaluate(({ actionValue, dt }: { actionValue: Action; dt: number }) => {
        const api = window.breakoutAPI;
        if (!api) {
            throw new Error("breakoutAPI missing");
        }
        const canvas = document.getElementById("game-canvas") as HTMLCanvasElement;
        const width = canvas.width;
        const height = canvas.height;
        const current = api.getState();
        const target = current.paddle.x + actionValue * 0.12 * width;
        const nx = Math.max(0, Math.min(1, target / width));
        api.setPaddleNormalized(nx);
        api.step(dt);
        const nextState = api.getState();
        return { nextState, width, height };
    }, { actionValue: action, dt: DT_MS });
}

async function readState(page: Page): Promise<StepOutcome> {
    return page.evaluate(() => {
        const api = window.breakoutAPI;
        if (!api) {
            throw new Error("breakoutAPI missing");
        }
        const canvas = document.getElementById("game-canvas") as HTMLCanvasElement;
        const width = canvas.width;
        const height = canvas.height;
        return { nextState: api.getState(), width, height };
    });
}

function encodeState(state: GameSnapshot, width: number, height: number): string {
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

function chooseAction(model: Model, stateKey: string): number {
    if (Math.random() < model.epsilon) {
        return Math.floor(Math.random() * ACTIONS.length);
    }
    const q = getQ(model, stateKey);
    let best = 0;
    for (let i = 1; i < q.length; i++) {
        if (q[i] > q[best]) {
            best = i;
        }
    }
    return best;
}

function getQ(model: Model, key: string): [number, number, number] {
    if (!model.q[key]) {
        model.q[key] = [0, 0, 0];
    }
    return model.q[key];
}

function loadModel(): Model {
    try {
        const raw = fs.readFileSync(MODEL_PATH, "utf8");
        const parsed = JSON.parse(raw) as Model;
        if (!parsed.q) {
            throw new Error("Invalid model");
        }
        return parsed;
    } catch {
        return { q: {}, epsilon: 0.2, episodes: 0 };
    }
}

function saveModel(model: Model): void {
    fs.writeFileSync(MODEL_PATH, JSON.stringify(model, null, 2));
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
