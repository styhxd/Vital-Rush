/**
 * A faixa do órgão em arquivo. O relógio é o do áudio: um tiro por batida.
 * O tempo não muda. Powerup, oxigênio e o pulso da sala não esticam a música.
 * O kick só existe quando o tiro sai. Esquiva, surge e mira vazia não batem.
 * A faixa fica em tempo fixo. Só a camada atual e a seguinte ficam na memória.
 * O loop fecha num número inteiro de compassos.
 * O arquivo é Opus a 256 kbps. O compasso e o começo da batida continuam no lugar.
 */

export type OrganBedSpec = {
    bpm: number;
    loopBeats: number;
    urls: string[];
    /** A sexta onda: câmara escura no coração, ar claro no pulmão. */
    air: boolean;
};

export const HEART_BED: OrganBedSpec = {
    bpm: 135,
    loopBeats: 288,
    urls: [1, 2, 3, 4, 5].map(
        (n) => new URL(`../src/assets/music/heart/nivel-0${n}.ogg`, import.meta.url).href,
    ),
    air: false,
};

export const LUNG_BED: OrganBedSpec = {
    bpm: 136,
    loopBeats: 340,
    urls: [1, 2, 3, 4, 5].map(
        (n) => new URL(`../src/assets/music/lung/nivel-0${n}.ogg`, import.meta.url).href,
    ),
    air: true,
};

export class OrganBed {
    failed = false;

    private ctx: AudioContext | null = null;
    private bed: GainNode | null = null;
    private trim: GainNode | null = null;
    private pocketGain: GainNode | null = null;
    private pocketUntil = 0;
    private kickGain: GainNode | null = null;
    private kickSoft: AudioBuffer | null = null;
    private kickHard: AudioBuffer | null = null;
    private verbSend: GainNode | null = null;
    private echoSend: GainNode | null = null;
    private pre: DelayNode | null = null;
    private verb: ConvolverNode | null = null;
    private impulse: AudioBuffer | null = null;
    private echo: DelayNode | null = null;
    private fxTone: AudioNode | null = null;
    private fxEcho: AudioNode | null = null;
    private musicNode: AudioNode | null = null;
    private fxLive = false;
    private onBar: ((time: number) => void) | null = null;

    private decoded: Array<AudioBuffer | null> = [null, null, null, null, null];
    private jobs: Array<Promise<AudioBuffer> | null> = [null, null, null, null, null];
    private rawJobs: Array<Promise<ArrayBuffer> | null> = [null, null, null, null, null];

    private layerWant = 0;
    private layerHave = 0;
    private swapLayer: number | null = null;
    private finale = false;
    private musicLevel = 1;
    private readonly beat0: number;
    private beatSec: number;
    private origin = 0;
    private originBeat = 0;
    private nextBeat = 0;
    private nextTime = 0;
    private resumeBeat = 0;
    private fresh = true;
    private want = false;
    private running = false;
    private token = 0;
    private voice: AudioBufferSourceNode | null = null;
    private voiceGain: GainNode | null = null;
    private kicks: AudioBufferSourceNode[] = [];
    private due: number[] = [];
    private armed = 0;

    constructor(private spec: OrganBedSpec) {
        this.beat0 = 60 / spec.bpm;
        this.beatSec = this.beat0;
    }

    beatMs(): number {
        return this.beatSec * 1000;
    }

