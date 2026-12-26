import * as THREE from 'three'
import { CONFIG } from './config.js'
import { STAGE } from './stage.js'

// ---------------------------------------------------------------------------
// World & stage boundaries (invisible collision walls)
// ---------------------------------------------------------------------------
// Every wall is a THREE.Box3. The player is treated as a vertical cylinder;
// we resolve against each box on the XZ plane (walls are tall enough that the
// player can never jump over them), pushing them out along the shallowest
// axis. This is the classic "AABB vs circle" resolution.
// ---------------------------------------------------------------------------
export function createBoundaries(propBoxes = []) {
  const cfg = CONFIG.boundaries
  const half = cfg.halfSize
  const h = cfg.wallHeight
  const boxes = []

  /** Adds a wall box from min/max corners and returns it. */
  function addBox(minX, minY, minZ, maxX, maxY, maxZ, label) {
    const box = new THREE.Box3(
      new THREE.Vector3(minX, minY, minZ),
      new THREE.Vector3(maxX, maxY, maxZ),
    )
    box.label = label
    boxes.push(box)
    return box
  }

  // --- Map edges: four thick slabs surrounding the play area ----------------
  // Thickness is arbitrary (they're invisible); 4 units is plenty.
  const t = 4
  addBox(-half - t, 0, -half - t, -half, h, half + t, 'boundary-west')
  addBox(half, 0, -half - t, half + t, h, half + t, 'boundary-east')
  addBox(-half - t, 0, -half - t, half + t, h, -half, 'boundary-south')
  addBox(-half - t, 0, half, half + t, h, half + t, 'boundary-north')

  // --- Stage structure -----------------------------------------------------
  // The stage FRONT must stay open (that's the entrance the player walks
  // through to win), so we only wall off the back and the two sides. This
  // stops the player walking off the edges of the platform.
  const stageHalfW = STAGE.width / 2
  const stageBackZ = STAGE.backZ
  const stageFrontZ = STAGE.frontZ
  const stageWallT = 0.6
  const stageWallH = 5

  // Back wall (behind the backdrop, same place as the visible backdrop mesh).
  addBox(
    STAGE.center.x - stageHalfW, 0, stageBackZ,
    STAGE.center.x + stageHalfW, stageWallH, stageBackZ + stageWallT,
    'stage-back',
  )
  // Left and right walls along the platform (open at the front).
  addBox(
    STAGE.center.x - stageHalfW - stageWallT, 0, stageFrontZ,
    STAGE.center.x - stageHalfW, stageWallH, stageBackZ,
    'stage-left',
  )
  addBox(
    STAGE.center.x + stageHalfW, 0, stageFrontZ,
    STAGE.center.x + stageHalfW + stageWallT, stageWallH, stageBackZ,
    'stage-right',
  )

  // --- Solid props (crates, speakers, amps) --------------------------------
  // Provided by createWorld so props only need to be placed once. Tall enough
  // to block the player; the resolve() skip only trips when feet clear the top.
  const propHeight = 2
  for (const p of propBoxes) {
    addBox(p.minX, 0, p.minZ, p.maxX, propHeight, p.maxZ, p.label)
  }

  return {
    boxes,

    /**
     * Pushes `position` (the player's feet, mutated in place) out of any wall.
     * Uses circle-vs-AABB: find the closest point on the box to the player,
     * then push along the separation vector. Handles the case where the player
     * is standing inside the box (deepest-axis ejection).
     *
     * Returns true if any correction was applied.
     */
    resolve(position, radius) {
      let corrected = false

      for (const box of boxes) {
        // Skip boxes the player can't touch vertically (feet above the top).
        if (position.y >= box.max.y) continue

        const closestX = THREE.MathUtils.clamp(position.x, box.min.x, box.max.x)
        const closestZ = THREE.MathUtils.clamp(position.z, box.min.z, box.max.z)
        const dx = position.x - closestX
        const dz = position.z - closestZ
        const distSq = dx * dx + dz * dz

        if (distSq > radius * radius) continue // outside -> no collision

        if (distSq > 1e-8) {
          // Player centre is outside the box: push out along the normal.
          const dist = Math.sqrt(distSq)
          const push = radius - dist
          position.x += (dx / dist) * push
          position.z += (dz / dist) * push
        } else {
          // Player centre is INSIDE the box: eject along the shallowest axis.
          const toMinX = position.x - box.min.x
          const toMaxX = box.max.x - position.x
          const toMinZ = position.z - box.min.z
          const toMaxZ = box.max.z - position.z
          const minPen = Math.min(toMinX, toMaxX, toMinZ, toMaxZ)

          if (minPen === toMinX) position.x = box.min.x - radius
          else if (minPen === toMaxX) position.x = box.max.x + radius
          else if (minPen === toMinZ) position.z = box.min.z - radius
          else position.z = box.max.z + radius
        }

        corrected = true
      }

      return corrected
    },
  }
}
