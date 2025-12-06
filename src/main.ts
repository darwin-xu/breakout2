import { Game, BreakoutAPI, StatusBus } from "./game";
import { SoundBusImpl } from "./sound";

declare global {
    interface Window {
        breakoutAPI?: BreakoutAPI;
    }
}

const canvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;
const statusLine = document.getElementById("status-line");
if (!canvas || !statusLine) {
    throw new Error("Canvas or status line missing from DOM");
}

const headless = new URLSearchParams(window.location.search).has("headless");

const sound = new SoundBusImpl();
const status: StatusBus = {
    update: (msg: string) => {
        statusLine.textContent = msg;
    }
};

const game = new Game(canvas, sound, status);
window.breakoutAPI = game.getAPI();

let keyboardDir = 0;
let lastTime = performance.now();

function loop(now: number): void {
    const dt = Math.min((now - lastTime) / 1000, 0.03); // clamp to avoid huge steps
    lastTime = now;
    game.update(dt, keyboardDir);
    game.draw();
    requestAnimationFrame(loop);
}
if (!headless) {
    requestAnimationFrame(loop);
}

// Mouse controls (absolute paddle position).
if (!headless) {
    canvas.addEventListener("mousemove", (ev: MouseEvent) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / rect.width;
        const x = (ev.clientX - rect.left) * scaleX;
        game.setPaddleX(x);
    });
}

// Keyboard controls.
window.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.code === "ArrowLeft" || ev.code === "KeyA") {
        keyboardDir = -1;
    }
    if (ev.code === "ArrowRight" || ev.code === "KeyD") {
        keyboardDir = 1;
    }
    if (ev.code === "Space") {
        game.start();
        ev.preventDefault();
    }
});

window.addEventListener("keyup", (ev: KeyboardEvent) => {
    if (ev.code === "ArrowLeft" || ev.code === "KeyA") {
        if (keyboardDir === -1) {
            keyboardDir = 0;
        }
    }
    if (ev.code === "ArrowRight" || ev.code === "KeyD") {
        if (keyboardDir === 1) {
            keyboardDir = 0;
        }
    }
});

// Pointer press starts game.
if (!headless) {
    canvas.addEventListener("click", () => {
        game.start();
    });
}
