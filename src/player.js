import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { CONFIG } from './config.js'
import { dampAngle } from './utils.js'

// ---------------------------------------------------------------------------
// Player physics root
// ---------------------------------------------------------------------------
// A plain, empty Group that all physics/collision operates on. The GLB
// character is loaded asynchronously and parented to this node, so gameplay
// logic never has to wait for (or care about) the model.
export function createPlayerRoot(scene) {
  const player = new THREE.Group()
  player.name = 'Player'
  player.position.copy(CONFIG.player.startPosition)
  // Both Tripo and Mixamo characters face +Z natively. Spawn facing -Z so the
  // player starts with their back to the camera (matching NPC_DEFS: 0=+Z, PI=-Z).
  player.rotation.y = Math.PI
  scene.add(player)
  return player
}

// ---------------------------------------------------------------------------
// PlayerController — movement, gravity, jumping, floor collision
// ---------------------------------------------------------------------------
export class PlayerController {
  constructor(player, input, camera, collisionResolvers = []) {
    this.player = player
    this.input = input
    this.camera = camera

    // Optional orbital camera. When present its yaw drives movement direction,
    // guaranteeing WASD stays relative to where the player is looking even
    // before the camera has finished smoothing to a new angle.
    this.orbitCamera = null

    // Extra collision passes run after movement (e.g. NPC pushback). Each
    // resolver receives the player's position vector and may mutate it.
    this.collisionResolvers = collisionResolvers

    // Optional invisible-wall system (createBoundaries()).
    this.walls = null

    this.velocity = new THREE.Vector3()
    this.verticalVelocity = 0
    this.onGround = true
    this.justJumped = false
    this.coyoteTimer = 0
    this.jumpBufferTimer = 0

    // Scratch vectors (reused each frame to avoid garbage collection churn).
    this._forward = new THREE.Vector3()
    this._right = new THREE.Vector3()
    this._moveDir = new THREE.Vector3()
    this._targetVelocity = new THREE.Vector3()
    this._up = new THREE.Vector3(0, 1, 0)
  }

  update(dt) {
    this._updateHorizontalMovement(dt)
    this._updateVerticalMovement(dt)
    this._applyGravityAndFloorCollision(dt)
    this._resolveExternalCollisions()
  }

  /** Runs dynamic colliders (NPCs etc.) after the integrate step. */
  _resolveExternalCollisions() {
    for (const resolve of this.collisionResolvers) {
      const hit = resolve(this.player.position)
      if (hit) {
        // The resolver pushed us back — zero the velocity component that was blocked.
        // We don't know which axis was affected, so we conservatively zero both
        // horizontal components to prevent sticking/jittering.
        this.velocity.x = 0
        this.velocity.z = 0
      }
    }
  }

  // --- Horizontal: camera-relative WASD ------------------------------------
  _updateHorizontalMovement(dt) {
    const { movement: moveCfg } = CONFIG
    const keys = this.input.state

    // Forward is derived from the camera's current orbit yaw. Using the
    // camera's own forward vector (rather than a fixed axis) is what makes
    // W always mean "away from the camera".
    if (this.orbitCamera) {
      this.orbitCamera.getFlatForward(this._forward)
    } else {
      this.camera.getWorldDirection(this._forward)
      this._forward.y = 0
      this._forward.normalize()
    }

    this._right.crossVectors(this._forward, this._up)
    this._right.normalize()

    // Accumulate input direction in the camera's local frame.
    this._moveDir.set(0, 0, 0)
    const forwardInput = Number(keys.forward) - Number(keys.backward)
    const rightInput = Number(keys.right) - Number(keys.left)

    this._moveDir
      .addScaledVector(this._forward, forwardInput)
      .addScaledVector(this._right, rightInput)

    const isMoving = this._moveDir.lengthSq() > 0.0001
    if (isMoving) this._moveDir.normalize()

    // Pick target speed based on sprint state.
    const targetSpeed = keys.sprint
      ? moveCfg.sprintSpeed
      : moveCfg.walkSpeed

    this._targetVelocity.copy(this._moveDir).multiplyScalar(targetSpeed)

    // Smoothly approach the target velocity. We use a higher rate to speed up
    // than to slow down, giving a responsive but not slidey feel.
    const rate = isMoving ? moveCfg.acceleration : moveCfg.deceleration
    const blend = 1 - Math.exp(-rate * dt) // Frame-rate independent lerp
    this.velocity.x = THREE.MathUtils.lerp(
      this.velocity.x,
      this._targetVelocity.x,
      blend,
    )
    this.velocity.z = THREE.MathUtils.lerp(
      this.velocity.z,
      this._targetVelocity.z,
      blend,
    )

    // Turn the model to face the direction of travel.
    // Model native forward is +Z (atan2(x, z): 0=+Z, PI=-Z, +PI/2=+X, -PI/2=-X).
    if (isMoving) {
      const targetYaw = Math.atan2(this._moveDir.x, this._moveDir.z)
      this.player.rotation.y = dampAngle(
        this.player.rotation.y,
        targetYaw,
        moveCfg.turnSpeed,
        dt,
      )
    }
  }

  // --- Vertical: jump input with coyote time + input buffering --------------
  _updateVerticalMovement(dt) {
    const { jump: jumpCfg } = CONFIG

    // Timers tick down every frame.
    this.coyoteTimer = Math.max(0, this.coyoteTimer - dt)
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt)

    if (this.onGround) {
      this.coyoteTimer = jumpCfg.coyoteTime
      // Kill tiny downward velocity from the previous landing.
      if (this.verticalVelocity < 0) this.verticalVelocity = 0
    }

    if (this.input.consumeJump()) {
      this.jumpBufferTimer = jumpCfg.jumpBufferTime
    }

