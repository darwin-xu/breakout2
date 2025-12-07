/*
 * Core Breakout game logic.
 * - Single level with brick grid and margins matching original layout spirit.
 * - Bounce angle depends on hit position on paddle (straight up at center).
 * - Collision checks use full ball radius (circle vs rectangle).
 * - Exposes a small API for AI control via window.breakoutAPI.
 */

export interface Brick {
    x: number;
    y: number;
    w: number;
    h: number;
    alive: boolean;
    color: string;
}

export interface GameSnapshot {
    ball: { x: number; y: number; vx: number; vy: number; radius: number };
    paddle: { x: number; y: number; w: number; h: number };
    bricks: Brick[];
    running: boolean;
    score: number;
    lives: number;
}

export interface BreakoutAPI {
    reset: () => void;
    start: () => void;
    step: (deltaMs: number) => void;
    setPaddleNormalized: (nx: number) => void;
    getState: () => GameSnapshot;
}

export interface SoundBus {
    hit: () => void;
    lose: () => void;
    paddle: () => void;
}

export interface StatusBus {
    update: (message: string) => void;
}

interface CollisionResult {
    brickIndex: number;
    normalX: number;
    normalY: number;
}

const COLORS = ["#ff2d2d", "#ff8c00", "#ffd700", "#35d071"];

export class Game {
    private readonly canvas: HTMLCanvasElement;
    private readonly ctx: CanvasRenderingContext2D;
    private readonly sound: SoundBus;
    private readonly status: StatusBus;

    private bricks: Brick[] = [];
    private paddleX = 0;
    private paddleY = 0;
    private paddleW = 96;
    private paddleH = 12;
    private paddleSpeed = 520;

    private ballX = 0;
    private ballY = 0;
    private ballR = 8;
    private ballSpeed = 320;
    private ballVX = 0;
    private ballVY = 0;

    private readonly brickRows = 5;
    private readonly brickCols = 11;
    private readonly brickSpacing = 6;
    private readonly brickPaddingLeft = 32;
    private readonly brickPaddingRight = 32;
    private readonly brickTopOffset = 70; // margin behind bricks
    private readonly brickBackMargin = 24; // space above first row

    private readonly bottomMargin = 32; // space below paddle

    private readonly paddleBouncePenalty = 1;

    private running = false;
    private waiting = true;
    private lives = 3;
    private score = 0;

