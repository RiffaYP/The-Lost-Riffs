import * as THREE from 'three'
import { CONFIG } from './config.js'
import { STAGE } from './stage.js'

// ---------------------------------------------------------------------------
// Positional audio: listener on the camera + emitter on the stage
// ---------------------------------------------------------------------------
/**
 * Attaches an AudioListener to the camera and a looping PositionalAudio
 * emitter on the stage (so the "music" comes from where the band plays).
 *
 * Browsers block audio until a user gesture, so playback only starts once
 * unlock() is called from a click (the Start button). Before that, the
 * emitter exists but is silent.
 */
export function createStageAudio(camera, scene) {
  const cfg = CONFIG.audio

  // The listener lives on the camera so positional panning follows the view.
  const listener = new THREE.AudioListener()
  camera.add(listener)

  const sound = new THREE.PositionalAudio(listener)
  sound.setRefDistance(cfg.refDistance)
  sound.setMaxDistance(cfg.maxDistance)
  sound.setRolloffFactor(cfg.rolloffFactor)
  sound.setDistanceModel('inverse')
  sound.setVolume(cfg.volume)
  sound.setLoop(cfg.loop)

  // Anchor the speaker on the stage, at roughly head height.
  const speakers = new THREE.Object3D()
  speakers.position.set(STAGE.center.x, 2.0, STAGE.center.z)
  scene.add(speakers)
  speakers.add(sound)

  const loader = new THREE.AudioLoader()
  let loadPromise = null
  let started = false

  // Kick off the download immediately; we just don't play it yet.
  loadPromise = new Promise((resolve) => {
    loader.load(
      cfg.trackUrl,
      // Decoding can be slow, so we resolve with the buffer once it's ready.
      (loaded) => resolve(loaded),
      undefined,
      (err) => {
        // Missing/undecodable file must not break the game.
        console.warn(`[audio] failed to load ${cfg.trackUrl}`, err)
        resolve(null)
      },
    )
  })

  return {
    listener,
    sound,
    /** Resolves with the decoded buffer (or null on failure). */
    whenReady: () => loadPromise,

    /**
     * Must be called from a user gesture (click/keypress). Resumes the
     * AudioContext and starts the track. Safe to call more than once.
     */
    async unlock() {
      // Resume the underlying context (required by autoplay policies).
      if (listener.context.state === 'suspended') {
        await listener.context.resume()
      }

      const buf = await loadPromise
      if (!buf) return false

      if (!started) {
        sound.setBuffer(buf)
        sound.play()
        started = true
      }
      return true
    },

    /** Play/pause without losing position (used by the pause menu). */
    setPaused(paused) {
      if (!started) return
      if (paused) {
        if (sound.isPlaying) sound.pause()
      } else if (sound.buffer && !sound.isPlaying) {
        sound.play()
      }
    },

    isStarted: () => started,
    /** Reports the current distance-based gain for tests/debugging. */
    debugGain(playerPosition) {
      const p = sound.getWorldPosition(new THREE.Vector3())
      const dist = p.distanceTo(playerPosition)
      // Mirrors Web Audio's `inverse` distance model.
      const clamped = THREE.MathUtils.clamp(dist, cfg.refDistance, cfg.maxDistance)
      const gain =
        cfg.refDistance /
        (cfg.refDistance + cfg.rolloffFactor * (clamped - cfg.refDistance))
      return { distance: dist, gain }
    },
  }
}
