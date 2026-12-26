// ---------------------------------------------------------------------------
// Shared math helpers
// ---------------------------------------------------------------------------

/** Frame-rate-independent angular damping toward `target` (in radians). */
export function dampAngle(current, target, lambda, dt) {
  let delta = target - current
  // Wrap to the shortest path around the circle.
  delta = ((delta + Math.PI) % (Math.PI * 2)) - Math.PI
  if (delta < -Math.PI) delta += Math.PI * 2
  return current + delta * (1 - Math.exp(-lambda * dt))
}