    // Only jump if we have a buffered press AND we are (or just were) grounded.
    const canJump = this.coyoteTimer > 0 && this.jumpBufferTimer > 0
    if (canJump) {
      // Derive launch velocity from the desired peak height:
      //   v = sqrt(2 * |gravity| * height)
      this.verticalVelocity = Math.sqrt(
        2 * Math.abs(jumpCfg.gravity) * jumpCfg.jumpHeight,
      )
      this.onGround = false
      this.coyoteTimer = 0
      this.jumpBufferTimer = 0
      // One-frame flag so the animator knows to fire the Jumping clip.
      this.justJumped = true
    }
  }

  _applyGravityAndFloorCollision(dt) {
    const { jump: jumpCfg } = CONFIG

    // 1. Integrate gravity.
    this.verticalVelocity += jumpCfg.gravity * dt

    // 2. Move horizontally along the current velocity.
    const prevX = this.player.position.x
    const prevZ = this.player.position.z
    this.player.position.x += this.velocity.x * dt
    this.player.position.z += this.velocity.z * dt

    // 3. Move vertically.
    this.player.position.y += this.verticalVelocity * dt

    // 4. Resolve floor collision: the player's feet rest at y = 0.
    if (this.player.position.y <= 0) {
      this.player.position.y = 0
      this.verticalVelocity = 0
      this.onGround = true
    } else {
      this.onGround = false
    }

    // 5. Resolve invisible walls. If a wall corrected our position, we also
    //    zero the velocity component that drove us into it — otherwise the
    //    player would "stick" or jitter along the wall surface.
    if (this.walls) {
      const hit = this.walls.resolve(this.player.position, CONFIG.player.radius)
      if (hit) {
        const movedX = this.player.position.x - prevX
        const movedZ = this.player.position.z - prevZ
        // If the wall blocked X, drop horizontal X velocity; same for Z.
        if (Math.abs(movedX) < Math.abs(this.velocity.x * dt) - 1e-6) {
          this.velocity.x = 0
        }
        if (Math.abs(movedZ) < Math.abs(this.velocity.z * dt) - 1e-6) {
          this.velocity.z = 0
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// ThirdPersonCamera — orbital third-person camera
// ---------------------------------------------------------------------------
// The camera orbits the player on a sphere defined by `yaw` (horizontal) and
// `pitch` (vertical). Yaw/pitch are the ONLY inputs to camera direction; the
// player's movement reads its forward vector from this camera each frame, so
// WASD is automatically camera-relative.
//
// Pitch is clamped to [minPitch, maxPitch] so the camera can never dip under
// the floor or flip into a fully top-down view.
// ---------------------------------------------------------------------------
export class ThirdPersonCamera {
  constructor(camera, target) {
    const cfg = CONFIG.camera
    this.camera = camera
    this.target = target

    // --- Desired (input) orientation ---------------------------------------
    // `yaw` = 0 places the camera behind the player looking toward -Z, which
    // matches the old fixed-chase framing.
    this.yaw = 0
    this.pitch = cfg.initialPitch

    // --- Smoothed orientation the camera actually renders with -------------
    this._smoothYaw = this.yaw
    this._smoothPitch = this.pitch

    this._smoothedTargetPosition = target.position.clone()

    this._desiredPosition = new THREE.Vector3()
    this._desiredLookAt = new THREE.Vector3()
    this._currentLookAt = new THREE.Vector3()
    // Offset of the camera from the orbit centre, before smoothing.
    this._offset = new THREE.Vector3()

    this.snap()
  }

  /** Clamp pitch into the allowed band (floor-safe, not top-down). */
  _clampPitch(p) {
    const cfg = CONFIG.camera
    return THREE.MathUtils.clamp(p, cfg.minPitch, cfg.maxPitch)
  }

  /** Apply mouse delta (pixels) to the orbit angles. */
  addMouseDelta(dx, dy) {
    const cfg = CONFIG.camera
    this.yaw -= dx * cfg.mouseSensitivity
    this.pitch = this._clampPitch(this.pitch + dy * cfg.mouseSensitivity)
  }

  /** Apply keyboard yaw (radians, already scaled by dt). */
  addYaw(deltaYaw) {
    this.yaw += deltaYaw
  }

  /**
   * Computes the world-space offset from the orbit centre for the current
   * (smoothed) yaw/pitch. Sphere maths:
   *   x =  sin(yaw) * cos(pitch) * distance
   *   y =  sin(pitch)           * distance
   *   z =  cos(yaw) * cos(pitch) * distance
   * At yaw=0, pitch=0 this gives (0, 0, +distance) = behind the player.
   */
  _computeOffset(out, yaw, pitch) {
    const d = CONFIG.camera.distance
    const cosP = Math.cos(pitch)
    return out.set(
      Math.sin(yaw) * cosP * d,
      Math.sin(pitch) * d,
      Math.cos(yaw) * cosP * d,
    )
  }

  /** Snap camera straight to its ideal spot (used on start and on teleport). */
  snap() {
    const cfg = CONFIG.camera
    this._smoothYaw = this.yaw
    this._smoothPitch = this.pitch

    this._smoothedTargetPosition.copy(this.target.position)

    this._computeOffset(this._offset, this._smoothYaw, this._smoothPitch)
    this._desiredPosition.copy(this._smoothedTargetPosition).add(this._offset)
    // Never let the camera go below a small floor clearance.
    this._desiredPosition.y = Math.max(this._desiredPosition.y, cfg.lookAtHeight)
    this.camera.position.copy(this._desiredPosition)

    this._currentLookAt
      .copy(this.target.position)
      .add(new THREE.Vector3(0, cfg.lookAtHeight, 0))
    this.camera.lookAt(this._currentLookAt)
  }

  /**
   * The direction the camera is looking, flattened onto the XZ plane.
   * PlayerController uses this as its "forward" for camera-relative movement.
   * Returns a normalized Vector3 with y = 0 (or null if degenerate).
   */
  getFlatForward(out) {
    // Forward is the inverse of the orbit offset direction (camera -> player).
    out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw))
    if (out.lengthSq() < 1e-8) return null
    return out.normalize()
  }

  update(dt) {
    const cfg = CONFIG.camera

    // Smooth the orbit angles toward their targets (mouse/keys set the target).
    const yawBlend = 1 - Math.exp(-cfg.yawSmoothing * dt)
    const pitchBlend = 1 - Math.exp(-cfg.pitchSmoothing * dt)
    this._smoothYaw += (this.yaw - this._smoothYaw) * yawBlend
    this._smoothPitch += (this.pitch - this._smoothPitch) * pitchBlend

    // Smoothly follow the player's position.
    const posBlend = 1 - Math.exp(-cfg.positionLerp * dt)
    this._smoothedTargetPosition.lerp(this.target.position, posBlend)

    // Place the camera on the orbit sphere around the player.
    this._computeOffset(this._offset, this._smoothYaw, this._smoothPitch)
    this._desiredPosition
      .copy(this._smoothedTargetPosition)
      .add(this._offset)
      // Floor clearance: the camera should never clip into/under the ground.
      .setY(Math.max(this._smoothedTargetPosition.y + this._offset.y, cfg.lookAtHeight * 0.6))

    this.camera.position.lerp(this._desiredPosition, posBlend)

    // Smooth the look-at target too for a softer feel.
    this._desiredLookAt
      .copy(this._smoothedTargetPosition)
      .add(new THREE.Vector3(0, cfg.lookAtHeight, 0))
    const lookBlend = 1 - Math.exp(-cfg.lookLerp * dt)
    this._currentLookAt.lerp(this._desiredLookAt, lookBlend)
    this.camera.lookAt(this._currentLookAt)
  }
}

// ---------------------------------------------------------------------------
// Mouse look — pointer lock with a drag fallback
// ---------------------------------------------------------------------------
// Two ways to rotate the camera, so it works on every setup:
//   A. POINTER LOCK (preferred): click the canvas -> cursor is captured and
//      raw mouse movement rotates the camera, FPS-style.
//   B. DRAG FALLBACK: if pointer lock is unavailable or denied, hold the left
//      mouse button and drag to rotate.
//
// IMPORTANT: Esc is reserved for PAUSE, so we never rely on Esc to release the
// pointer lock. Instead, RIGHT-CLICK (or middle-click) releases it. Browsers
// also release the lock automatically on Esc — that's fine, the game still
// pauses; the player can re-lock by clicking the canvas again.
// ---------------------------------------------------------------------------
export function createMouseLook(canvas, orbitCamera, isEnabled, onLockReleased) {
  let dragging = false
  let lastX = 0
  let lastY = 0
  let usingPointerLock = false
  // Set when WE drop the lock deliberately (e.g. pause, right-click), so the
  // resulting pointerlockchange doesn't bounce back into another pause.
  let suppressReleaseCallback = false

  const isLocked = () =>
    document.pointerLockElement === canvas || usingPointerLock

  // --- Pointer lock path ---------------------------------------------------
  function requestLock() {
    if (!canvas.requestPointerLock) return false
    // Some browsers return a promise that rejects if the gesture is invalid.
    try {
      const result = canvas.requestPointerLock()
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          /* denied -> drag fallback will handle it */
        })
      }
      return true
    } catch {
      return false
    }
  }

  function releaseLock({ silent = false } = {}) {
    // Only arm the suppression flag if we actually hold the lock — otherwise
    // no pointerlockchange will fire to consume it, and the flag would leak
    // into the NEXT (user-initiated) unlock, swallowing that pause.
    const wasLocked = isLocked()
    if (silent && wasLocked) suppressReleaseCallback = true
    if (wasLocked) document.exitPointerLock?.()
    usingPointerLock = false
    dragging = false
  }

  function onPointerLockChange() {
    const wasLocked = usingPointerLock
    usingPointerLock = document.pointerLockElement === canvas
    document.body.classList.toggle('pointer-locked', usingPointerLock)

    // The browser fires this when the user presses Esc. Chrome reserves Esc to
    // exit pointer lock, so we can't receive it as a keydown. Treat the
    // released lock as the pause intent: one Esc == cursor back AND paused.
    if (wasLocked && !usingPointerLock) {
      if (suppressReleaseCallback) {
        suppressReleaseCallback = false
      } else {
        onLockReleased?.()
      }
    }
  }

  function onPointerLockError() {
    // Lock refused (e.g. iframe, browser policy). Drag fallback remains.
    usingPointerLock = false
  }

  // --- Canvas mouse handlers ----------------------------------------------
  function onMouseDown(event) {
    if (!isEnabled()) return

    // Right/middle click = release the pointer lock WITHOUT pausing.
    // (Esc is left for the pause menu; the browser itself also releases the
    // lock on Esc, which we translate into a pause below.)
    if (event.button === 1 || event.button === 2) {
      releaseLock({ silent: true })
      return
    }

    if (event.button !== 0) return

    // Prefer pointer lock; fall back to drag if it isn't active.
    if (!isLocked() && canvas.requestPointerLock) {
      requestLock()
      // Even while the lock request is pending we allow dragging.
    }
    dragging = true
    lastX = event.clientX
    lastY = event.clientY
  }

  function onMouseUp(event) {
    if (event.button === 0) dragging = false
  }

  function onMouseMove(event) {
    if (!isEnabled()) return

    // While pointer-locked we use movementX/Y (cursor is hidden and clamped).
    if (isLocked()) {
      const mx = event.movementX || 0
      const my = event.movementY || 0
      if (mx !== 0 || my !== 0) orbitCamera.addMouseDelta(mx, my)
      return
    }

    // Drag fallback.
    if (!dragging) return
    const dx = event.clientX - lastX
    const dy = event.clientY - lastY
    lastX = event.clientX
    lastY = event.clientY
    if (dx !== 0 || dy !== 0) orbitCamera.addMouseDelta(dx, dy)
  }

  // Prevent the context menu so right-click can act as "release cursor".
  function onContextMenu(event) {
    if (isEnabled()) event.preventDefault()
  }

  canvas.addEventListener('mousedown', onMouseDown)
  window.addEventListener('mouseup', onMouseUp)
  window.addEventListener('mousemove', onMouseMove)
  canvas.addEventListener('contextmenu', onContextMenu)
  document.addEventListener('pointerlockchange', onPointerLockChange)
  document.addEventListener('pointerlockerror', onPointerLockError)

  return {
    isLocked,
    /** Programmatically drop the lock WITHOUT triggering the pause callback. */
    release() {
      releaseLock({ silent: true })
    },
    dispose() {
      canvas.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('mousemove', onMouseMove)
      canvas.removeEventListener('contextmenu', onContextMenu)
      document.removeEventListener('pointerlockchange', onPointerLockChange)
      document.removeEventListener('pointerlockerror', onPointerLockError)
    },
  }
}

