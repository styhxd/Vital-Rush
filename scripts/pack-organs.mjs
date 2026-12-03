import { spawnSync } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The loops are an exact multiple of a 20 ms Opus frame (heart 128 s,
// lung 150 s, liver 128 s). 256 kbps VBR keeps the downbeat on sample
// zero and the decoded length identical, at roughly a sixth of the WAV.
const BITRATE = '256k';
const ORGANS = [
  { dir: join('src', 'assets', 'music', 'heart'), seconds: 128 },
  { dir: join('src', 'assets', 'music', 'lung'), seconds: 150 },
  { dir: join('src', 'assets', 'music', 'liver'), seconds: 128 },
];

const ffmpeg = process.env.FFMPEG || 'ffmpeg';

function run(args, quiet = false) {
  const result = spawnSync(ffmpeg, args, { stdio: quiet ? 'pipe' : 'inherit' });
  if (result.status !== 0) {
    if (quiet && result.stderr) process.stderr.write(result.stderr);
    throw new Error(`ffmpeg failed: ${args.join(' ')}`);
  }
}

for (const organ of ORGANS) {
  const wavs = readdirSync(organ.dir).filter((name) => name.endsWith('.wav')).sort();
  const expect = organ.seconds * 48000;
  for (const name of wavs) {
    const wav = join(organ.dir, name);
    const ogg = wav.replace(/\.wav$/, '.ogg');
    run([
      '-y', '-i', wav,
      '-c:a', 'libopus',
      '-b:a', BITRATE,
      '-vbr', 'on',
      '-compression_level', '10',
      '-application', 'audio',
      '-frame_duration', '20',
      ogg,
    ]);
    const raw = join(tmpdir(), 'organ-pack.raw');
    run(['-y', '-i', ogg, '-f', 's16le', '-acodec', 'pcm_s16le', raw], true);
    const frames = statSync(raw).size / 4;
    rmSync(raw, { force: true });
    if (frames !== expect) {
      throw new Error(`${ogg} decoded to ${frames} frames, expected ${expect}`);
    }
    const wavMb = statSync(wav).size / 1048576;
    const oggMb = statSync(ogg).size / 1048576;
    rmSync(wav);
    console.log(`${ogg}  ${wavMb.toFixed(1)} MB -> ${oggMb.toFixed(2)} MB  ${organ.seconds}s exact`);
  }
}
