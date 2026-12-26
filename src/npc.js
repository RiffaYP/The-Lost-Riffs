import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { CONFIG } from './config.js'
import { STAGE } from './stage.js'

// ---------------------------------------------------------------------------
// NPCs: Emma (Merch Illustrator) and Jason (Bouncer at the Stage entrance)
// ---------------------------------------------------------------------------
export const NPC_DEFS = [
  {
    id: 'emma',
    name: 'Emma',
    role: 'Merch Illustrator',
    // Tucked into the far corner (-X, -Z) so she reads as "off to the side".
    position: new THREE.Vector3(-18, 0, -18),
    facing: Math.PI * 0.75, // Cosmetic only (radially symmetric stand-in)
    color: 0x4fd1c5,
    // Dialogue shown when the player presses E. Signature is (gearCount, total)
    // so any NPC can react to how much gear the player is carrying.
    getDialogue: () => 'Dude, your pedals are scattered near the crates! Hurry!',
    blocksPlayer: true,
  },
  {
    id: 'jason',
    name: 'Jason',
    role: 'Bouncer',
    // Standing in the middle of the stage entrance.
    position: new THREE.Vector3(0, 0, STAGE.center.z - STAGE.depth / 2 - 1.5),
    // Face the way the player approaches from: -Z (toward the stage's front
    // edge). The FBX model faces +Z in its own local space, so a PI yaw turns
    // it to face -Z. Without this he stood with his back to the player.
    facing: Math.PI,
    color: 0xff6b6b,
    // Conditional dialogue: he only lets the player through with full gear.
    getDialogue: (gearCount, total) =>
      gearCount >= total
        ? 'Alright, the stage is yours. Go break a leg!'
        : "You can't go up there without your gear, kid.",
    // Jason stops blocking the entrance once all gear is collected.
    blocksPlayer: (gearCount, total) => gearCount < total,
  },
]

/**
 * Creates the visual root for an NPC immediately (so colliders/positions work
 * from frame one) and asynchronously swaps in the FBX model when it arrives.
 * Also sets up an AnimationMixer and plays the Idle animation on loop.
 *
 * The returned group is stable and is what the interaction/collision systems
 * reference, so a slow model download never breaks proximity logic.
 */
function createNpcMesh(def) {
  const group = new THREE.Group()
  group.name = `NPC_${def.id}`
  group.position.copy(def.position)
  group.rotation.y = def.facing
  // Load state lives on the group (shared by reference) because the NPC record
  // is created by spreading `def`, which would copy — not share — plain flags.
  group.userData.modelLoaded = false

  const url = CONFIG.assets.npcModels[def.id]
  if (url) {
    const loader = new FBXLoader()
    loader.load(
      url,
      (fbx) => {
        const model = fbx
        model.name = `${def.id}_model`
        // FBX files are authored in centimetres -> shrink to world metres.
        model.scale.setScalar(CONFIG.character.npcScale)
        model.traverse((child) => {
          if (child.isMesh || child.isSkinnedMesh) {
            child.castShadow = true
            child.receiveShadow = true
            // Skinned meshes can pop out of view when animated; keep them drawn.
            child.frustumCulled = false
            if (child.material) child.material.side = THREE.FrontSide
          }
        })
        group.add(model)
        group.userData.model = model
        group.userData.modelLoaded = true

        // --- AnimationMixer + Idle animation ---
        // Mix into the armature that owns the Hips bone (falls back to the
        // model root if none is found).
        let armature = null
        model.traverse((child) => {
          if (child.type === 'Bone' && child.name === 'Hips') {
            armature = child.parent
          }
        })

        const mixer = new THREE.AnimationMixer(armature || model)
        group.userData.mixer = mixer

        // Load the Idle animation and play it on loop.
        const fbxLoader = new FBXLoader()
        fbxLoader.load(
          'models/Idle.fbx',
          (idleFbx) => {
            const idleClip = idleFbx.animations?.[0]
            if (idleClip) {
              const action = mixer.clipAction(idleClip)
              action.setLoop(THREE.LoopRepeat, Infinity)
              action.clampWhenFinished = false
              action.play()
              group.userData.idleAction = action
            }
          },
          undefined,
          (err) => {
            console.error('[npc] failed to load Idle.fbx', err)
          },
        )
      },
      undefined,
      (err) => {
        console.error(`[npc] failed to load ${url}`, err)
        group.userData.modelLoaded = false
      },
    )
  }

  return group
}

/**
 * Builds the stage so Jason is visibly guarding something. The riser is kept
 * nearly flush with the floor (a decorative inlay) so the player can walk onto
 * the stage without any step-up logic.
 */
export function createStage(scene) {
  const group = new THREE.Group()
  group.name = 'Stage'
  group.position.copy(STAGE.center)

  // Near-flat platform inlay (2cm tall) — visually distinct, no step needed.
  const riser = new THREE.Mesh(
    new THREE.BoxGeometry(STAGE.width, 0.04, STAGE.depth),
    new THREE.MeshStandardMaterial({
      color: 0x3a3f60,
      roughness: 0.8,
      metalness: 0.2,
    }),
  )
  riser.position.y = 0.02
  riser.receiveShadow = true
  group.add(riser)

  // Glowing front edge marking the entrance threshold.
  const edge = new THREE.Mesh(
    new THREE.BoxGeometry(STAGE.width, 0.06, 0.3),
    new THREE.MeshStandardMaterial({
      color: 0xffb347,
      emissive: 0xffb347,
      emissiveIntensity: 0.8,
    }),
  )
  edge.position.set(0, 0.05, -STAGE.depth / 2)
  group.add(edge)

  // Back wall to frame the "stage" and give the scene a sense of place.
  const backdrop = new THREE.Mesh(
    new THREE.BoxGeometry(STAGE.width, 5, 0.4),
    new THREE.MeshStandardMaterial({
      color: 0x24283d,
      roughness: 0.9,
    }),
  )
  backdrop.position.set(0, 2.5, STAGE.depth / 2)
  backdrop.castShadow = true
  backdrop.receiveShadow = true
  group.add(backdrop)

  scene.add(group)
  return group
}

