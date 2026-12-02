import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const srcDir = 'C:\\Users\\styhx\\OneDrive\\Área de Trabalho\\Coração-20261202T121208Z-1-001\\Coração';
const outDir = join(process.cwd(), 'src', 'assets', 'music', 'heart');
const SR = 44100;
const BEAT_SAMPLES = (SR * 60) / 135;
const LOOP_BEATS = 288;
const LOOP_FRAMES = BEAT_SAMPLES * LOOP_BEATS;

if (BEAT_SAMPLES !== 19600) throw new Error('beat is not an integer sample');
if (LOOP_FRAMES !== 5644800) throw new Error('loop length drifted');
if (LOOP_FRAMES / SR !== 128) throw new Error('loop is not 128s');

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

function read24(buf, byte) {
  let v = buf[byte] | (buf[byte + 1] << 8) | (buf[byte + 2] << 16);
  if (v & 0x800000) v |= ~0xffffff;
  return v / 8388608;
}

for (let n = 1; n <= 5; n++) {
  const name = `coraçao nivel 0${n}.wav`;
  const buf = readFileSync(join(srcDir, name));
  const data = dataOffset(buf);
  const frames = LOOP_FRAMES;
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
      let s = read24(buf, data + (i * 2 + c) * 3) * g;
      const dither = (Math.random() + Math.random() - 1) * (1 / 32768);
      s = Math.max(-1, Math.min(1, s + dither));
      const q = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
      if (Math.abs(q) > peak) peak = Math.abs(q);
      out.writeInt16LE(q, 44 + (i * 2 + c) * 2);
    }
  }
  const file = join(outDir, `nivel-0${n}.wav`);
  writeFileSync(file, out);
  console.log(`nivel 0${n}`, out.length, 'peak', peak);
}
