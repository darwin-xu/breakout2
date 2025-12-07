import { chromium } from "playwright";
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
const HEADLESS_URL = `http://127.0.0.1:${PORT}/?headless=1`;
const ACTIONS: Action[] = [-1, 0, 1];
const MAX_STEPS_PER_EPISODE = 4000;
const DT_MS = 8;
const ALPHA = 0.2;
const GAMMA = 0.98;
const MOVING_WINDOW = 100;

interface EpisodeStats {
    reward: number;
    steps: number;
    bricksCleared: number;
    paddleHits: number;
    paddleDistance: number;
    maxQ: number;
    avgQ: number;
    avgTdError: number;
    epsilonUsed: number;
    success: boolean;
    score: number;
    durationMs: number;
}

interface EpisodeResult extends EpisodeStats {
    updatedModel: Model;
}

async function main(): Promise<void> {
    const model = loadModel();
    const server = await startDevServer();
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();

    await page.goto(HEADLESS_URL);
    await page.waitForSelector("#game-canvas");

    const episodes = 200; // adjust as needed
    const rewardsWindow: number[] = [];
    let maxReward = -Infinity;
    let successes = 0;
    for (let ep = 0; ep < episodes; ep++) {
        const started = performance.now();
        const stats = await runEpisode(page, model);
        const durationMs = performance.now() - started;
        stats.durationMs = durationMs;
        rewardsWindow.push(stats.reward);
        if (rewardsWindow.length > MOVING_WINDOW) {
            rewardsWindow.shift();
        }
        maxReward = Math.max(maxReward, stats.reward);
        if (stats.success) {
            successes += 1;
        }
        saveModel(model);
        const avgReward = rewardsWindow.reduce((a, b) => a + b, 0) / rewardsWindow.length;
        const stepsPerSec = stats.steps / Math.max(0.001, durationMs / 1000);

        if (ep % 20 === 0) {
            logHeader();
        }

        logRow({
            episode: model.episodes,
            reward: stats.reward,
            score: stats.score,
            avgReward,
            maxReward,
            bricks: stats.bricksCleared,
            hits: stats.paddleHits,
            steps: stats.steps,
            successRate: successes / (ep + 1),
            paddleDist: stats.paddleDistance,
            epsilon: stats.epsilonUsed,
            loss: stats.avgTdError,
            qMag: stats.avgQ,
            qMax: stats.maxQ,
            stepsPerSec
        });
    }

    await browser.close();
    await server.close();
}
async function runEpisode(page: any, model: Model): Promise<EpisodeStats> {
    const result = await page.evaluate(({ model: m, actions, dt, maxSteps, alpha, gamma }: { model: Model; actions: Action[]; dt: number; maxSteps: number; alpha: number; gamma: number }) => {
        const g: { __name?: (v: unknown) => unknown } = globalThis as unknown as { __name?: (v: unknown) => unknown };
        if (!g.__name) {
            g.__name = (v: unknown) => v; // guard against serialized helper references
        }

        const api = window.breakoutAPI;
        if (!api) {
            throw new Error("breakoutAPI missing");
        }
        api.reset();
        api.start();

        const canvas = document.getElementById("game-canvas") as HTMLCanvasElement;
        const width = canvas.width;
        const height = canvas.height;

        function bin(value: number, buckets: number): number {
            const clamped = Math.max(0, Math.min(0.9999, value));
            return Math.floor(clamped * buckets);
        }
        function velBin(v: number): number {
            const abs = Math.abs(v);
            if (abs < 30) {
                return 0;
            }
            return v > 0 ? 1 : 2;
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
            if (!m.q[key]) {
                m.q[key] = [0, 0, 0];
            }
            return m.q[key];
        }
        function chooseAction(stateKey: string, epsilon: number): number {
            if (Math.random() < epsilon) {
                return Math.floor(Math.random() * actions.length);
            }
            const q = getQ(stateKey);
            let best = 0;
            for (let i = 1; i < q.length; i++) {
                if (q[i] > q[best]) {
                    best = i;
                }
            }
            return best;
        }

        let state = api.getState();
        let stateKey = encodeState(state);
        let lastScore = state.score;
        let lastLives = state.lives;
        let rewardTotal = 0;
        let steps = 0;
        let cleared = 0;
        let paddleHits = 0;
        let paddleDistance = 0;
        let maxQ = -Infinity;
        let qSum = 0;
        let qCount = 0;
        let tdSum = 0;
        let success = false;

        while (steps < maxSteps) {
            const epsilonUsed = m.epsilon;
            const actionIndex = chooseAction(stateKey, epsilonUsed);
            const actionValue = actions[actionIndex];

            const before = api.getState();
            const target = before.paddle.x + actionValue * 0.12 * width;
            const nx = Math.max(0, Math.min(1, target / width));
            api.setPaddleNormalized(nx);
            const prevPaddleX = before.paddle.x;
            api.step(dt);
            const after = api.getState();

            // paddle distance moved this step
            paddleDistance += Math.abs(after.paddle.x - prevPaddleX);

            const scoreDelta = after.score - lastScore;
            const livesDelta = after.lives - lastLives;
            lastScore = after.score;
            lastLives = after.lives;

            // crude paddle hit detection: downward to upward near paddle zone
            const preVy = before.ball.vy;
            const postVy = after.ball.vy;
            if (preVy > 0 && postVy < 0 && before.ball.y >= before.paddle.y - before.ball.radius * 2) {
                paddleHits += 1;
            }

            const bricksAlive = after.bricks.filter(b => b.alive).length;
            const reward = scoreDelta * 1 - (livesDelta < 0 ? 50 : 0) - 0.01;
            rewardTotal += reward;

            const nextKey = encodeState(after);
            const done = bricksAlive === 0 || after.lives <= 0 || (!after.running && livesDelta < 0);
            const bestNext = Math.max(...getQ(nextKey));
            const qValues = getQ(stateKey);
            const tdTarget = reward + (done ? 0 : gamma * bestNext);
            const tdError = tdTarget - qValues[actionIndex];
            qValues[actionIndex] = (1 - alpha) * qValues[actionIndex] + alpha * tdTarget;
            m.q[stateKey] = qValues;

            maxQ = Math.max(maxQ, Math.max(...qValues));
            qSum += Math.abs(qValues[actionIndex]);
            qCount += 1;
            tdSum += Math.abs(tdError);

            if (scoreDelta > 0) {
                cleared += scoreDelta / 10;
            }
            stateKey = nextKey;
            state = after;
            steps += 1;

            if (done) {
                success = bricksAlive === 0;
                break;
            }
        }

        m.epsilon = Math.max(0.01, m.epsilon * 0.995);
        m.episodes += 1;

        const finalScore = state.score;

        return {
            updatedModel: m,
            reward: rewardTotal,
            steps,
            bricksCleared: cleared,
            paddleHits,
            paddleDistance,
            maxQ: Number.isFinite(maxQ) ? maxQ : 0,
            avgQ: qCount ? qSum / qCount : 0,
            avgTdError: qCount ? tdSum / qCount : 0,
            epsilonUsed: m.epsilon,
            success,
            score: finalScore
        } as EpisodeResult;
    }, { model, actions: ACTIONS, dt: DT_MS, maxSteps: MAX_STEPS_PER_EPISODE, alpha: ALPHA, gamma: GAMMA }) as EpisodeResult;

    Object.assign(model, {
        q: result.updatedModel.q,
        epsilon: result.updatedModel.epsilon,
        episodes: result.updatedModel.episodes
    });

    return result;
}