/**
 * Creates both NPCs. Returns an object with:
 *   npcs                   — the live NPC records
 *   updateColliders(gear)  — re-resolves who is solid, given the gear count
 *   getNearest(position)   — closest NPC within interact radius, or null
 *   resolveCollision(pos)  — radial pushback out of solid NPCs
 *   stepAside(npc, offset) — moves a blocker out of the way permanently
 */
export function createNPCs(scene, totalGear) {
  const npcs = NPC_DEFS.map((def) => {
    const mesh = createNpcMesh(def)
    scene.add(mesh)
    // Emma has a constant `blocksPlayer: true`; Jason has a predicate that
    // depends on how much gear the player is carrying.
    const isDynamic = typeof def.blocksPlayer === 'function'
    return {
      ...def,
      mesh,
      colliderRadius: CONFIG.npc.colliderRadius,
      isDynamicBlocker: isDynamic,
      // Live value consumed by collision + interaction (set below + each frame).
      isBlocking: isDynamic ? true : def.blocksPlayer,
      // Remember where he started so "step aside" is relative to home.
      homePosition: def.position.clone(),
      // Live model state, read through the shared group's userData.
      get model() {
        return mesh.userData.model ?? null
      },
      get modelLoaded() {
        return mesh.userData.modelLoaded === true
      },
    }
  })

  return {
    npcs,

    /** Recomputes which NPCs block the player based on gear collected. */
    updateColliders(gearCount) {
      for (const npc of npcs) {
        npc.isBlocking = npc.isDynamicBlocker
          ? npc.blocksPlayer(gearCount, totalGear)
          : npc.blocksPlayer
      }
    },

    /**
     * Slides an NPC out of the doorway and stops it colliding. We offset along
     * +X (sideways, out of the entrance) rather than deleting the mesh so the
     * bouncer remains visible, standing aside.
     * If the player is inside the NPC's collision radius, push them out first
     * so they don't get stuck inside the "ghost" collision volume.
     * Also shrink the collider to zero so the player can walk through freely.
     */
    stepAside(npc, offsetX = 2.2, playerPosition) {
      // If player is inside the NPC's collision radius, push them out first.
      if (playerPosition) {
        const minDist = npc.colliderRadius + CONFIG.player.radius
        let dx = playerPosition.x - npc.mesh.position.x
        let dz = playerPosition.z - npc.mesh.position.z
        let distSq = dx * dx + dz * dz
        const minDistSq = minDist * minDist
        if (distSq < minDistSq) {
          const dist = Math.sqrt(distSq)
          const push = npc.colliderRadius + CONFIG.player.radius - dist
          if (dist > 1e-5) {
            playerPosition.x += (dx / dist) * push
            playerPosition.z += (dz / dist) * push
          } else {
            // Player exactly on top of NPC — push in a default direction
            playerPosition.z -= npc.colliderRadius + CONFIG.player.radius
          }
        }
      }
      npc.mesh.position.x = npc.homePosition.x + offsetX
      // Disable collision completely by shrinking the collider to zero.
      npc.colliderRadius = 0
      npc.isBlocking = false
      npc.hasSteppedAside = true
    },

    /**
     * Returns the closest NPC within `interactRadius` (XZ distance), or null.
     * Uses squared distance to avoid a sqrt per NPC.
     */
    getNearest(playerPosition) {
      const maxSq = CONFIG.npc.interactRadius * CONFIG.npc.interactRadius
      let best = null
      let bestSq = maxSq

      for (const npc of npcs) {
        const dx = npc.mesh.position.x - playerPosition.x
        const dz = npc.mesh.position.z - playerPosition.z
        const dSq = dx * dx + dz * dz
        if (dSq <= bestSq) {
          bestSq = dSq
          best = npc
        }
      }

      return best
    },

    /**
     * Pushes the player out of any solid NPC. Radial (circle) resolution:
     * if the player's centre is inside an NPC's radius, move it back out along
     * the horizontal vector between them. Mutates playerPosition in place.
     */
    resolveCollision(playerPosition) {
      let corrected = false

      for (const npc of npcs) {
        if (!npc.isBlocking) continue

        const minDist = npc.colliderRadius + CONFIG.player.radius
        let dx = playerPosition.x - npc.mesh.position.x
        let dz = playerPosition.z - npc.mesh.position.z
        let distSq = dx * dx + dz * dz

        if (distSq >= minDist * minDist) continue

        let dist = Math.sqrt(distSq)
        // Degenerate case: player exactly on the NPC's centre — pick a default
        // push direction so we never divide by zero.
        if (dist < 1e-5) {
          dx = 0
          dz = 1
          dist = 1
        }

        const push = minDist - dist
        playerPosition.x += (dx / dist) * push
        playerPosition.z += (dz / dist) * push
        corrected = true
      }

      return corrected
    },
  }
}