    attach(ctx: AudioContext, music: GainNode, master: GainNode, onBar: (time: number) => void) {
        if (this.ctx) return;
        this.ctx = ctx;
        this.onBar = onBar;

        this.bed = ctx.createGain();
        this.bed.gain.value = 1;
        // A faixa masterizada chega perto de -14 LUFS. Menos 6 dB deixa a cama
        // debaixo dos efeitos, em vez de no volume de streaming.
        this.trim = ctx.createGain();
        this.trim.gain.value = 0.251;
        this.pocketGain = ctx.createGain();
        this.pocketGain.gain.value = 1;
        this.bed.connect(this.trim);
        this.trim.connect(this.pocketGain);
        this.pocketGain.connect(music);

        this.kickGain = ctx.createGain();
        this.kickGain.gain.value = 0.62;
        this.kickGain.connect(master);

        this.verbSend = ctx.createGain();
        this.verbSend.gain.value = 0.0001;
        this.echoSend = ctx.createGain();
        this.echoSend.gain.value = 0.0001;

        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = this.spec.air ? 520 : 180;
        this.pre = ctx.createDelay(1);
        this.pre.delayTime.value = this.beat0 / (this.spec.air ? 8 : 4);
        const verb = ctx.createConvolver();
        this.verb = verb;
        this.impulse = this.chamber(ctx);
        this.mountImpulse();
        const tone = ctx.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = this.spec.air ? 7800 : 3200;

        this.verbSend.connect(hp);
        hp.connect(this.pre);
        this.pre.connect(verb);
        verb.connect(tone);
        this.fxTone = tone;
        this.musicNode = music;

        this.echo = ctx.createDelay(1.5);
        this.echo.delayTime.value = this.beat0;
        const echoHp = ctx.createBiquadFilter();
        echoHp.type = 'highpass';
        echoHp.frequency.value = this.spec.air ? 420 : 160;
        const echoLp = ctx.createBiquadFilter();
        echoLp.type = 'lowpass';
        echoLp.frequency.value = this.spec.air ? 5200 : 1600;
        const fb = ctx.createGain();
        fb.gain.value = this.spec.air ? 0.26 : 0.32;
        this.echoSend.connect(this.echo);
        this.echo.connect(echoHp);
        echoHp.connect(echoLp);
        echoLp.connect(fb);
        fb.connect(this.echo);
        this.fxEcho = echoLp;

        this.renderKick();
    }

    /** Baixa e converte a primeira camada em segundo plano, sem segurar o jogo. */
    prime(): Promise<void> {
        return this.decode(0).then(() => undefined, () => undefined);
    }

    /** O slider da música. O kick não passa pelo compressor, então o volume vem na mão. */
    setLevel(music: number) {
        this.musicLevel = music;
        this.applyKickBus(0.05);
    }

    prepareEntry() {
        this.resumeBeat = 0;
        this.fresh = true;
        this.layerWant = 0;
        this.swapLayer = null;
        this.finale = false;
        this.applyFinale();
    }

    leave() {
        this.hold();
        this.prepareEntry();
    }

    setLayer(index: number, finale: boolean) {
        const next = Math.max(0, Math.min(4, index | 0));
        if (finale !== this.finale) {
            this.finale = finale;
            this.applyFinale();
        }
        this.layerWant = next;
        if (!this.running) this.layerHave = next;
        else if (next !== this.layerHave) this.swapLayer = next;
        void this.decode(next).then(() => {
            this.keepLoaded();
            this.prefetch(next + 1);
        }).catch(() => {});
    }

    /** A camada seguinte espera a abertura passar. A onda dura bem mais que isso. */
    private prefetch(index: number) {
        if (index < 0 || index >= this.spec.urls.length) return;
        const run = () => {
            if (!this.want && !this.running) return;
            void this.decode(index).catch(() => {});
        };
        window.setTimeout(() => {
            const idle = window.requestIdleCallback;
            if (typeof idle === 'function') idle(() => run(), { timeout: 5000 });
            else run();
        }, 3000);
    }

    driving(): boolean {
        return this.running;
    }

    hold() {
        this.want = false;
        this.token++;
        if (focusedBed === this) {
            focusedBed = null;
            pokeDecode();
        }
        if (this.running && this.ctx) {
            const now = this.ctx.currentTime;
            this.resumeBeat = this.originBeat + (now - this.origin) / this.beatSec;
            this.fresh = false;
        }
        this.running = false;
        this.due.length = 0;
        this.armed = 0;
        this.releaseBed();
        this.stopVoice(this.ctx ? this.ctx.currentTime : 0);
    }

