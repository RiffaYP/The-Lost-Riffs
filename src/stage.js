import * as THREE from 'three'

// ---------------------------------------------------------------------------
// Stage: shared geometry of the band platform.
// The stage sits at the +Z end of the map. Jason stands in the gap and acts as
// a solid wall until every piece of gear is collected.
// ---------------------------------------------------------------------------
export const STAGE = {
  center: new THREE.Vector3(0, 0, 26),
  width: 16,
  depth: 10,
}

/** Z coordinate of the stage's front (stage-entrance) edge. */
STAGE.frontZ = STAGE.center.z - STAGE.depth / 2
/** Z coordinate of the stage's back edge. */
STAGE.backZ = STAGE.center.z + STAGE.depth / 2

/**
 * True when the player is physically on the stage platform — i.e. they have
 * walked past the bouncer's line (STAGE.frontZ) and are within the platform's
 * XZ footprint. Used to decide the win condition.
 */
export function isPlayerOnStage(position) {
  const halfWidth = STAGE.width / 2
  return (
    position.z >= STAGE.frontZ &&
    position.z <= STAGE.backZ &&
    Math.abs(position.x - STAGE.center.x) <= halfWidth
  )
}
