import * as THREE from 'three'

// ---------------------------------------------------------------------------
// CONFIG — all tunable gameplay/camera values in one place
// ---------------------------------------------------------------------------
export const CONFIG = {
  player: {
    radius: 0.4,
    height: 1.8, // Total capsule height (cylinder part + 2 * radius)
    startPosition: new THREE.Vector3(0, 0, 0),
  },

  // --- 3D asset paths (relative to public/) --------------------------------
  assets: {
    // Player: FBX model. Its bones are named like Mixamo but WITHOUT the
    // "mixamorig:" prefix (Hips, LeftArm, ...). The animation clips below are
    // Mixamo FBX ("mixamorig:Hips" ...), so loadPlayerCharacter strips the
    // prefix to bind them. FBX is authored in centimetres like the clips, so
    // positions need NO unit scaling.
    playerModel: 'models/male_character_rigged.fbx',
    animations: {
      idle: 'models/Idle.fbx',
      walk: 'models/Walking_male.fbx',
      run: 'models/Run.fbx',
      jump: 'models/Jumping.fbx',
    },
    npcModels: {
      emma: 'models/female_character.fbx',
      jason: 'models/Jason.fbx',
    },
  },

  character: {
    playerScale: 0.01, // FBX is authored in centimetres
    npcScale: 0.01, // FBX is authored in centimetres
    fadeDuration: 0.25,
    // Jumping.fbx has a ~0.42s crouch wind-up before liftoff; starting at the
    // takeoff frame and pacing it to match ~0.70s physics airtime keeps the
    // jump arc feeling snappy and synced.
    jumpStartOffset: 0.42,
    jumpTimeScale: 0.92,
  },

  movement: {
    walkSpeed: 5, // Units (metres) per second while walking
    sprintSpeed: 10, // Units per second while holding Shift
    acceleration: 45, // How quickly we ramp up to target speed (higher = snappier)
    deceleration: 30, // How quickly we stop when no keys are held
    turnSpeed: 14, // How fast the model rotates to face its move direction
  },

  jump: {
    // Approximate peak height (in world units) of the jump arc. This is the
    // analytical target: discrete frame integration lands within ~5% of it,
    // so treat it as "how high it feels" rather than a precise number.
    jumpHeight: 1.6,
    gravity: -26, // Downward acceleration in units/s² (higher = snappier fall)
    // Very small grace window so a jump pressed just before landing still fires.
    coyoteTime: 0.1,
    // Very small buffer so a jump pressed just before landing queues up.
    jumpBufferTime: 0.12,
  },

  camera: {
    distance: 6, // How far behind the player the camera sits
    height: 3, // How far above the player's feet the camera sits
    lookAtHeight: 1.2, // Vertical offset of the camera's focus point
    positionLerp: 6, // Position smoothing (higher = tighter, lower = floatier)
    lookLerp: 10, // Look-target smoothing
    fov: 60,

    // --- Orbital controls -------------------------------------------------
    // Yaw (horizontal spin) and pitch (vertical tilt) in radians.
    // Pitch is clamped between these two values so the camera never dips
    // below the floor or flips to a fully top-down view.
    minPitch: -0.35, // ~-20deg: looking slightly up from below
    maxPitch: 1.15, //  ~66deg: high overhead, but not straight down
    initialPitch: 0.38, // ~22deg: the old "slightly above" default framing
    mouseSensitivity: 0.0025, // Radians per pixel of mouse movement
    keyboardYawSpeed: 2.2, // Radians/sec when holding Left/Right arrows
    yawSmoothing: 14, // How quickly the camera catches up to the input yaw
    pitchSmoothing: 14,
  },

  world: {
    groundSize: 200, // Size of the floor plane
    gridDivisions: 100, // Detail of the reference grid
  },

  boundaries: {
    // Invisible walls keep the player inside a square play area.
    // Half-extent (so the walkable area is 2*halfSize across).
    halfSize: 34,
    // How tall the boundary walls are (only matters for jumping).
    wallHeight: 12,
    // Small skin so the player visually stops just before the wall plane.
    skin: 0.001,
  },

  collectibles: {
    pickupRadius: 2, // Player must get within this distance (XZ) to grab an item
    floatHeight: 1.1, // How high above the floor items hover
    floatAmplitude: 0.15, // Vertical bobbing amplitude
    floatSpeed: 2, // Bobbing speed
    spinSpeed: 1.2, // Rotation speed (radians/sec)
    glowIntensity: 0.55, // Emissive strength (moderate so ACES keeps the hue)
    lightIntensity: 6, // Coloured point-light glow cast onto the floor
    lightDistance: 7, // Range of that glow
  },

  npc: {
    interactRadius: 3, // Show "Press E" and allow interaction within this range
    // An open dialogue auto-closes once the player walks beyond this distance
    // from the NPC they are talking to. Slightly larger than interactRadius so
    // the box doesn't snap shut at the exact edge where it can be opened.
    dialogueRadius: 4,
    colliderRadius: 0.65, // Solid-body radius pushed against the player
  },

  timer: {
    totalSeconds: 15 * 60, // 900 = 15:00 countdown
  },

  audio: {
    trackUrl: 'track.mp3', // File in public/ (relative for GitHub Pages)
    volume: 0.9, // Master volume for the stage track
    // Tuned so the track is near-inaudible at spawn (~27 units away) and
    // reaches full volume by the time the player stands on the stage front.
    refDistance: 6, // Full volume inside this radius from the speaker
    maxDistance: 60, // Completely inaudible beyond this radius
    rolloffFactor: 2.2, // How fast volume falls between ref and max distance
    loop: true,
  },
}
