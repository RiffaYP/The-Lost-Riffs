// Generates a short looping music placeholder as public/track.mp3.
// Not a real song — just a recognisable riff so positional audio is testable.
//
// Only needed to regenerate the placeholder. Run with:
//   npm install --no-save lamejs
//   node scripts/gen-track.mjs
// (lamejs is intentionally not a project dependency; drop your real track.mp3
//  into public/ and you never need this script.)
import { writeFileSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

// lamejs's modular source doesn't define its own globals in Node, but the
// bundled lame.min.js does. Evaluate that bundle in a VM context to get a
// working Mp3Encoder.
const require = createRequire(import.meta.url)
const bundlePath = require.resolve('lamejs/lame.min.js')
const sandbox = { window: {}, self: {}, console }
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(readFileSync(bundlePath, 'utf8'), sandbox)
// The bundle exposes `lamejs` as a callable factory with .Mp3Encoder on it.
const lamejs = sandbox.lamejs
if (!lamejs || typeof lamejs.Mp3Encoder !== 'function') {
  throw new Error('could not obtain Mp3Encoder from lame.min.js')
}

const SR = 44100
const BPM = 110
const BEAT = 60 / BPM
const BARS = 8
const BEATS = BARS * 4
const DURATION = BEATS * BEAT // ~17.5s

const totalSamples = Math.floor(SR * DURATION)
const left = new Float32Array(totalSamples)
const right = new Float32Array(totalSamples)

// Simple note helper: plucked-ish tone with rapid decay (sawtooth-ish).
function addNote(buf, startSec, durSec, freq, amp, pan = 0) {
  const start = Math.floor(startSec * SR)
  const len = Math.floor(durSec * SR)
  for (let i = 0; i < len; i++) {
    const idx = start + i
    if (idx >= buf.length) break
    const t = i / SR
    const env = Math.exp(-3.5 * (t / durSec)) // exponential decay
    // Sawtooth-ish: fundamental + harmonics for a guitar-ish edge.
    const phase = 2 * Math.PI * freq * t
    let s = 0
    s += Math.sin(phase) * 0.6
    s += Math.sin(phase * 2) * 0.25
    s += Math.sin(phase * 3) * 0.12
    s *= env * amp
    // Equal-power pan
    const l = Math.cos(((pan + 1) / 2) * Math.PI * 0.5)
    const r = Math.sin(((pan + 1) / 2) * Math.PI * 0.5)
    buf[idx] += s * l
    buf[idx] += s * r
  }
}

function noteFreq(n) {
  // MIDI note -> Hz
  return 440 * Math.pow(2, (n - 69) / 12)
}

// Chord progression: Am - F - C - G (i - VI - III - VII), 2 bars each.
const progression = [
  [45, 48, 52], // Am  (A2 C3 E3)
  [41, 45, 48], // F   (F2 A2 C3)
  [48, 52, 55], // C   (C3 E3 G3)
  [43, 47, 50], // G   (G2 B2 D3)
]

// Riff pattern per bar (scale degrees as midi offsets, -1 = rest), quarter notes.
const RHYTHM = [0, 0, 2, 1, 0, 0, 2, 1]

const barsPerChord = 2
for (let bar = 0; bar < BARS; bar++) {
  const chord = progression[Math.floor(bar / barsPerChord) % progression.length]

  // Pad: sustained chord tone across the bar (low amplitude).
  for (const n of chord) {
    addNote(left, bar * 4 * BEAT, 4 * BEAT, noteFreq(n), 0.05, 0)
  }

  // Riff: eighth-note driven arpeggio over the chord.
  for (let step = 0; step < 8; step++) {
    const token = RHYTHM[step]
    const note = chord[token % chord.length] + 12 // up an octave
    addNote(left, bar * 4 * BEAT + step * 0.5 * BEAT, 0.45 * BEAT, noteFreq(note), 0.16, 0.15)
  }

  // Bass on beats 1 and 3.
  for (const beat of [0, 2]) {
    addNote(left, bar * 4 * BEAT + beat * BEAT, 1.0 * BEAT, noteFreq(chord[0] - 12), 0.22, -0.1)
  }
}

// A kick-ish thump on each beat for pulse (noise burst + low sine).
for (let b = 0; b < BEATS; b++) {
  const start = Math.floor(b * BEAT * SR)
  const len = Math.floor(0.12 * SR)
  for (let i = 0; i < len; i++) {
    const idx = start + i
    if (idx >= totalSamples) break
    const t = i / SR
    const env = Math.exp(-28 * t)
    const s = Math.sin(2 * Math.PI * (60 - 30 * t) * t) * env * 0.5
    left[idx] += s
  }
}

// Normalise and separate into L/R (we wrote mono-ish into `left`).
let peak = 0
for (let i = 0; i < totalSamples; i++) peak = Math.max(peak, Math.abs(left[i]))
const gain = peak > 0 ? 0.85 / peak : 1

const L = new Int16Array(totalSamples)
const R = new Int16Array(totalSamples)
for (let i = 0; i < totalSamples; i++) {
  // Small stereo widening: slight delay on right channel.
  const delay = Math.floor(0.008 * SR)
  const rSample = i - delay >= 0 ? left[i - delay] : 0
  L[i] = Math.max(-32768, Math.min(32767, Math.round(left[i] * gain * 32767)))
  R[i] = Math.max(-32768, Math.min(32767, Math.round(rSample * gain * 32767)))
}

const encoder = new lamejs.Mp3Encoder(2, SR, 128)
const chunks = []
const BLOCK = 1152
for (let i = 0; i < totalSamples; i += BLOCK) {
  const l = L.subarray(i, i + BLOCK)
  const r = R.subarray(i, i + BLOCK)
  const buf = encoder.encodeBuffer(l, r)
  if (buf.length > 0) chunks.push(Buffer.from(buf))
}
const end = encoder.flush()
if (end.length > 0) chunks.push(Buffer.from(end))

const mp3 = Buffer.concat(chunks)
writeFileSync('public/track.mp3', mp3)
console.log(`wrote public/track.mp3 (${(mp3.length / 1024).toFixed(1)} KB, ${DURATION.toFixed(1)}s)`)