// ---------------------------------------------------------------------------
// Character loading: FBX player + Mixamo FBX clips (world-space retargeting)
// ---------------------------------------------------------------------------
// The Tripo player rig differs from Mixamo in two important ways:
//   1. All bone rest quaternions are identity (limb directions live in bone
//      offsets) while Mixamo uses non-identity local rest rotations.
//   2. Arms are sculpted in an A-pose (~70° down from horizontal), whereas
//      Mixamo's rest pose is a T-pose (horizontal along ±X).
//
// retargetClipWorld() computes each Mixamo bone's world-space deviation from
// its rest pose, applies a rest-direction calibration quaternion C on the
// arm/hand/finger bones to lift Tripo's A-pose into Mixamo's T-pose, and then
// converts back to local space using the TARGET bone's animated parent world
// quaternion in top-down order.
// ---------------------------------------------------------------------------

// Bone name aliases between Tripo and Mixamo rigs.
const BONE_ALIASES = {
  Chest: ['Spine2', 'UpperChest', 'Spine1'],
}

// Explicit child bones used to measure rest limb directions for A->T alignment.
const ARM_ALIGN_CHILDREN = {
  LeftArm: 'LeftForeArm',
  LeftForeArm: 'LeftHand',
  LeftHand: 'LeftHandMiddle1',
  RightArm: 'RightForeArm',
  RightForeArm: 'RightHand',
  RightHand: 'RightHandMiddle1',
}

// Strips "mixamorig:" / "mixamorig" from a track's node part, keeping the
// ".position"/".quaternion"/".scale" property suffix.
export function stripMixamoPrefix(trackName) {
  const dot = trackName.lastIndexOf('.')
  if (dot === -1) return trackName
  let node = trackName.slice(0, dot)
  const prop = trackName.slice(dot)

  const pipe = node.lastIndexOf('|')
  if (pipe !== -1) node = node.slice(pipe + 1)

  if (node.startsWith('mixamorig:')) node = node.slice('mixamorig:'.length)
  else if (node.startsWith('mixamorig')) node = node.slice('mixamorig'.length)

  return `${node}${prop}`
}

/** Finds the first SkinnedMesh in an object graph. */
function findSkinnedMesh(root) {
  let found = null
  root.traverse((o) => {
    if (!found && o.isSkinnedMesh) found = o
  })
  return found
}

/** Collects every Bone in an object graph in pre-order DFS (parents before children). */
export function collectBoneMap(root) {
  const map = new Map()
  root.traverse((o) => {
    if (o.isBone && !map.has(o.name)) map.set(o.name, o)
  })
  return map
}

/** Collects unique bones in top-down order (every parent precedes its children). */
function collectBonesTopDown(root) {
  const seen = new Set()
  const list = []
  root.traverse((o) => {
    if (o.isBone && !seen.has(o.name)) {
      seen.add(o.name)
      list.push(o)
    }
  })
  return list
}

