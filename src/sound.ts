export class SoundBusImpl {
    private ctx: AudioContext | undefined;

    public hit(): void {
        this.ensureContext();
        if (!this.ctx) {
            return;
        }
        this.oneShot(880, 0.06, 0.15);
    }

    public paddle(): void {
        this.ensureContext();
        if (!this.ctx) {
            return;
        }
        this.oneShot(660, 0.05, 0.1);
    }

    public lose(): void {
        this.ensureContext();
        if (!this.ctx) {
            return;
        }
        this.oneShot(220, 0.2, 0.35);
    }

    private ensureContext(): void {
        if (this.ctx) {
            return;
        }
        try {
            this.ctx = new AudioContext();
        } catch (err) {
            // Audio not available (headless or blocked).
            this.ctx = undefined;
        }
    }

    private oneShot(freq: number, gainStart: number, duration: number): void {
        if (!this.ctx) {
            return;
        }
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "square";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(gainStart, this.ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);
        osc.connect(gain).connect(this.ctx.destination);
        osc.start();
        osc.stop(this.ctx.currentTime + duration + 0.05);
    }
}
