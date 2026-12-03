import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 135 BPM, 72 bars. The bounce runs to 143.58s and the notes stop at 132.2s.
// The next bar count that is also an exact 20 ms Opus frame is 81 (144s),
// which would loop twelve seconds of silence. 72 bars is 128s, the same
// clock as the heart, and the downbeat stays on sample zero.
const srcDir = 'C:\\Users\\styhx\\OneDrive\\Área de Trabalho\\Fígado-20261203T132232Z-1-001\\Fígado';
const outDir = join(process.cwd(), 'src', 'assets', 'music', 'liver');
const SR = 48000;
const BPM = 135;
const LOOP_BEATS = 288;
const LOOP_FRAMES = Math.round((SR * 60 * LOOP_BEATS) / BPM);

if (LOOP_FRAMES !== 6144000) throw new Error('loop is not 128s at 135');
if (LOOP_FRAMES / SR !== 128) throw new Error('loop drifted');
if ((SR * 60) / BPM * LOOP_BEATS !== LOOP_FRAMES) throw new Error('beat is not an integer sample');

const NAMES = [
  'FIGADO nivel 1.wav',
  'FIGADO nível 2 baixo certo.wav',
  'FIGADO nível3 teclado.wav',
  'FIGADO nível 4 fx.wav',
  'FIGADO nivel 5 drums.wav',
];

mkdirSync(outDir, { recursive: true });

function dataOffset(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'data') return body;
    off = body + size + (size % 2);
  }
  throw new Error('no data chunk');
}

for (let n = 1; n <= 5; n++) {
  const buf = readFileSync(join(srcDir, NAMES[n - 1]));
  const data = dataOffset(buf);
  const frames = LOOP_FRAMES;
  const available = Math.floor((buf.length - data) / 4);
  if (available < frames) throw new Error(`${NAMES[n - 1]} is shorter than 128s`);
  const fade = Math.round(0.012 * SR);
  const out = Buffer.alloc(44 + frames * 4);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + frames * 4, 4);
  out.write('WAVE', 8);
  out.write('fmt ', 12);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(SR, 24);
  out.writeUInt32LE(SR * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(frames * 4, 40);

  let peak = 0;
  for (let i = 0; i < frames; i++) {
    let g = 1;
    if (i >= frames - fade) {
      const p = (frames - i) / fade;
      g = 0.5 - 0.5 * Math.cos(Math.PI * p);
    }
    for (let c = 0; c < 2; c++) {
      const raw = buf.readInt16LE(data + (i * 2 + c) * 2);
      const q = g === 1
        ? raw
        : Math.max(-32768, Math.min(32767, Math.round(raw * g)));
      if (Math.abs(q) > peak) peak = Math.abs(q);
      out.writeInt16LE(q, 44 + (i * 2 + c) * 2);
    }
  }
  const file = join(outDir, `nivel-0${n}.wav`);
  writeFileSync(file, out);
  console.log(`nivel 0${n}`, out.length, 'peak', peak);
}