/** Looks up a bone by unprefixed name, checking aliases and Mixamo prefixes. */
export function findRestBone(restMap, boneName) {
  const candidates = [boneName, ...(BONE_ALIASES[boneName] ?? [])]
  for (const name of candidates) {
    const found =
      restMap.get(name) ||
      restMap.get(`mixamorig:${name}`) ||
      restMap.get(`mixamorig${name}`)
    if (found) return found
  }
  return null
}

/** Reads a bone's world-space rotation quaternion. */
function worldQuat(obj, out) {
  const m = new THREE.Matrix4().extractRotation(obj.matrixWorld)
  return out.setFromRotationMatrix(m)
}

/** Reads a bone's world-space position. */
function worldPos(obj, out) {
  return out.setFromMatrixPosition(obj.matrixWorld)
}

/** True for arm, hand, and finger bones that need A-pose -> T-pose alignment. */
function isArmOrFingerBone(boneName) {
  if (boneName in ARM_ALIGN_CHILDREN) return true
  return (
    boneName.startsWith('LeftHand') ||
    boneName.startsWith('RightHand')
  )
}

/** Returns the child bone name used to measure a finger/arm rest vector. */
function getAlignChildName(boneName) {
  if (boneName in ARM_ALIGN_CHILDREN) return ARM_ALIGN_CHILDREN[boneName]
  const fingerMatch = boneName.match(/^((?:Left|Right)Hand(?:Thumb|Index|Middle|Ring|Pinky))([12])$/)
  if (fingerMatch) {
    return `${fingerMatch[1]}${Number(fingerMatch[2]) + 1}`
  }
  return null
}

/**
 * Computes per-bone A-pose -> T-pose calibration quaternions C such that:
 *   C * vTgtRest = vSrcRest
 * Only applied to arm, hand, and finger bones; spine, shoulders, and legs stay
 * at identity so sculpted straight legs and anatomical offsets are preserved.
 */
function computeBindAlignments(tgtBones, srcRestPos, tgtRestPos, boneNameToSrc) {
  const alignments = new Map()
  const vTgt = new THREE.Vector3()
  const vSrc = new THREE.Vector3()

  for (const bone of tgtBones) {
    const name = bone.name
    if (!isArmOrFingerBone(name)) continue

    const srcBone = boneNameToSrc.get(name)
    if (!srcBone) continue

    const childName = getAlignChildName(name)
    if (childName) {
      const childTgtPos = tgtRestPos.get(childName)
      const childSrcBone = boneNameToSrc.get(childName)
      const childSrcPos = childSrcBone ? srcRestPos.get(childSrcBone.name) : null
      const myTgtPos = tgtRestPos.get(name)
      const mySrcPos = srcRestPos.get(srcBone.name)

      if (childTgtPos && childSrcPos && myTgtPos && mySrcPos) {
        vTgt.subVectors(childTgtPos, myTgtPos)
        vSrc.subVectors(childSrcPos, mySrcPos)
        if (vTgt.lengthSq() > 1e-8 && vSrc.lengthSq() > 1e-8) {
          vTgt.normalize()
          vSrc.normalize()
          alignments.set(name, new THREE.Quaternion().setFromUnitVectors(vTgt, vSrc))
          continue
        }
      }
    }

    // Leaf finger bones (*3): inherit parent finger alignment if available.
    const parentAlign = bone.parent?.isBone ? alignments.get(bone.parent.name) : null
    if (parentAlign) {
      alignments.set(name, parentAlign.clone())
    }
  }

  return alignments
}

/**
 * Retargets a Mixamo clip onto the player rig in WORLD space.
 *
 * Per frame, for each target bone in top-down order (parents before children):
 *   qDelta    = qSrcWorld * qSrcRestWorld⁻¹
 *   qTgtWorld = qDelta * C * qTgtRestWorld   (C aligns A-pose arm/hand to T-pose)
 *   qLocal    = qParentAnimatedWorld⁻¹ * qTgtWorld
 *
 * Also retargets Hips.position in-place (locking horizontal X/Z to rest to
 * remove root-motion drift, scaling Y bounce proportionally for locomotion,
 * and locking Y for jump so it does not double-lift on top of physics).
 *
 * @param {THREE.AnimationClip} sourceClip
 * @param {string} name
 * @param {object} src  { root, bones: Map, skinned }
 * @param {object} tgt  { root?, bones: Map }
 * @param {object} [options]  { hipsMode?: 'in-place' | 'lock-all' }
 */