    constructor(canvas: HTMLCanvasElement, sound: SoundBus, status: StatusBus) {
        this.canvas = canvas;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
            throw new Error("Unable to acquire 2d context");
        }
        this.ctx = ctx;
        this.sound = sound;
        this.status = status;
        this.paddleY = this.canvas.height - this.bottomMargin - this.paddleH;
        this.reset();
        this.status.update("Click or press space to start.");
    }

    public getAPI(): BreakoutAPI {
        return {
            reset: () => this.reset(),
            start: () => this.start(),
            step: (deltaMs: number) => this.update(deltaMs / 1000),
            setPaddleNormalized: (nx: number) => {
                const clamped = Math.min(1, Math.max(0, nx));
                const targetX = clamped * this.canvas.width;
                this.setPaddleX(targetX);
            },
            getState: () => this.snapshot()
        };
    }

    public setPaddleX(x: number): void {
        const half = this.paddleW / 2;
        const minX = half + 4;
        const maxX = this.canvas.width - half - 4;
        this.paddleX = Math.min(Math.max(x, minX), maxX);
        if (!this.running && this.waiting) {
            // Keep ball on paddle before launch.
            this.ballX = this.paddleX;
            this.ballY = this.paddleY - this.ballR - 1;
        }
    }

    public start(): void {
        if (this.running) {
            return;
        }
        if (this.lives <= 0 || this.bricks.every(b => !b.alive)) {
            this.reset();
        }
        this.running = true;
        this.waiting = false;
        // Launch roughly upward with slight random angle to avoid straight repeats.
        const maxTilt = Math.PI / 12; // +/- 15 degrees
        const angle = (Math.random() * 2 - 1) * maxTilt;
        this.ballVX = this.ballSpeed * Math.sin(angle);
        this.ballVY = -this.ballSpeed * Math.cos(angle);
        this.status.update("Breakout! Destroy all bricks.");
    }

    public reset(): void {
        this.running = false;
        this.waiting = true;
        this.score = 0;
        this.lives = 3;
        this.paddleW = 96;
        this.paddleH = 12;
        this.paddleX = this.canvas.width / 2;
        this.paddleY = this.canvas.height - this.bottomMargin - this.paddleH;
        this.ballX = this.paddleX;
        this.ballY = this.paddleY - this.ballR - 1;
        this.ballVX = 0;
        this.ballVY = 0;
        this.buildLevel();
        this.status.update("Click or press space to start.");
    }

    private buildLevel(): void {
        this.bricks = [];
        const usableWidth = this.canvas.width - this.brickPaddingLeft - this.brickPaddingRight;
        const brickW = (usableWidth - (this.brickCols - 1) * this.brickSpacing) / this.brickCols;
        const brickH = 18;
        for (let row = 0; row < this.brickRows; row++) {
            for (let col = 0; col < this.brickCols; col++) {
                const x = this.brickPaddingLeft + col * (brickW + this.brickSpacing);
                const y = this.brickTopOffset + this.brickBackMargin + row * (brickH + this.brickSpacing);
                this.bricks.push({
                    x,
                    y,
                    w: brickW,
                    h: brickH,
                    alive: true,
                    color: COLORS[row % COLORS.length]
                });
            }
        }
    }

    public update(dt: number, keyboardDX = 0): void {
        if (!this.running) {
            return;
        }
        // Move paddle by keyboard.
        if (keyboardDX !== 0) {
            const delta = keyboardDX * this.paddleSpeed * dt;
            this.setPaddleX(this.paddleX + delta);
        }

        // Move ball.
        this.ballX += this.ballVX * dt;
        this.ballY += this.ballVY * dt;

        this.handleWallCollisions();
        this.handlePaddleCollision();
        this.handleBrickCollisions();

        if (this.ballY - this.ballR > this.canvas.height) {
            this.loseLife();
        }
    }

    private handleWallCollisions(): void {
        const r = this.ballR;
        if (this.ballX - r < 0) {
            this.ballX = r;
            this.ballVX = Math.abs(this.ballVX);
        } else if (this.ballX + r > this.canvas.width) {
            this.ballX = this.canvas.width - r;
            this.ballVX = -Math.abs(this.ballVX);
        }

        if (this.ballY - r < 0) {
            this.ballY = r;
            this.ballVY = Math.abs(this.ballVY);
        }
    }

    private handlePaddleCollision(): void {
        const r = this.ballR;
        const paddleTop = this.paddleY;
        const paddleLeft = this.paddleX - this.paddleW / 2;
        const paddleRight = this.paddleX + this.paddleW / 2;
        const paddleBottom = paddleTop + this.paddleH;

        const nearestX = clamp(this.ballX, paddleLeft, paddleRight);
        const nearestY = clamp(this.ballY, paddleTop, paddleBottom);
        const distX = this.ballX - nearestX;
        const distY = this.ballY - nearestY;
        if (distX * distX + distY * distY > r * r) {
            return;
        }

        // Place ball just above paddle to avoid sticking.
        this.ballY = paddleTop - r - 0.5;
        this.sound.paddle();
        this.score = Math.max(0, this.score - this.paddleBouncePenalty);

        const relative = (this.ballX - this.paddleX) / (this.paddleW / 2);
        const maxBounce = Math.PI / 3; // 60 degrees max tilt from straight up.
        const angle = relative * maxBounce;
        const speed = Math.hypot(this.ballVX, this.ballVY) || this.ballSpeed;
        this.ballVX = speed * Math.sin(angle);
        this.ballVY = -Math.abs(speed * Math.cos(angle));
    }

    private handleBrickCollisions(): void {
        const hit = this.findBrickCollision();
        if (!hit) {
            return;
        }
        const brick = this.bricks[hit.brickIndex];
        brick.alive = false;
        this.score += 10;
        this.sound.hit();

        // Reflect velocity based on which side we touched more strongly.
        if (Math.abs(hit.normalX) > Math.abs(hit.normalY)) {
            this.ballVX = hit.normalX > 0 ? Math.abs(this.ballVX) : -Math.abs(this.ballVX);
        } else {
            this.ballVY = hit.normalY > 0 ? Math.abs(this.ballVY) : -Math.abs(this.ballVY);
        }

        if (this.bricks.every(b => !b.alive)) {
            this.win();
        }
    }

    private findBrickCollision(): CollisionResult | undefined {
        const r = this.ballR;
        for (let i = 0; i < this.bricks.length; i++) {
            const b = this.bricks[i];
            if (!b.alive) {
                continue;
            }
            const nearestX = clamp(this.ballX, b.x, b.x + b.w);
            const nearestY = clamp(this.ballY, b.y, b.y + b.h);
            const distX = this.ballX - nearestX;
            const distY = this.ballY - nearestY;
            if (distX * distX + distY * distY <= r * r) {
                // Compute simple normal: compare overlaps.
                const overlapX = r - Math.abs(distX);
                const overlapY = r - Math.abs(distY);
                if (overlapX > overlapY) {
                    return { brickIndex: i, normalX: 0, normalY: distY >= 0 ? 1 : -1 };
                }
                return { brickIndex: i, normalX: distX >= 0 ? 1 : -1, normalY: 0 };
            }
        }
        return undefined;
    }

    private loseLife(): void {
        this.lives -= 1;
        this.sound.lose();
        this.running = false;
        this.waiting = true;
        this.ballVX = 0;
        this.ballVY = 0;
        this.ballX = this.paddleX;
        this.ballY = this.paddleY - this.ballR - 1;
        if (this.lives <= 0) {
            this.status.update("Game over. Press space to play again.");
            this.lives = 0;
        } else {
            this.status.update("Ball lost. Press space to serve.");
        }
    }

    private win(): void {
        this.running = false;
        this.waiting = true;
        this.status.update("You win! Press space to play again.");
    }

    public draw(): void {
        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        // Background.
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

        // Draw bricks.
        for (const b of this.bricks) {
            if (!b.alive) {
                continue;
            }
            ctx.fillStyle = b.color;
            ctx.fillRect(b.x, b.y, b.w, b.h);
        }

        // Paddle.
        ctx.fillStyle = "#f8f8f8";
        ctx.fillRect(this.paddleX - this.paddleW / 2, this.paddleY, this.paddleW, this.paddleH);

        // Ball.
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(this.ballX, this.ballY, this.ballR, 0, Math.PI * 2);
        ctx.fill();

        // HUD.
        ctx.fillStyle = "#f2f2f2";
        ctx.font = "14px 'Press Start 2P', 'Courier New', monospace";
        ctx.textBaseline = "top";
        ctx.fillText(`SCORE ${this.score.toString().padStart(5, "0")}`, 14, 10);
        ctx.fillText(`LIVES ${this.lives}`, this.canvas.width - 120, 10);
    }

    private snapshot(): GameSnapshot {
        return {
            ball: { x: this.ballX, y: this.ballY, vx: this.ballVX, vy: this.ballVY, radius: this.ballR },
            paddle: { x: this.paddleX, y: this.paddleY, w: this.paddleW, h: this.paddleH },
            bricks: this.bricks.map(b => ({ ...b })),
            running: this.running,
            score: this.score,
            lives: this.lives
        };
    }
}

function clamp(v: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, v));
}
