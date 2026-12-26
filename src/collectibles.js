import * as THREE from 'three'
import { CONFIG } from './config.js'

// ---------------------------------------------------------------------------
// Collectibles: 4 glowing placeholder gear items scattered in the scene
// ---------------------------------------------------------------------------

// Each entry describes one pickup. Positions are spread around the origin so
// the player has to explore; colours are distinct per item for readability.
export const COLLECTIBLE_DEFS = [
  {
    id: 'guitar',
    label: 'Guitar',
    color: 0xffb347,
    position: new THREE.Vector3(-8, 0, -6),
  },
  {
    id: 'pedal',
    label: 'Distortion Pedal',
    color: 0x7c5cff,
    position: new THREE.Vector3(9, 0, -3),
  },
  {
    id: 'interface',
    label: 'Audio Interface',
    color: 0x33d6a6,
    position: new THREE.Vector3(-4, 0, 10),
  },
  {
    id: 'phone',
    label: 'Smartphone',
    color: 0xff5d8f,
    position: new THREE.Vector3(7, 0, 9),
  },
]

/**
 * Builds one placeholder mesh per collectible. Shapes are deliberately simple
 * but distinguishable: guitar body, pedal box, interface slab, phone slab.
 */
function createCollectibleMesh(def) {
  const group = new THREE.Group()
  group.name = `Collectible_${def.id}`

  // Glowing, slightly metallic material shared by the item's parts.
  const material = new THREE.MeshStandardMaterial({
    color: def.color,
    emissive: def.color,
    emissiveIntensity: CONFIG.collectibles.glowIntensity,
    roughness: 0.3,
    metalness: 0.6,
  })

  switch (def.id) {
    case 'guitar': {
      // Body: flattened sphere + a thin neck reaching upward.
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.55, 20, 16), material)
      body.scale.set(1, 1.25, 0.35)
      group.add(body)
      const neck = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 1.1, 0.12),
        material,
      )
      neck.position.y = 0.85
      group.add(neck)
      break
    }
    case 'pedal': {
      // A small stompbox.
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.4, 0.9), material)
      group.add(box)
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.12, 12), material)
      knob.position.y = 0.26
      group.add(knob)
      break
    }
    case 'interface': {
      // A low rectangular slab with two little knobs.
      const slab = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.28, 0.65), material)
      group.add(slab)
      for (const x of [-0.25, 0.25]) {
        const knob = new THREE.Mesh(
          new THREE.CylinderGeometry(0.09, 0.09, 0.1, 12),
          material,
        )
        knob.position.set(x, 0.18, 0)
        group.add(knob)
      }
      break
    }
    case 'phone':
    default: {
      // A thin upright slab (smartphone).
      const phone = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.85, 0.08), material)
      group.add(phone)
      break
    }
  }

  group.traverse((child) => {
    if (child.isMesh) child.castShadow = true
  })

  // A small coloured point light gives the item a real "glow" on the floor
  // (emissive alone only brightens the mesh itself, and ACES tone mapping
  // desaturates very strong emissive values toward white).
  const glow = new THREE.PointLight(def.color, CONFIG.collectibles.lightIntensity, CONFIG.collectibles.lightDistance)
  glow.castShadow = false
  group.add(glow)

  return group
}

/**
 * Creates all collectibles and owns their idle animation. Pickup detection
 * lives separately in checkPickups() so the two concerns stay independent.
 * Returns { items, animate(elapsed, dt) }.
 */
export function createCollectibles(scene) {
  const cfg = CONFIG.collectibles
  const items = COLLECTIBLE_DEFS.map((def) => {
    const mesh = createCollectibleMesh(def)
    mesh.position.copy(def.position)
    mesh.position.y = cfg.floatHeight
    scene.add(mesh)
    return {
      ...def,
      mesh,
      // Each item bobs with its own phase so they don't move in lockstep.
      phase: Math.random() * Math.PI * 2,
      collected: false,
    }
  })

  return {
    items,
    /** Animates every live item (spin + bob). Call once per frame. */
    animate(elapsed, dt) {
      for (const item of items) {
        if (item.collected) continue
        item.mesh.rotation.y += cfg.spinSpeed * dt
        item.mesh.position.y =
          cfg.floatHeight +
          Math.sin(elapsed * cfg.floatSpeed + item.phase) * cfg.floatAmplitude
      }
    },
  }
}

/**
 * Checks the player against every uncollected item and returns the ones that
 * were picked up this frame. Uses a horizontal (XZ) distance so the player can
 * grab gear while mid-jump without needing to match its exact height.
 */
export function checkPickups(items, playerPosition, pickupRadius) {
  const pickedUp = []
  const radiusSq = pickupRadius * pickupRadius

  for (const item of items) {
    if (item.collected) continue

    const dx = item.mesh.position.x - playerPosition.x
    const dz = item.mesh.position.z - playerPosition.z
    if (dx * dx + dz * dz <= radiusSq) {
      pickedUp.push(item)
    }
  }

  return pickedUp
}