export function retargetClipWorld(sourceClip, name, src, tgt, options = {}) {
  const hipsMode = options.hipsMode ?? (name === 'jump' ? 'lock-all' : 'in-place')

  // Determine the target hierarchy root so we traverse top-down.
  let tgtRoot = tgt.root ?? null
  if (!tgtRoot) {
    const firstBone = tgt.bones.values().next().value
    if (!firstBone) return null
    tgtRoot = firstBone
    while (tgtRoot.parent) tgtRoot = tgtRoot.parent
  }

  // --- Capture rest poses BEFORE creating/advancing any scratch mixer -------
  src.root.updateWorldMatrix(true, true)
  tgtRoot.updateWorldMatrix(true, true)

  const srcRestWorld = new Map()
  const srcRestWorldInv = new Map()
  const srcRestPos = new Map()
  for (const [boneName, bone] of src.bones) {
    const q = worldQuat(bone, new THREE.Quaternion())
    srcRestWorld.set(boneName, q)
    srcRestWorldInv.set(boneName, q.clone().invert())
    srcRestPos.set(boneName, worldPos(bone, new THREE.Vector3()))
  }

  const tgtOrderedBones = collectBonesTopDown(tgtRoot)
  if (tgtOrderedBones.length === 0) return null

  const tgtRestWorld = new Map()
  const tgtRestLocal = new Map()
  const tgtRestPos = new Map()
  const boneNameToSrc = new Map()

  for (const bone of tgtOrderedBones) {
    const bName = bone.name
    tgtRestWorld.set(bName, worldQuat(bone, new THREE.Quaternion()))
    tgtRestLocal.set(bName, bone.quaternion.clone())
    tgtRestPos.set(bName, worldPos(bone, new THREE.Vector3()))

    const srcBone = findRestBone(src.bones, bName)
    if (srcBone) boneNameToSrc.set(bName, srcBone)
  }

  if (boneNameToSrc.size === 0) return null

  // A-pose -> T-pose rest alignment for arm, hand, and finger bones.
  const bindAlignments = computeBindAlignments(
    tgtOrderedBones,
    srcRestPos,
    tgtRestPos,
    boneNameToSrc,
  )

  // Non-bone parent inverse rotation (for root bones like Hips).
  const nonBoneParentWorldInv = new Map()
  for (const bone of tgtOrderedBones) {
    const parent = bone.parent
    if (parent && !parent.isBone) {
      nonBoneParentWorldInv.set(
        bone.name,
        worldQuat(parent, new THREE.Quaternion()).invert(),
      )
    }
  }

  // --- Hips position reference ----------------------------------------------
  const tgtHips = tgtOrderedBones.find((b) => b.name === 'Hips') ?? null
  const srcHips = tgtHips ? boneNameToSrc.get('Hips') ?? null : null
  const tgtHipsRestLocal = tgtHips ? tgtHips.position.clone() : null
  const srcHipsRestLocal = srcHips ? srcHips.position.clone() : null
  const hipsYScale =
    tgtHipsRestLocal && srcHipsRestLocal && Math.abs(srcHipsRestLocal.y) > 1e-5
      ? tgtHipsRestLocal.y / srcHipsRestLocal.y
      : 1

  // --- Sample the source clip frame-by-frame using a scratch mixer ---------
  const numFrames = Math.max(2, Math.round(sourceClip.duration * 60) + 1)
  const dt = sourceClip.duration / (numFrames - 1)

  const mixerRoot = src.skinned ?? src.root
  const mixer = new THREE.AnimationMixer(mixerRoot)
  const action = mixer.clipAction(sourceClip)
  // Clamp at the final frame so t === duration does not wrap back to t = 0.
  action.setLoop(THREE.LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()

  const valuesByBone = tgtOrderedBones.map(() => [])
  const prevLocalByBone = tgtOrderedBones.map(() => new THREE.Quaternion())
  const hipsPosValues = []
  const times = []

  const qSrcWorld = new THREE.Quaternion()
  const qDelta = new THREE.Quaternion()
  const qTgtWorld = new THREE.Quaternion()
  const qParentInv = new THREE.Quaternion()
  const qLocal = new THREE.Quaternion()
  const identityQ = new THREE.Quaternion()
  const tgtWorldAtFrame = new Map()

  for (let frame = 0; frame < numFrames; frame++) {
    const t = frame === numFrames - 1 ? sourceClip.duration : frame * dt
    mixer.setTime(t)
    src.root.updateWorldMatrix(true, true)

    times.push(t)
    tgtWorldAtFrame.clear()

    for (let i = 0; i < tgtOrderedBones.length; i++) {
      const targetBone = tgtOrderedBones[i]
      const boneName = targetBone.name
      const sourceBone = boneNameToSrc.get(boneName)
      const parentBone = targetBone.parent?.isBone ? targetBone.parent : null

      if (sourceBone) {
        const srcRestInv = srcRestWorldInv.get(sourceBone.name)
        const tgtRest = tgtRestWorld.get(boneName)
        const alignC = bindAlignments.get(boneName) ?? identityQ

        worldQuat(sourceBone, qSrcWorld)
        // World-space deviation of the source bone from its rest pose.
        qDelta.copy(qSrcWorld).multiply(srcRestInv)
        // Rebase onto the target rest pose with A->T alignment C.
        qTgtWorld.copy(qDelta).multiply(alignC).multiply(tgtRest)
      } else if (parentBone && tgtWorldAtFrame.has(parentBone.name)) {
        // Unmapped bone rigidly follows its animated parent.
        qTgtWorld
          .copy(tgtWorldAtFrame.get(parentBone.name))
          .multiply(tgtRestLocal.get(boneName))
      } else {
        qTgtWorld.copy(tgtRestWorld.get(boneName))
      }

      // Store animated world quat so children use the live parent pose.
      tgtWorldAtFrame.set(boneName, qTgtWorld.clone())

      if (parentBone && tgtWorldAtFrame.has(parentBone.name)) {
        qParentInv.copy(tgtWorldAtFrame.get(parentBone.name)).invert()
      } else {
        qParentInv.copy(nonBoneParentWorldInv.get(boneName) ?? identityQ)
      }

      qLocal.copy(qParentInv).multiply(qTgtWorld).normalize()

      // Keep adjacent quaternions in the same hemisphere to avoid 360° flips.
      if (frame > 0 && qLocal.dot(prevLocalByBone[i]) < 0) {
        qLocal.set(-qLocal.x, -qLocal.y, -qLocal.z, -qLocal.w)
      }
      prevLocalByBone[i].copy(qLocal)

      qLocal.toArray(valuesByBone[i], valuesByBone[i].length)
    }

    if (tgtHips && tgtHipsRestLocal) {
      let y = tgtHipsRestLocal.y
      if (hipsMode !== 'lock-all' && srcHips && srcHipsRestLocal) {
        y += (srcHips.position.y - srcHipsRestLocal.y) * hipsYScale
      }
      hipsPosValues.push(tgtHipsRestLocal.x, y, tgtHipsRestLocal.z)
    }
  }

  mixer.stopAllAction()
  mixer.uncacheRoot(mixerRoot)

  // --- Build tracks ---------------------------------------------------------
  const tracks = []
  for (let i = 0; i < tgtOrderedBones.length; i++) {
    tracks.push(
      new THREE.QuaternionKeyframeTrack(
        `${tgtOrderedBones[i].name}.quaternion`,
        times.slice(),
        valuesByBone[i],
      ),
    )
  }

  if (tgtHips && hipsPosValues.length > 0) {
    tracks.push(
      new THREE.VectorKeyframeTrack('Hips.position', times.slice(), hipsPosValues),
    )
  }

  return new THREE.AnimationClip(name, sourceClip.duration, tracks)
}

/**
 * Smoothstep helper clamped to [0, 1].
 */
function smoothstep(edge0, edge1, x) {
  if (edge1 === edge0) return x >= edge0 ? 1 : 0
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

/**
 * Classifies a player bone into a coarse anatomical group used to sanitize
 * Tripo auto-rigged skin weights and welded bridge triangles.
 */
function classifyBoneGroup(boneName) {
  if (boneName.startsWith('LeftForeArm') || boneName.startsWith('LeftHand')) {
    return 'L_LOWER_ARM'
  }
  if (boneName.startsWith('RightForeArm') || boneName.startsWith('RightHand')) {
    return 'R_LOWER_ARM'
  }
  if (boneName === 'LeftArm' || boneName === 'LeftShoulder') return 'L_UPPER_ARM'
  if (boneName === 'RightArm' || boneName === 'RightShoulder') return 'R_UPPER_ARM'
  if (boneName.startsWith('Left')) return 'L_LEG'
  if (boneName.startsWith('Right')) return 'R_LEG'
  return 'TORSO'
}

const ALLOWED_BONE_GROUPS = {
  L_LOWER_ARM: new Set(['L_LOWER_ARM', 'L_UPPER_ARM']),
  R_LOWER_ARM: new Set(['R_LOWER_ARM', 'R_UPPER_ARM']),
  L_UPPER_ARM: new Set(['L_UPPER_ARM', 'L_LOWER_ARM', 'TORSO']),
  R_UPPER_ARM: new Set(['R_UPPER_ARM', 'R_LOWER_ARM', 'TORSO']),
  L_LEG: new Set(['L_LEG', 'R_LEG', 'TORSO']),
  R_LEG: new Set(['R_LEG', 'L_LEG', 'TORSO']),
  TORSO: new Set(['TORSO', 'L_UPPER_ARM', 'R_UPPER_ARM', 'L_LEG', 'R_LEG']),
}

/**
 * Fixes contaminated cross-limb skin weights from Tripo's A-pose auto-rig
 * WITHOUT cutting any triangles (zero holes, zero floating chips):
 *   1. Welds duplicate triangle corners by exact local position (0.01 cm).
 *   2. Finds disconnected LOWER_ARM patches sitting on legs/torso (never
 *      touching UPPER_ARM) and reassigns them back to legs/hips.
 *   3. Removes disallowed cross-limb weights and smoothly fades stray leg/arm
 *      weights into Hips/Spine/Chest.
 *   4. Runs 3 Laplacian weight-smoothing passes across the torso/crotch/armpit
 *      seam zone so transitions bend cleanly during jump, run, and walk.
 *
 * Must be called AFTER scaling `model` and updating its world matrices.
 * Returns `{ cleanedVerts, reassignedKeys, cutTriangles: 0, totalTriangles }`.
 */
export function sanitizePlayerMesh(model) {
  model.updateMatrixWorld(true)

  let cleanedVerts = 0
  let reassignedKeys = 0
  let totalTriangles = 0

  model.traverse((child) => {
    if (!child.isSkinnedMesh) return
    const geo = child.geometry
    const pos = geo?.attributes?.position
    const si = geo?.attributes?.skinIndex
    const sw = geo?.attributes?.skinWeight
    const bones = child.skeleton?.bones
    if (!pos || !si || !sw || !bones?.length) return

    const boneIndexByName = new Map()
    const boneGroupByIdx = bones.map((b, idx) => {
      boneIndexByName.set(b.name, idx)
      return classifyBoneGroup(b.name)
    })

    const hipsIdx = boneIndexByName.get('Hips')
    const spineIdx = boneIndexByName.get('Spine')
    const chestIdx = boneIndexByName.get('Chest')
    if (hipsIdx === undefined || spineIdx === undefined || chestIdx === undefined) {
      return
    }
    const lLegIdx = boneIndexByName.get('LeftUpLeg') ?? hipsIdx
    const rLegIdx = boneIndexByName.get('RightUpLeg') ?? hipsIdx

    const tmp = new THREE.Vector3()
    const hipsY = worldPos(bones[hipsIdx], tmp).y
    const spineY = worldPos(bones[spineIdx], tmp).y

    const lArmIdx = boneIndexByName.get('LeftArm')
    const rArmIdx = boneIndexByName.get('RightArm')
    let armY = spineY + 0.29
    let armX = 0.195
    if (lArmIdx !== undefined && rArmIdx !== undefined) {
      const lp = worldPos(bones[lArmIdx], new THREE.Vector3())
      const rp = worldPos(bones[rArmIdx], new THREE.Vector3())
      armY = (lp.y + rp.y) * 0.5
      armX = (Math.abs(lp.x) + Math.abs(rp.x)) * 0.5
    }

    const legFadeStart = hipsY - 0.045
    const legFadeEnd = spineY - 0.055
    const armFadeStartY = spineY + 0.085
    const armFadeEndY = armY - 0.065
    const armFadeStartX = armX - 0.035
    const armFadeEndX = armX + 0.045
    const chestThresholdY = spineY + 0.10
    const hipSplitY = hipsY + 0.025
    const seamMinY = hipsY - 0.28
    const seamMaxY = armY + 0.05
    const seamMaxX = armX + 0.10

    // 1. Weld duplicate triangle corners by exact local position (0.01 cm).
    const vKey = new Int32Array(pos.count)
    const keyMap = new Map()
    const restX = new Float32Array(pos.count)
    const restY = new Float32Array(pos.count)
    const keyPosX = []
    const keyPosY = []

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i)
      const ly = pos.getY(i)
      const lz = pos.getZ(i)
      const k = `${Math.round(lx * 100)},${Math.round(ly * 100)},${Math.round(lz * 100)}`

      tmp.set(lx, ly, lz).applyMatrix4(child.matrixWorld)
      restX[i] = tmp.x
      restY[i] = tmp.y

      let id = keyMap.get(k)
      if (id === undefined) {
        id = keyMap.size
        keyMap.set(k, id)
        keyPosX.push(tmp.x)
        keyPosY.push(tmp.y)
      }
      vKey[i] = id
    }

    const nUnique = keyMap.size

    // 2. Dominant bone group per welded vertex (consistent across duplicates).
    const keyGroupTotals = Array.from({ length: nUnique }, () => new Map())
    for (let i = 0; i < pos.count; i++) {
      const gt = keyGroupTotals[vKey[i]]
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k)
        if (w <= 0) continue
        const bi = si.getComponent(i, k)
        const g = boneGroupByIdx[bi] ?? 'TORSO'
        gt.set(g, (gt.get(g) || 0) + w)
      }
    }

    const keyGroup = new Array(nUnique)
    for (let id = 0; id < nUnique; id++) {
      let bestG = 'TORSO'
      let bestW = -1
      for (const [g, w] of keyGroupTotals[id]) {
        if (w > bestW) {
          bestW = w
          bestG = g
        }
      }
      keyGroup[id] = bestG
    }

    // 3. Build welded-vertex adjacency from all triangles.
    const idx = geo.index
    const triCount = Math.floor((idx ? idx.count : pos.count) / 3)
    totalTriangles += triCount

    const vAdj = Array.from({ length: nUnique }, () => new Set())
    for (let t = 0; t < triCount; t++) {
      const a = vKey[idx ? idx.getX(t * 3) : t * 3]
      const b = vKey[idx ? idx.getX(t * 3 + 1) : t * 3 + 1]
      const c = vKey[idx ? idx.getX(t * 3 + 2) : t * 3 + 2]
      if (a !== b) {
        vAdj[a].add(b)
        vAdj[b].add(a)
      }
      if (b !== c) {
        vAdj[b].add(c)
        vAdj[c].add(b)
      }
      if (c !== a) {
        vAdj[c].add(a)
        vAdj[a].add(c)
      }
    }

    // 4. Identify disconnected LOWER_ARM patches touching body (not UPPER_ARM).
    const misassignedKeys = new Set()
    const armPairs = [
      ['L_LOWER_ARM', 'L_UPPER_ARM'],
      ['R_LOWER_ARM', 'R_UPPER_ARM'],
    ]
    for (const [lowerG, upperG] of armPairs) {
      const visited = new Uint8Array(nUnique)
      for (let id = 0; id < nUnique; id++) {
        if (keyGroup[id] !== lowerG || visited[id]) continue
        const queue = [id]
        visited[id] = 1
        let touchesUpper = false
        let touchesBody = false

        for (let qi = 0; qi < queue.length; qi++) {
          const cur = queue[qi]
          for (const nb of vAdj[cur]) {
            const ng = keyGroup[nb]
            if (ng === lowerG && !visited[nb]) {
              visited[nb] = 1
              queue.push(nb)
            } else if (ng === upperG) {
              touchesUpper = true
            } else if (ng === 'L_LEG' || ng === 'R_LEG' || ng === 'TORSO') {
              touchesBody = true
            }
          }
        }

        if (!touchesUpper && touchesBody) {
          for (let qi = 0; qi < queue.length; qi++) {
            misassignedKeys.add(queue[qi])
          }
        }
      }
    }
    reassignedKeys += misassignedKeys.size

    // 5. Sanitize weights per welded vertex.
    let keyW = Array.from({ length: nUnique }, () => new Map())
    for (let i = 0; i < pos.count; i++) {
      const id = vKey[i]
      const x = restX[i]
      const y = restY[i]
      const ax = Math.abs(x)

      const wMap = new Map()
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k)
        if (w <= 0) continue
        const bi = si.getComponent(i, k)
        wMap.set(bi, (wMap.get(bi) || 0) + w)
      }

      let bg = keyGroup[id]
      if (misassignedKeys.has(id)) {
        for (const [bi] of [...wMap.entries()]) {
          const g = boneGroupByIdx[bi] ?? 'TORSO'
          if (
            g === 'L_LOWER_ARM' ||
            g === 'R_LOWER_ARM' ||
            g === 'L_UPPER_ARM' ||
            g === 'R_UPPER_ARM'
          ) {
            wMap.delete(bi)
          }
        }
        if (wMap.size === 0) {
          wMap.set(y < hipSplitY ? (x >= 0 ? lLegIdx : rLegIdx) : hipsIdx, 1)
        }
        bg = y < hipSplitY ? (x >= 0 ? 'L_LEG' : 'R_LEG') : 'TORSO'
      } else {
        const allow = ALLOWED_BONE_GROUPS[bg]
        for (const [bi] of [...wMap.entries()]) {
          const g = boneGroupByIdx[bi] ?? 'TORSO'
          if (!allow.has(g)) wMap.delete(bi)
        }
      }

      const legKeep = 1 - smoothstep(legFadeStart, legFadeEnd, y)
      const armKeep = Math.max(
        smoothstep(armFadeStartY, armFadeEndY, y),
        smoothstep(armFadeStartX, armFadeEndX, ax),
      )

      for (const [bi, w] of [...wMap.entries()]) {
        const g = boneGroupByIdx[bi] ?? 'TORSO'
        if ((g === 'L_LEG' || g === 'R_LEG') && legKeep < 1) {
          const moved = w * (1 - legKeep)
          wMap.set(bi, w * legKeep)
          wMap.set(hipsIdx, (wMap.get(hipsIdx) || 0) + moved)
        }
        if ((g === 'L_UPPER_ARM' || g === 'R_UPPER_ARM') && bg === 'TORSO' && armKeep < 1) {
          const moved = w * (1 - armKeep)
          wMap.set(bi, w * armKeep)
          const dst = y > chestThresholdY ? chestIdx : spineIdx
          wMap.set(dst, (wMap.get(dst) || 0) + moved)
        }
      }

      const targetMap = keyW[id]
      for (const [bi, w] of wMap) {
        targetMap.set(bi, (targetMap.get(bi) || 0) + w)
      }
    }

    for (let id = 0; id < nUnique; id++) {
      let sum = 0
      for (const w of keyW[id].values()) sum += w
      if (sum > 1e-5) {
        for (const [bi, w] of keyW[id]) {
          keyW[id].set(bi, w / sum)
        }
      } else {
        keyW[id].set(keyPosY[id] > spineY - 0.09 ? spineIdx : hipsIdx, 1)
      }
    }

    // 6. 3 Laplacian smoothing passes across the torso/crotch/armpit seam zone.
    for (let pass = 0; pass < 3; pass++) {
      const next = Array.from({ length: nUnique }, () => new Map())
      for (let id = 0; id < nUnique; id++) {
        const y = keyPosY[id]
        const ax = Math.abs(keyPosX[id])
        const neighbors = vAdj[id]
        if (
          y < seamMinY ||
          y > seamMaxY ||
          ax > seamMaxX ||
          neighbors.size === 0
        ) {
          next[id] = keyW[id]
          continue
        }
        const blended = new Map()
        for (const [bi, w] of keyW[id]) {
          blended.set(bi, (blended.get(bi) || 0) + w * 0.5)
        }
        const invN = 0.5 / neighbors.size
        for (const nb of neighbors) {
          for (const [bi, w] of keyW[nb]) {
            blended.set(bi, (blended.get(bi) || 0) + w * invN)
          }
        }
        next[id] = blended
      }
      keyW = next
    }

    // 7. Write top-4 normalized weights back to every corner vertex.
    const sortedByKey = new Array(nUnique)
    for (let id = 0; id < nUnique; id++) {
      const sorted = [...keyW[id].entries()]
        .filter(([, w]) => w > 1e-5)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
      let sum = 0
      for (let s = 0; s < sorted.length; s++) sum += sorted[s][1]
      if (sum <= 1e-5) {
        sorted.length = 0
        sorted.push([keyPosY[id] > spineY - 0.09 ? spineIdx : hipsIdx, 1])
        sum = 1
      }
      for (let s = 0; s < sorted.length; s++) sorted[s][1] /= sum
      sortedByKey[id] = sorted
    }

    for (let i = 0; i < pos.count; i++) {
      const sorted = sortedByKey[vKey[i]]
      for (let k = 0; k < 4; k++) {
        if (k < sorted.length) {
          si.setComponent(i, k, sorted[k][0])
          sw.setComponent(i, k, sorted[k][1])
        } else {
          si.setComponent(i, k, 0)
          sw.setComponent(i, k, 0)
        }
      }
      cleanedVerts++
    }

    si.needsUpdate = true
    sw.needsUpdate = true
  })

  return { cleanedVerts, reassignedKeys, cutTriangles: 0, totalTriangles }
}