    /** O sidechain não pode ficar no meio do mergulho quando a pausa solta a faixa. */
    private releaseBed() {
        const bed = this.bed;
        const ctx = this.ctx;
        if (!bed || !ctx) return;
        const now = ctx.currentTime;
        bed.gain.cancelScheduledValues(now);
        bed.gain.setValueAtTime(1, now);
        this.releasePocket();
    }

    /** A coleta abre 6 dB na cama e devolve em 0,3 s. O kick fica no ganho dele. */
    pocket() {
        const g = this.pocketGain;
        const ctx = this.ctx;
        if (!g || !ctx || !this.running) return;
        const now = ctx.currentTime;
        const depth = 0.501;
        const from = this.pocketUntil > now ? depth : 1;
        const level = g.gain;
        level.cancelScheduledValues(now);
        level.setValueAtTime(from, now);
        level.linearRampToValueAtTime(depth, now + 0.008);
        level.linearRampToValueAtTime(1, now + 0.288);
        this.pocketUntil = now + 0.288;
    }

    private releasePocket() {
        const g = this.pocketGain;
        const ctx = this.ctx;
        if (!g || !ctx) return;
        const now = ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(1, now);
        this.pocketUntil = 0;
    }

    start() {
        if (!this.ctx || !this.bed) return;
        this.want = true;
        focusedBed = this;
        promoteDecode(this);
        const token = ++this.token;
        const layer = this.layerWant;
        if (!this.running) this.go();
        void this.decode(layer).then(() => {
            if (!this.want || token !== this.token || !this.ctx) return;
            this.failed = false;
            if (!this.voice) this.swapLayer = layer;
        }).catch(() => {
            if (token !== this.token) return;
            this.failed = true;
            this.hold();
        });
    }

    /** Segundos até a próxima marcação. O tiro continua saindo na batida, não antes. */
    pump(): number {
        const horizon = 0.18;
        if (!this.running || !this.ctx) return 0.08;
        const now = this.ctx.currentTime;
        if (this.nextTime < now - 0.03) {
            const beatNow = this.originBeat + (now - this.origin) / this.beatSec;
            this.nextBeat = Math.ceil(beatNow - 0.0001);
            this.nextTime = this.timeOf(this.nextBeat);
            this.due.length = 0;
        }
        let guard = 0;
        while (this.nextTime <= now + horizon && guard++ < 6) {
            if (this.nextTime >= now - 0.02) this.commit(this.nextTime, this.nextBeat);
            this.nextBeat += 1;
            this.nextTime = this.timeOf(this.nextBeat);
        }
        const wait = this.nextTime - this.ctx.currentTime - horizon;
        return Math.max(0.032, Math.min(0.08, wait));
    }

    take(): 'kick' | null {
        if (!this.running || !this.ctx || this.due.length === 0) return null;
        const now = this.ctx.currentTime;
        while (this.due.length > 1 && this.due[0] < now - 0.05) this.due.shift();
        if (this.due[0] > now + 0.016) return null;
        this.armed = this.due.shift() ?? 0;
        return this.armed ? 'kick' : null;
    }

    /** O tiro saiu. O kick nasce agora, no mesmo instante do projétil. */
    strike() {
        if (!this.ctx || !this.armed) return;
        this.armed = 0;
        const when = this.ctx.currentTime;
        this.kick(when);
        this.duck(when);
    }

    /** A batida passou sem tiro: esquiva, surge, ou ninguém na mira. */
    cancelStrike() {
        this.armed = 0;
        if (this.ctx) this.stopKicks(this.ctx.currentTime);
    }

    private go() {
        const ctx = this.ctx;
        if (!ctx) return;
        const when = ctx.currentTime + 0.04;
        const beat = this.fresh ? 0 : Math.ceil(this.resumeBeat - 1e-4);
        this.fresh = false;
        this.origin = when;
        this.originBeat = beat;
        this.nextBeat = beat;
        this.nextTime = when;
        this.running = true;
        this.stopVoice(when);
        this.pump();
    }

    private timeOf(beat: number): number {
        return this.origin + (beat - this.originBeat) * this.beatSec;
    }

