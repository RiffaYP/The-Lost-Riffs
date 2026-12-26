import * as THREE from 'three'
import { CONFIG } from './config.js'
import { STAGE, isPlayerOnStage } from './stage.js'
import { createRenderer, createWorld } from './world.js'
import { createPlayerRoot, PlayerController, ThirdPersonCamera, createMouseLook, loadPlayerCharacter, PlayerAnimator } from './player.js'
import { createCollectibles, checkPickups } from './collectibles.js'
import { createStage, createNPCs } from './npc.js'
import { createBoundaries } from './boundaries.js'
import { createStageAudio } from './audio.js'
import { createInput } from './input.js'
import {
  createHud,
  createControlsHint,
  createInventoryUI,
  createInteractionUI,
  createStartScreen,
  createTimerUI,
  createPauseMenu,
  createGameOverScreen,
  createWinScreen,
} from './ui.js'
import './style.css'

// ============================================================================
//  THE LOST RIFFS — bootstrap
//  Gameplay lives in the imported modules; this file only wires them together
//  and runs the frame loop.
// ============================================================================
function main() {
  const container = document.querySelector('#app')

  // --- Core ----------------------------------------------------------------
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(
    CONFIG.camera.fov,
    window.innerWidth / window.innerHeight,
    0.1,
    500,
  )
  const renderer = createRenderer(container)
  const world = createWorld(scene)
  // Physics root for the player. The GLB is attached to it asynchronously.
  const player = createPlayerRoot(scene)
  const input = createInput()

  // --- Player character (GLB + FBX animations) -----------------------------
  // Declared here, populated when the model/clips finish downloading.
  let playerAnimator = null
  loadPlayerCharacter(scene, player)
    .then(({ mixer, actions, clipsLoaded }) => {
      playerAnimator = new PlayerAnimator(mixer, actions)
      console.log(`[player] model ready with ${clipsLoaded}/4 clips`)
    })
    .catch((err) => {
      // A model failure must not brick the game: physics still runs on the
      // (invisible) root so the player can move and complete objectives.
      console.error('[player] model failed to load:', err)
    })

  // --- Collectibles + inventory UI -----------------------------------------
  const collectibles = createCollectibles(scene)
  const items = collectibles.items
  const inventoryUI = createInventoryUI(items.length)
  inventoryUI.setCollected(items) // render the initial "0 / 4"
  let objectiveComplete = false

  // --- Positional audio (listener on the camera, speaker on the stage) -----
  const stageAudio = createStageAudio(camera, scene)

  // --- Game state ----------------------------------------------------------
  // 'menu'    — start screen is up; nothing simulates, timer not started
  // 'playing' — normal gameplay
  // 'paused'  — simulation + timer + audio frozen
  // 'over'    — time ran out (game over screen)
  // 'won'     — player reached the stage in time (game over screen, win variant)
  let gameState = 'menu'

  const timerUI = createTimerUI(CONFIG.timer.totalSeconds)
  let timeRemaining = CONFIG.timer.totalSeconds

  // Quick restart = fresh page. Simplest correct way to reset all the
  // physics/audio/UI state without risking half-reset bugs.
  const restart = () => window.location.reload()

  // Tracks which NPC the player could talk to this frame (nearest in range).
  let activeNpc = null

  // The specific NPC whose dialogue is currently on screen (null when closed).
  // This is tracked separately from `activeNpc` because the nearest NPC can
  // change while a line is still open (e.g. talking to Emma, then drifting
  // toward Jason). The distance-based auto-close must always measure against
  // the NPC the player is actually speaking to.
  let dialogueNpc = null

  const startScreen = createStartScreen(async (noteEl) => {
    // Must happen inside the click handler for autoplay policies to allow it.
    gameState = 'playing'
    startScreen.hide()

    const ok = await stageAudio.unlock()
    if (!ok) {
      startScreen.setNote('')
      // Surface a visible-but-non-fatal warning.
      setTimeout(() => {
        noteEl.textContent = 'Music unavailable — game continues without audio.'
      }, 0)
    }

    timerUI.render(timeRemaining)
  })

  const pauseMenu = createPauseMenu({
    onResume: () => resume(),
    onRestart: restart,
  })

  const gameOverScreen = createGameOverScreen({ onRestart: restart })
  const winScreen = createWinScreen({ onRestart: restart })

  // Mouse look is assigned later (after the renderer + camera exist); pause()
  // above references it, so it's declared here to avoid a temporal-dead-zone
  // ReferenceError.
  let mouseLook = null

  function pause() {
    if (gameState !== 'playing') return
    gameState = 'paused'
    input.clearMovement()
    stageAudio.setPaused(true)
    // Release the pointer lock so the player gets their cursor back to click
    // Resume. (Esc alone is reserved for the pause toggle.)
    mouseLook?.release()
    pauseMenu.show()
  }

  function resume() {
    if (gameState !== 'paused') return
    gameState = 'playing'
    // Drop any keys held during the pause so the player doesn't lurch forward
    // the instant we resume (the keydown fired while the game was frozen).
    input.clearMovement()
    stageAudio.setPaused(false)
    pauseMenu.hide()
    // Reset the frame clock so the paused duration isn't added as one huge dt.
    timer.update(performance.now())
    timer.getDelta()
  }

  function triggerGameOver() {
    if (gameState === 'over') return
    gameState = 'over'
    input.clearMovement()
    stageAudio.setPaused(true)
    interactionUI.hideDialogue()
    dialogueNpc = null
    interactionUI.setPromptVisible(false)
    gameOverScreen.show()
  }

  function triggerWin() {
    if (gameState === 'won') return
    gameState = 'won'
    // Freeze everything that was running: movement, countdown, and music.
    // The timer stops advancing because tickTimer() only runs while
    // gameState === 'playing', but we also stop audio explicitly.
    input.clearMovement()
    stageAudio.setPaused(true)
    interactionUI.hideDialogue()
    dialogueNpc = null
    interactionUI.setPromptVisible(false)
    winScreen.show()
  }

  // --- NPCs (need the total gear count to know when Jason stands down) -----
  createStage(scene)
  const npcSystem = createNPCs(scene, items.length)
  const interactionUI = createInteractionUI()
  const gearCount = () => items.filter((i) => i.collected).length

  // --- Invisible boundaries (map edges + stage + solid props) --------------
  const boundaries = createBoundaries(world.propBoxes)

  // NPCs contribute a radial pushback pass to the player's movement.
  const controller = new PlayerController(player, input, camera, [
    (position) => npcSystem.resolveCollision(position),
  ])
  // Block movement through the invisible walls.
  controller.walls = boundaries

  // Orbital camera: its yaw defines "forward" for camera-relative WASD.
  const followCamera = new ThirdPersonCamera(camera, player)
  controller.orbitCamera = followCamera

  // Mouse look (pointer lock + drag fallback), only while actually playing.
  // When the browser drops the pointer lock (which is what pressing Esc does
  // while locked), we treat that as the pause intent — so Esc still pauses.
  mouseLook = createMouseLook(
    renderer.domElement,
    followCamera,
    () => gameState === 'playing',
    () => {
      if (gameState === 'playing') pause()
    },
  )

  const hud = createHud()
  createControlsHint()

  // Keep the camera's aspect in sync with the window (renderer fires resize).
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
  })

  // --- Animation loop ------------------------------------------------------
  // THREE.Timer (replaces the deprecated THREE.Clock) — call update() before
  // getDelta() each frame so the delta is measured consistently.
  const timer = new THREE.Timer()
  let hudTimer = 0
  let elapsed = 0

  function animate(timestamp) {
    requestAnimationFrame(animate)

    timer.update(timestamp)
    // Clamp dt so a background tab (or a breakpoint) can't teleport the player.
    const dt = Math.min(timer.getDelta(), 0.05)

    // --- Global controls that work in every state -------------------------
    // Pause toggle is handled before the state gate so Esc/P can un-pause.
    if (input.consumePause()) {
      if (gameState === 'playing') pause()
      else if (gameState === 'paused') resume()
    }

    // Drain input flags every frame so a press made during a menu doesn't
    // "leak" into gameplay once we resume.
    const interactNow = input.consumeInteract()

    if (gameState === 'playing') {
      applyKeyboardCameraLook(dt)
      simulate(dt, interactNow)
      tickTimer(dt)
      updateNpcAnimations(dt)
    } else if (gameState === 'menu' || gameState === 'paused') {
      // Keep the camera smooth while menus are up, but freeze the world.
      followCamera.update(dt)
    }

    renderer.render(scene, camera)
  }

  /**
   * Update all NPC AnimationMixers each frame so their Idle animations play.
   */
  function updateNpcAnimations(dt) {
    if (!npcSystem) return
    for (const npc of npcSystem.npcs) {
      const mixer = npc.mesh?.userData?.mixer
      if (mixer) mixer.update(dt)
    }
  }

  /**
   * Arrow-left / arrow-right rotate the camera horizontally. This is the
   * no-mouse fallback. Because WASD is camera-relative, this also steers the
   * player's movement — exactly like a mouse turn.
   */
  function applyKeyboardCameraLook(dt) {
    const keys = input.state
    const yawInput =
      Number(keys.cameraLeft) - Number(keys.cameraRight)
    if (yawInput !== 0) {
      followCamera.addYaw(yawInput * CONFIG.camera.keyboardYawSpeed * dt)
    }
  }

  // --- Countdown ----------------------------------------------------------
  function tickTimer(dt) {
    if (timeRemaining <= 0) return
    timeRemaining = Math.max(0, timeRemaining - dt)
    timerUI.render(timeRemaining)

    if (timeRemaining === 0) triggerGameOver()
  }

  // --- Gameplay simulation (only runs while playing) ----------------------
  function simulate(dt, interactNow) {
    elapsed += dt

    // Resolve NPC solidity BEFORE moving, so the collision pass sees the
    // current gear count on the same frame a pickup happens.
    npcSystem.updateColliders(gearCount())

    controller.update(dt)
    followCamera.update(dt)

    // --- Player animation state machine --------------------------------
    if (playerAnimator) {
      const speed = Math.hypot(controller.velocity.x, controller.velocity.z)
      playerAnimator.update({
        moving: speed > 0.15,
        sprinting: input.state.sprint && speed > CONFIG.movement.walkSpeed * 0.5,
        speed,
        grounded: controller.onGround,
        justJumped: controller.justJumped === true,
        verticalVelocity: controller.verticalVelocity,
      })
      // mixer.update(delta) — advances every playing action.
      playerAnimator.tick(dt)
    }
    // Consume the one-frame jump flag.
    controller.justJumped = false

    // Spin + bob the collectibles, then test for pickups.
    collectibles.animate(elapsed, dt)
    const pickedUp = checkPickups(items, player.position, CONFIG.collectibles.pickupRadius)
    if (pickedUp.length > 0) {
      for (const item of pickedUp) {
        item.collected = true
        scene.remove(item.mesh)
        // Dispose geometry/materials so the GPU memory is actually freed.
        item.mesh.traverse((child) => {
          if (!child.isMesh) return
          child.geometry.dispose()
          child.material.dispose()
        })
      }

      inventoryUI.setCollected(items)

      const found = items.filter((i) => i.collected).length
      if (found === items.length && !objectiveComplete) {
        objectiveComplete = true
        // Gives the player 5s to read the objective update.
        inventoryUI.notify('All gear collected! Head to the stage!', 5000)
      } else {
        // Pickup notification: top-right, auto-clears after 2 seconds.
        const names = pickedUp.map((i) => i.label).join(', ')
        inventoryUI.notify(`Picked up: ${names}`, 2000)
      }
    }

    // --- NPC proximity + interaction --------------------------------------
    activeNpc = npcSystem.getNearest(player.position)

    // Distance-based auto-close: if a dialogue is open and the player has
    // walked beyond `dialogueRadius` from the NPC they're speaking to, hide it
    // and clear the interaction state. Runs every frame (no timers involved).
    if (dialogueNpc && interactionUI.isDialogueOpen()) {
      const dx = player.position.x - dialogueNpc.mesh.position.x
      const dz = player.position.z - dialogueNpc.mesh.position.z
      const distSq = dx * dx + dz * dz
      const maxDist = CONFIG.npc.dialogueRadius
      if (distSq > maxDist * maxDist) {
        interactionUI.hideDialogue()
        dialogueNpc = null
      }
    }

    // Prompt only when there's someone to talk to and no dialogue is showing.
    interactionUI.setPromptVisible(
      activeNpc !== null && !interactionUI.isDialogueOpen(),
    )

    // `interactNow` was consumed in animate() so it works in any state.
    if (interactNow) {
      if (interactionUI.isDialogueOpen()) {
        interactionUI.hideDialogue()
        dialogueNpc = null
      } else if (activeNpc) {
        const gear = gearCount()
        const line = activeNpc.getDialogue(gear, items.length)
        interactionUI.showDialogue(activeNpc.name, activeNpc.role, line)
        // Remember who we're talking to so the distance check targets them.
        dialogueNpc = activeNpc

        // Jason stands down only when the player has every piece of gear.
        if (
          activeNpc.id === 'jason' &&
          gear >= items.length &&
          !activeNpc.hasSteppedAside
        ) {
          npcSystem.stepAside(activeNpc, 2.2, player.position)
        }
      }
    }

    // WIN: the player is standing on the stage AND has every piece of gear.
    // (Getting there requires the bouncer to step aside, which itself requires
    // all gear — so this can only happen legitimately.)
    if (
      gameState === 'playing' &&
      gearCount() >= items.length &&
      isPlayerOnStage(player.position)
    ) {
      triggerWin()
    }

    // Keep the sun's shadow frustum centred on the player.
    world.sun.target.position.copy(player.position)
    world.sun.position.copy(player.position).add(new THREE.Vector3(18, 26, 12))

    // Cheap HUD update ~5 times a second (not every frame).
    hudTimer += dt
    if (hudTimer > 0.2) {
      hudTimer = 0
      const speed = Math.hypot(controller.velocity.x, controller.velocity.z)
      hud.textContent = `Speed ${speed.toFixed(1)} u/s · ${
        controller.onGround ? 'Grounded' : 'Airborne'
      }`
    }
  }

  timerUI.render(timeRemaining)
  animate()

  // Expose for debugging in the browser console.
  window.game = {
    scene,
    camera,
    renderer,
    player,
    controller,
    followCamera,
    boundaries,
    mouseLook,
    get playerAnimator() {
      return playerAnimator
    },
    collectibles,
    inventoryUI,
    npcSystem,
    interactionUI,
    stageAudio,
    timerUI,
    pauseMenu,
    gameOverScreen,
    winScreen,
    startScreen,
    get state() {
      return gameState
    },
    get timeRemaining() {
      return timeRemaining
    },
    pause,
    resume,
    triggerGameOver,
    triggerWin,
    /** Test hook: jump the clock to a given number of seconds. */
    setTimeRemaining(seconds) {
      timeRemaining = Math.max(0, seconds)
      timerUI.render(timeRemaining)
    },
    get activeNpc() {
      return activeNpc
    },
    get dialogueNpc() {
      return dialogueNpc
    },
    gearCount,
  }
}

main()