/** Computes world-space minimum Y across all mesh vertices of `root`. */
function computeVertexMinY(root) {
  root.updateMatrixWorld(true)
  let minY = Infinity
  const v = new THREE.Vector3()
  root.traverse((child) => {
    if (!(child.isMesh || child.isSkinnedMesh)) return
    const pos = child.geometry?.attributes?.position
    if (!pos) return
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(child.matrixWorld)
      if (v.y < minY) minY = v.y
    }
  })
  return minY
}

export function loadPlayerCharacter(scene, playerRoot) {
  const fbxLoader = new FBXLoader()
  const cfg = CONFIG.assets.animations

  const playerModelPromise = new Promise((resolve, reject) => {
    fbxLoader.load(
      CONFIG.assets.playerModel,
      resolve,
      undefined,
      (err) => reject(new Error(`player FBX failed: ${err?.message ?? err}`)),
    )
  })

  // Load all four animations in parallel.
  const clipSpecs = [
    ['idle', cfg.idle],
    ['walk', cfg.walk],
    ['run', cfg.run],
    ['jump', cfg.jump],
  ]

  const clipPromises = clipSpecs.map(
    ([key, url]) =>
      new Promise((resolve) => {
        fbxLoader.load(
          url,
          (fbx) =>
            resolve({
              key,
              clip: fbx.animations?.[0] ?? null,
              root: fbx,
              bones: collectBoneMap(fbx),
              skinned: findSkinnedMesh(fbx),
            }),
          undefined,
          (err) => {
            console.error(`[anim] failed to load ${url}`, err)
            resolve({ key, clip: null })
          },
        )
      }),
  )

  return Promise.all([playerModelPromise, ...clipPromises]).then(
    ([model, ...clips]) => {
      model.name = 'PlayerModel'
      model.scale.setScalar(CONFIG.character.playerScale)
      model.updateMatrixWorld(true)

      // Fix contaminated cross-limb weights and misassigned body patches from
      // the A-pose auto-rig WITHOUT cutting triangles (zero holes).
      const sanitizeStats = sanitizePlayerMesh(model)
      console.log(
        `[player] sanitized weights: reassigned ${sanitizeStats.reassignedKeys} patch verts, ${sanitizeStats.totalTriangles} tris intact (0 cut)`,
      )

      model.traverse((child) => {
        if (child.isMesh || child.isSkinnedMesh) {
          child.castShadow = true
          child.receiveShadow = true
          child.frustumCulled = false
          if (Array.isArray(child.material)) {
            for (const m of child.material) m.side = THREE.FrontSide
          } else if (child.material) {
            child.material.side = THREE.FrontSide
          }
        }
      })

      // Auto-ground so feet rest flush on y = 0 regardless of pivot offset.
      const minY = computeVertexMinY(model)
      if (Number.isFinite(minY) && Math.abs(minY) > 0.005) {
        model.position.y -= minY
      }

      // IMPORTANT: Retarget while `model` has NO rotated parent (before adding
      // it under playerRoot, which is rotated PI to face -Z). Otherwise the
      // target rest pose would inherit the 180° yaw and break every clip.
      const visualRoot = new THREE.Group()
      visualRoot.name = 'PlayerVisual'
      visualRoot.rotation.y = 0
      visualRoot.add(model)
      visualRoot.updateMatrixWorld(true)

      const mixer = new THREE.AnimationMixer(model)
      const actions = {}
      const targetBones = collectBoneMap(model)

      for (const { key, clip, root, bones, skinned } of clips) {
        if (!clip) continue
        let finalClip = clip
        try {
          finalClip =
            retargetClipWorld(
              clip,
              key,
              { root, bones, skinned },
              { root: model, bones: targetBones },
            ) ?? clip
        } catch (err) {
          console.warn(`[anim] retarget failed for ${key}, using raw clip`, err)
        }
        if (typeof window !== 'undefined') {
          window.__rawClips = window.__rawClips || {}
          window.__rawClips[key] = finalClip
        }

        const action = mixer.clipAction(finalClip)
        action.setLoop(
          key === 'jump' ? THREE.LoopOnce : THREE.LoopRepeat,
          key === 'jump' ? 1 : Infinity,
        )
        action.clampWhenFinished = key === 'jump'
        actions[key] = action
      }

      // Now safe to attach under the yaw-rotated physics root.
      playerRoot.add(visualRoot)

      if (actions.idle) actions.idle.play()

      return { model: visualRoot, mixer, actions, clipsLoaded: Object.keys(actions).length }
    },
  )
}