    private commit(time: number, beat: number) {
        const ctx = this.ctx;
        if (!ctx) return;
        const when = time < ctx.currentTime ? ctx.currentTime + 0.005 : time;
        const wanted = this.swapLayer ?? this.layerHave;
        const ready = this.decoded[wanted];
        const layer = ready ? wanted : this.layerHave;
        const buffer = this.decoded[layer];
        const loopBeats = this.spec.loopBeats;
        const wrapped = ((beat % loopBeats) + loopBeats) % loopBeats;
        const loopEdge = wrapped === 0 && this.voice !== null && beat !== this.originBeat;
        const layerChanged = !!ready && this.swapLayer !== null && layer !== this.layerHave;
        if (buffer && (!this.voice || layerChanged || loopEdge)) {
            const fade = !this.voice ? 0.02 : layerChanged ? 0.09 : 0.012;
            if (layerChanged || this.swapLayer === null || layer === wanted) this.swapLayer = null;
            this.layerHave = layer;
            this.origin = when;
            this.originBeat = beat;
            this.spawn(when, beat, buffer, fade);
        }
        if (((beat % 4) + 4) % 4 === 0) this.onBar?.(when);
        this.due.push(when);
        if (this.due.length > 8) this.due.splice(0, this.due.length - 8);
    }

    private spawn(time: number, beat: number, buffer: AudioBuffer, fade: number) {
        const ctx = this.ctx;
        const bed = this.bed;
        if (!ctx || !bed) return;
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = buffer;
        src.loop = true;
        src.playbackRate.value = 1;
        const loopBeats = this.spec.loopBeats;
        const wrapped = ((beat % loopBeats) + loopBeats) % loopBeats;
        const offset = Math.min(Math.max(0, buffer.duration - 0.001), wrapped * this.beatSec);
        gain.gain.setValueAtTime(0.0001, time);
        gain.gain.linearRampToValueAtTime(1, time + fade);
        src.connect(gain);
        gain.connect(bed);
        try { src.start(time, offset); } catch { return; }
        const prev = this.voice;
        const prevGain = this.voiceGain;
        this.voice = src;
        this.voiceGain = gain;
        if (prev && prevGain) {
            prevGain.gain.cancelScheduledValues(time);
            prevGain.gain.setValueAtTime(Math.max(0.0001, prevGain.gain.value), time);
            prevGain.gain.linearRampToValueAtTime(0.0001, time + fade);
            try { prev.stop(time + fade + 0.02); } catch { /* já no fim */ }
            prev.onended = () => {
                try { prev.disconnect(); prevGain.disconnect(); } catch { /* já solto */ }
            };
        }
    }

    private stopVoice(at: number) {
        const prev = this.voice;
        const prevGain = this.voiceGain;
        this.voice = null;
        this.voiceGain = null;
        this.stopKicks(at);
        if (!prev) return;
        const t = Math.max(at, this.ctx?.currentTime ?? at);
        try {
            if (prevGain && this.ctx) {
                prevGain.gain.cancelScheduledValues(t);
                prevGain.gain.setValueAtTime(0.0001, t);
            }
            prev.stop(t);
        } catch { /* já parou */ }
        try { prev.disconnect(); } catch { /* já solto */ }
        try { prevGain?.disconnect(); } catch { /* já solto */ }
    }

    private kick(time: number) {
        const ctx = this.ctx;
        const dest = this.kickGain;
        const buf = this.finale ? this.kickHard : this.kickSoft;
        if (!ctx || !dest || !buf) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(dest);
        try { src.start(time); } catch { /* contexto fechado */ }
        src.onended = () => {
            try { src.disconnect(); } catch { /* já solto */ }
            const index = this.kicks.indexOf(src);
            if (index >= 0) this.kicks.splice(index, 1);
        };
        this.kicks.push(src);
        if (this.kicks.length > 12) {
            const dropped = this.kicks.splice(0, this.kicks.length - 12);
            for (const old of dropped) {
                try { old.disconnect(); } catch { /* já solto */ }
            }
        }
    }