function logHeader(): void {
    console.log("");
    console.log("      ep |  reward  |  score  |  avg100 |  maxR  | bricks |  hits |  steps |  succ%  |  paddleDist |  eps  |  loss  |  qAvg  |  qMax  | steps/s");
    console.log("---------+----------+----------+---------+--------+--------+-------+--------+---------+-------------+-------+--------+--------+--------+--------");
}

function logRow(row: {
    episode: number;
    reward: number;
    score: number;
    avgReward: number;
    maxReward: number;
    bricks: number;
    hits: number;
    steps: number;
    successRate: number;
    paddleDist: number;
    epsilon: number;
    loss: number;
    qMag: number;
    qMax: number;
    stepsPerSec: number;
}): void {
    console.log([
        row.episode.toString().padStart(8, " "),
        row.reward.toFixed(2).padStart(8, " "),
        row.score.toFixed(2).padStart(8, " "),
        row.avgReward.toFixed(2).padStart(7, " "),
        row.maxReward.toFixed(2).padStart(6, " "),
        row.bricks.toString().padStart(6, " "),
        row.hits.toString().padStart(5, " "),
        row.steps.toString().padStart(6, " "),
        (row.successRate * 100).toFixed(1).padStart(7, " "),
        row.paddleDist.toFixed(1).padStart(11, " "),
        row.epsilon.toFixed(3).padStart(5, " "),
        row.loss.toFixed(3).padStart(6, " "),
        row.qMag.toFixed(3).padStart(6, " "),
        row.qMax.toFixed(3).padStart(6, " "),
        row.stepsPerSec.toFixed(1).padStart(7, " ")
    ].join(" | "));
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