/**
 * Small state machine that owns which clip is playing and crossfades between
 * them. Kept separate from PlayerController so physics stays animation-agnostic.
 */
export class PlayerAnimator {
  constructor(mixer, actions) {
    this.mixer = mixer
    this.actions = actions
    this.current = null // key of the currently dominant action
    this.jumpAction = actions.jump ?? null
    this.jumpStartOffset = CONFIG.character.jumpStartOffset ?? 0
    this.jumpTimeScale = CONFIG.character.jumpTimeScale ?? 1

    // Start on idle if we have it.
    if (actions.idle) {
      actions.idle.reset().play()
      this.current = 'idle'
    }
  }

  /** Crossfade to `key` if it isn't already the active clip. */
  play(key, fade = CONFIG.character.fadeDuration) {
    const next = this.actions[key]
    if (!next || this.current === key) return

    const prevKey = this.current
    const prev = prevKey ? this.actions[prevKey] : null

    next.reset()
    next.setEffectiveTimeScale(1)
    next.setEffectiveWeight(1)

    // Keep stride phase aligned when transitioning between walk and run so the
    // legs don't snap back to the start of the cycle mid-step.
    const isLocomotionSwap =
      (prevKey === 'walk' && key === 'run') ||
      (prevKey === 'run' && key === 'walk')
    if (isLocomotionSwap && prev) {
      const prevDur = prev.getClip()?.duration ?? 0
      const nextDur = next.getClip()?.duration ?? 0
      if (prevDur > 0 && nextDur > 0) {
        const phase = ((prev.time % prevDur) + prevDur) % prevDur / prevDur
        next.time = phase * nextDur
      }
    }

    next.play()

    if (prev && prev !== next) {
      prev.crossFadeTo(next, fade, false)
    }
    this.current = key
  }