    private stopKicks(at: number) {
        const t = Math.max(at, this.ctx?.currentTime ?? at);
        const live = this.kicks.splice(0, this.kicks.length);
        for (const src of live) {
            try { src.onended = null; src.stop(t); } catch { /* já tocou */ }
            try { src.disconnect(); } catch { /* já solto */ }
        }
    }

    private duck(time: number) {
        const bed = this.bed;
        if (!bed) return;
        const at = time;
        const depth = this.finale ? (this.spec.air ? 0.62 : 0.55) : 0.84;
        const back = Math.min(0.09, this.beatSec * 0.34);
        const g = bed.gain;
        // A batida anterior já voltou a 1. Limpar a lista evita o áudio andar num histórico enorme.
        g.cancelScheduledValues(at);
        g.setValueAtTime(1, at);
        g.linearRampToValueAtTime(depth, at + 0.008);
        g.linearRampToValueAtTime(1, at + 0.008 + back);
    }

    private applyKickBus(seconds: number) {
        const ctx = this.ctx;
        const node = this.kickGain;
        if (!ctx || !node) return;
        const base = this.finale ? (this.spec.air ? 0.7 : 0.74) : 0.62;
        node.gain.setTargetAtTime(this.musicLevel * base, ctx.currentTime, seconds);
    }

    private applyFinale() {
        const ctx = this.ctx;
        if (!ctx || !this.verbSend || !this.echoSend) return;
        const now = ctx.currentTime;
        const wet = this.finale ? (this.spec.air ? 0.34 : 0.3) : 0.0001;
        const slap = this.finale ? (this.spec.air ? 0.18 : 0.16) : 0.0001;
        this.setFx(this.finale);
        if (this.finale) {
            this.verbSend.gain.setTargetAtTime(wet, now, 0.25);
            this.echoSend.gain.setTargetAtTime(slap, now, 0.25);
        }
        this.applyKickBus(0.2);
    }

    /** A câmara e o eco só entram na onda final. No resto, o grafo fica seco. */
    private setFx(on: boolean) {
        const bed = this.bed;
        const music = this.musicNode;
        if (!bed || !music || !this.verbSend || !this.echoSend || !this.fxTone || !this.fxEcho) return;
        if (on === this.fxLive) return;
        this.fxLive = on;
        if (on) {
            this.mountImpulse(true);
            bed.connect(this.verbSend);
            bed.connect(this.echoSend);
            this.fxTone.connect(music);
            this.fxEcho.connect(music);
            return;
        }
        try { bed.disconnect(this.verbSend); } catch { /* já solto */ }
        try { bed.disconnect(this.echoSend); } catch { /* já solto */ }
        try { this.fxTone.disconnect(music); } catch { /* já solto */ }
        try { this.fxEcho.disconnect(music); } catch { /* já solto */ }
    }

    /** A peça inteira são cinco buffers grandes. Fica a que toca e a seguinte. */
    private keepLoaded() {
        for (let i = 0; i < this.decoded.length; i++) {
            if (this.stillWanted(i)) continue;
            this.decoded[i] = null;
            const job = this.jobs[i];
            if (!job) continue;
            void job.then(() => {
                if (this.stillWanted(i)) return;
                if (this.jobs[i] === job) this.jobs[i] = null;
                this.decoded[i] = null;
                this.rawJobs[i] = null;
            }).catch(() => {});
        }
    }

    private stillWanted(index: number): boolean {
        if (index === this.layerHave || index === this.layerWant) return true;
        const ahead = Math.max(this.layerHave, this.layerWant) + 1;
        return index === ahead && ahead < this.spec.urls.length;
    }

