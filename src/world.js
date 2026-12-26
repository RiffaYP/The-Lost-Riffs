import * as THREE from 'three'
import { CONFIG } from './config.js'
import { STAGE } from './stage.js'

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------
export function createRenderer(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(window.innerWidth, window.innerHeight)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1
  container.appendChild(renderer.domElement)

  // Keep the aspect ratio correct on window resize.
  window.addEventListener('resize', () => {
    const w = window.innerWidth
    const h = window.innerHeight
    renderer.setSize(w, h)
    // Camera itself is updated by ThirdPersonCamera, but we store the aspect here.
    renderer.cameraAspect = w / h
  })

  return renderer
}

// ---------------------------------------------------------------------------
// World: floor, grid, lights, sky
// ---------------------------------------------------------------------------
export function createWorld(scene) {
  // --- Sky / background ------------------------------------------------------
  scene.background = new THREE.Color(0x2b3050)
  scene.fog = new THREE.Fog(0x2b3050, 45, 140)

  // --- Floor ----------------------------------------------------------------
  const floorGeometry = new THREE.PlaneGeometry(
    CONFIG.world.groundSize,
    CONFIG.world.groundSize,
  )
  const floorMaterial = new THREE.MeshStandardMaterial({
    color: 0x3d4363,
    roughness: 0.92,
    metalness: 0.05,
  })
  const floor = new THREE.Mesh(floorGeometry, floorMaterial)
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  floor.name = 'Floor'
  scene.add(floor)

  // --- Reference grid -------------------------------------------------------
  const grid = new THREE.GridHelper(
    CONFIG.world.groundSize,
    CONFIG.world.gridDivisions,
    0x8fa8ff, // centre line colour
    0x5b6690, // grid line colour
  )
  grid.position.y = 0.001 // Lift slightly to avoid z-fighting with the floor
  scene.add(grid)

  // --- Walls ----------------------------------------------------------------
  const wallHeight = 8
  const wallThickness = 0.4
  const playAreaSize = CONFIG.boundaries.halfSize * 2
  const wallMaterial = new THREE.MeshStandardMaterial({
    color: 0x2a2d42,
    roughness: 0.85,
    metalness: 0.1,
  })

  // North wall (back, +Z side)
  const northWall = new THREE.Mesh(
    new THREE.BoxGeometry(playAreaSize + wallThickness * 2, wallHeight, wallThickness),
    wallMaterial,
  )
  northWall.position.set(0, wallHeight / 2, CONFIG.boundaries.halfSize)
  northWall.receiveShadow = true
  northWall.castShadow = true
  scene.add(northWall)

  // South wall (front, -Z side) — solid; the map is fully enclosed.
  const southWall = new THREE.Mesh(
    new THREE.BoxGeometry(playAreaSize + wallThickness * 2, wallHeight, wallThickness),
    wallMaterial,
  )
  southWall.position.set(0, wallHeight / 2, -CONFIG.boundaries.halfSize)
  southWall.receiveShadow = true
  southWall.castShadow = true
  scene.add(southWall)

  // East wall (right, +X side)
  const eastWall = new THREE.Mesh(
    new THREE.BoxGeometry(wallThickness, wallHeight, playAreaSize),
    wallMaterial,
  )
  eastWall.position.set(CONFIG.boundaries.halfSize, wallHeight / 2, 0)
  eastWall.receiveShadow = true
  eastWall.castShadow = true
  scene.add(eastWall)

  // West wall (left, -X side)
  const westWall = new THREE.Mesh(
    new THREE.BoxGeometry(wallThickness, wallHeight, playAreaSize),
    wallMaterial,
  )
  westWall.position.set(-CONFIG.boundaries.halfSize, wallHeight / 2, 0)
  westWall.receiveShadow = true
  westWall.castShadow = true
  scene.add(westWall)

  // --- Stage props ---------------------------------------------------------
  // Solid props also register an XZ collider box so the player can't walk
  // through them. Axis-aligned (ignores crate rotation) — close enough for a
  // sandbox and far cheaper than OBB tests.
  const propBoxes = []

  /** Adds a prop mesh + an axis-aligned collider derived from its footprint. */
  function addProp(mesh, halfX, halfZ, label) {
    mesh.castShadow = true
    mesh.receiveShadow = true
    scene.add(mesh)
    const p = mesh.position
    propBoxes.push({
      minX: p.x - halfX,
      maxX: p.x + halfX,
      minZ: p.z - halfZ,
      maxZ: p.z + halfZ,
      label,
    })
  }

  const speakerMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 })
  // Speakers left/right of the stage.
  for (let i = 0; i < 2; i++) {
    const left = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.8, 0.8), speakerMat)
    left.position.set(-STAGE.width / 2 + 1 - i * 1.5, 0.9, STAGE.center.z - 1)
    addProp(left, 0.6, 0.4, `speaker-left-${i}`)

    const right = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.8, 0.8), speakerMat)
    right.position.set(STAGE.width / 2 - 1 + i * 1.5, 0.9, STAGE.center.z - 1)
    addProp(right, 0.6, 0.4, `speaker-right-${i}`)
  }

  // Amp stacks.
  const ampMat = new THREE.MeshStandardMaterial({ color: 0x2a2a2a, roughness: 0.7 })
  for (const x of [-5, 5]) {
    const amp = new THREE.Mesh(new THREE.BoxGeometry(1, 0.8, 0.6), ampMat)
    amp.position.set(x, 0.4, STAGE.center.z + 3)
    addProp(amp, 0.5, 0.3, `amp-${x}`)
  }

  // Scattered crates (collider uses the unrotated footprint).
  const crateMat = new THREE.MeshStandardMaterial({ color: 0x5a4a3a, roughness: 0.9 })
  const cratePositions = [
    [-12, 0, -8],
    [14, 0, -5],
    [-15, 0, 8],
    [10, 0, 12],
  ]
  cratePositions.forEach(([x, y, z], i) => {
    const crate = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 1.5), crateMat)
    crate.position.set(x, y + 0.6, z)
    crate.rotation.y = Math.random() * Math.PI * 2
    addProp(crate, 0.75, 0.75, `crate-${i}`)
  })

  // --- Lighting -------------------------------------------------------------
  const ambient = new THREE.AmbientLight(0xffffff, 0.6)
  scene.add(ambient)

  const sun = new THREE.DirectionalLight(0xfff2e0, 1.8)
  sun.position.set(18, 26, 12)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.camera.near = 1
  sun.shadow.camera.far = 90
  sun.shadow.camera.left = -40
  sun.shadow.camera.right = 40
  sun.shadow.camera.top = 40
  sun.shadow.camera.bottom = -40
  sun.shadow.bias = -0.0005
  scene.add(sun)
  scene.add(sun.target)

  const rim = new THREE.DirectionalLight(0x6f8cff, 0.5)
  rim.position.set(-14, 10, -16)
  scene.add(rim)

  const hemi = new THREE.HemisphereLight(0x8fa8ff, 0x2a2d3e, 0.7)
  scene.add(hemi)

  // Stage spotlights
  const spotColors = [0xff3366, 0x3366ff, 0xaa33ff]
  spotColors.forEach((color, i) => {
    const spot = new THREE.SpotLight(color, 80, 25, Math.PI / 6, 0.3)
    spot.position.set((i - 1) * 6, 12, STAGE.center.z - 8)
    spot.target.position.set((i - 1) * 3, 0.5, STAGE.center.z + 2)
    spot.castShadow = false
    scene.add(spot)
    scene.add(spot.target)
  })

  // Accent point lights on props
  const accentLight1 = new THREE.PointLight(0xff6633, 2, 8)
  accentLight1.position.set(-12, 2, -8)
  scene.add(accentLight1)

  const accentLight2 = new THREE.PointLight(0x33ff66, 2, 8)
  accentLight2.position.set(14, 2, -5)
  scene.add(accentLight2)

  return { floor, grid, sun, propBoxes }
}