  /** Trigger the one-shot jump animation (called on the jump frame). */
  triggerJump() {
    if (!this.jumpAction) return
    const clipDur = this.jumpAction.getClip()?.duration ?? 0
    const startOffset =
      clipDur > 0.1
        ? Math.min(this.jumpStartOffset, Math.max(0, clipDur - 0.05))
        : 0

    // Jump straight into the liftoff frame (skipping the pre-jump crouch wind-up)
    // and pace the clip to align with the physics airtime.
    this.jumpAction.reset()
    this.jumpAction.time = startOffset
    this.jumpAction.setEffectiveTimeScale(this.jumpTimeScale)
    this.jumpAction.setEffectiveWeight(1)
    this.jumpAction.play()

    // Fade the locomotion clip out under the jump.
    const prev = this.current ? this.actions[this.current] : null
    if (prev && prev !== this.jumpAction) {
      prev.crossFadeTo(this.jumpAction, 0.1, false)
    }
    this.current = 'jump'
  }

  /**
   * Picks the right clip for this frame.
   * @param {object} s  { moving, sprinting, speed?, grounded, justJumped }
   *
   * The airborne state alone decides whether we're jumping — there is no
   * separate "jumping" latch. A latch was prone to getting stuck if the jump
   * clip's 'finished' event never fired (e.g. because it was interrupted by a
   * crossfade), which left the character frozen in the jump pose after
   * landing. Grounded-ness always resolves, so it can't get stuck.
   */
  update(s) {
    if (s.justJumped) this.triggerJump()

    if (!s.grounded) {
      if (this.current !== 'jump') this.triggerJump()
      return
    }

    const landingFade = this.current === 'jump' ? 0.13 : CONFIG.character.fadeDuration

    // Grounded: go straight back to the locomotion state. This interrupts the
    // jump clip on landing so there is never a frozen post-jump pose.
    if (s.moving) {
      const targetKey = s.sprinting ? 'run' : 'walk'
      this.play(targetKey, landingFade)

      // Modulate playback rate slightly with actual horizontal speed to reduce
      // foot sliding during acceleration/deceleration.
      if (typeof s.speed === 'number') {
        const refSpeed =
          targetKey === 'run'
            ? CONFIG.movement.sprintSpeed
            : CONFIG.movement.walkSpeed
        const action = this.actions[targetKey]
        if (action && refSpeed > 0) {
          action.setEffectiveTimeScale(
            THREE.MathUtils.clamp(s.speed / refSpeed, 0.75, 1.35),
          )
        }
      }
    } else {
      this.play('idle', landingFade)
    }
  }

  tick(dt) {
    this.mixer.update(dt)
  }
}