    private decode(index: number): Promise<AudioBuffer> {
        const have = this.decoded[index];
        if (have) return Promise.resolve(have);
        const pending = this.jobs[index];
        if (pending) {
            return pending.then((buffer) => {
                this.decoded[index] = buffer;
                return buffer;
            });
        }
        const job = (async () => {
            const raw = await this.bytes(index);
            if (!this.ctx) throw new Error('organ bed');
            const buffer = await scheduleDecode(this, this.rank(), () => {
                if (!this.ctx) return Promise.reject(new Error('organ bed'));
                return this.ctx.decodeAudioData(raw);
            });
            this.decoded[index] = buffer;
            this.rawJobs[index] = null;
            if (!this.running) {
                const natural = this.spec.loopBeats * this.beat0;
                const drift = Math.abs(buffer.duration - natural);
                this.beatSec = drift < 0.005 ? this.beat0 : buffer.duration / this.spec.loopBeats;
            }
            this.keepLoaded();
            return buffer;
        })();
        this.jobs[index] = job;
        job.catch(() => {
            this.jobs[index] = null;
            this.rawJobs[index] = null;
        });
        return job;
    }

    /** Quem está jogando decodifica na frente. O outro órgão espera a run acabar. */
    private rank(): number {
        return this.want || this.running ? 2 : 0;
    }

    private bytes(index: number): Promise<ArrayBuffer> {
        const pending = this.rawJobs[index];
        if (pending) return pending;
        const hot = index === this.layerWant;
        const job = fetch(this.spec.urls[index], { priority: hot ? 'high' : 'low' }).then((res) => {
            if (!res.ok) throw new Error('organ bed');
            return res.arrayBuffer();
        });
        this.rawJobs[index] = job;
        job.catch(() => { this.rawJobs[index] = null; });
        return job;
    }

    /** A FFT da câmara espera um intervalo. As amostras já estão prontas e não mudam. */
    private mountImpulse(now = false) {
        const verb = this.verb;
        const impulse = this.impulse;
        if (!verb || !impulse || verb.buffer === impulse) return;
        const assign = () => {
            if (this.verb && this.impulse && this.verb.buffer !== this.impulse) this.verb.buffer = this.impulse;
        };
        if (now) {
            assign();
            return;
        }
        const idle = window.requestIdleCallback;
        const wait = this.spec.air ? 1600 : 700;
        if (typeof idle === 'function') idle(() => assign(), { timeout: wait });
        else window.setTimeout(assign, this.spec.air ? 360 : 80);
    }

    private chamber(ctx: BaseAudioContext): AudioBuffer {
        const sr = ctx.sampleRate;
        const seconds = this.spec.air ? 3.2 : 2.6;
        const len = Math.floor(sr * seconds);
        const impulse = ctx.createBuffer(2, len, sr);
        const cutoff = this.spec.air ? 2400 : 1300;
        const coef = 1 - Math.exp((-2 * Math.PI * cutoff) / sr);
        const tilt = this.spec.air ? 1.7 : 2.45;
        for (let ch = 0; ch < 2; ch++) {
            const data = impulse.getChannelData(ch);
            let low = 0;
            for (let i = 0; i < len; i++) {
                const noise = Math.random() * 2 - 1;
                low += (noise - low) * coef;
                const t = i / len;
                const air = this.spec.air ? noise * 0.35 + low * 0.65 : low;
                data[i] = air * Math.pow(1 - t, tilt) * (ch === 0 ? 1 : 0.92);
            }
            const taps = this.spec.air ? [0.011, 0.023, 0.041, 0.067] : [0.013, 0.027, 0.043];
            for (const tap of taps) {
                const i = Math.floor(tap * sr * (ch === 0 ? 1 : 1.07));
                if (i > 0 && i < len) data[i] += this.spec.air ? 0.28 : 0.45;
            }
        }
        return impulse;
    }

    /** O pico está na primeira amostra. Um seno que nasce em zero soa atrasado. */
    private renderKick() {
        const ctx = this.ctx;
        if (!ctx) return;
        const sr = 44100;
        const n = Math.floor(sr * 0.1);
        const buf = ctx.createBuffer(1, n, sr);
        const out = buf.getChannelData(0);
        const raw = new Float32Array(n);
        let phase = Math.PI / 2;
        let peak = 0;
        for (let i = 0; i < n; i++) {
            const t = i / sr;
            const body = Math.sin(phase) * Math.exp(-t / 0.036);
            const f = 46 + 150 * Math.exp(-t / 0.016);
            phase += (2 * Math.PI * f) / sr;
            const sub = Math.sin(Math.PI / 2 + 2 * Math.PI * 50 * t) * Math.exp(-t / 0.05);
            const clickT = 0.0022;
            const click = t < clickT ? (Math.random() * 2 - 1) * (1 - t / clickT) ** 1.3 : 0;
            const s = body * 0.7 + sub * 0.36 + click * 0.95;
            raw[i] = s;
            if (Math.abs(s) > peak) peak = Math.abs(s);
        }
        const g = peak > 0 ? 0.94 / peak : 1;
        for (let i = 0; i < n; i++) out[i] = raw[i] * g;
        this.kickSoft = this.gainCopy(buf, 0.92);
        this.kickHard = this.gainCopy(buf, 1.05);
    }

    /** O mesmo kick, com o ganho que antes nascia num nó novo a cada tiro. */
    private gainCopy(src: AudioBuffer, gain: number): AudioBuffer {
        const ctx = this.ctx;
        if (!ctx) return src;
        const copy = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
        for (let ch = 0; ch < src.numberOfChannels; ch++) {
            const from = src.getChannelData(ch);
            const to = copy.getChannelData(ch);
            for (let i = 0; i < from.length; i++) to[i] = from[i] * gain;
        }
        return copy;
    }
}

/**
 * Uma decodificação por vez. O órgão que está no ar passa na frente.
 * O outro fica na fila e não entra no meio da run.
 */
type DecodeSlot = {
    bed: OrganBed;
    priority: number;
    seq: number;
    run: () => Promise<void>;
};

const decodeSlots: DecodeSlot[] = [];
let decodeSeq = 0;
let decodeBusy = false;
let focusedBed: OrganBed | null = null;
let decodeWake: (() => void) | null = null;

function pokeDecode() {
    const wake = decodeWake;
    decodeWake = null;
    wake?.();
}

function promoteDecode(bed: OrganBed) {
    for (const slot of decodeSlots) {
        if (slot.bed === bed) slot.priority = 2;
    }
    pokeDecode();
}

function scheduleDecode<T>(bed: OrganBed, priority: number, run: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        decodeSlots.push({
            bed,
            priority,
            seq: decodeSeq++,
            run: () => {
                let pending: Promise<T>;
                try {
                    pending = run();
                } catch (err) {
                    reject(err);
                    return Promise.resolve();
                }
                return pending.then(resolve, reject);
            },
        });
        pokeDecode();
        void pumpDecode();
    });
}

async function pumpDecode() {
    if (decodeBusy) return;
    decodeBusy = true;
    try {
        for (;;) {
            let best = -1;
            for (let i = 0; i < decodeSlots.length; i++) {
                const slot = decodeSlots[i];
                if (focusedBed && slot.bed !== focusedBed && slot.priority < 2) continue;
                if (
                    best < 0 ||
                    slot.priority > decodeSlots[best].priority ||
                    (slot.priority === decodeSlots[best].priority && slot.seq < decodeSlots[best].seq)
                ) best = i;
            }
            if (best < 0) {
                if (decodeSlots.length === 0) break;
                await new Promise<void>((resolve) => {
                    const finish = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                    const timer = setTimeout(() => {
                        if (decodeWake === finish) decodeWake = null;
                        resolve();
                    }, 400);
                    decodeWake = finish;
                });
                continue;
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (decodeSlots.length === 0) break;
            let pick = -1;
            for (let i = 0; i < decodeSlots.length; i++) {
                const slot = decodeSlots[i];
                if (focusedBed && slot.bed !== focusedBed && slot.priority < 2) continue;
                if (
                    pick < 0 ||
                    slot.priority > decodeSlots[pick].priority ||
                    (slot.priority === decodeSlots[pick].priority && slot.seq < decodeSlots[pick].seq)
                ) pick = i;
            }
            if (pick < 0) continue;
            const [slot] = decodeSlots.splice(pick, 1);
            try { await slot.run(); } catch { /* o chamador já recebeu a falha */ }
        }
    } finally {
        decodeBusy = false;
        if (decodeSlots.length) void pumpDecode();
    }
}
