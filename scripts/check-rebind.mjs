// Verifies the player rig, orientation convention, and retargetClipWorld()
// directly against male_character_rigged.fbx and all 4 Mixamo clips:
//   - Core bones (including Chest -> mixamorigSpine2) all receive tracks
//   - Zero NaN values in any track
//   - Retargeted world limb directions closely match Mixamo source at 0/25/50/75%
//   - Idle arms hang beside the torso (not crossed inward through the chest)
//   - Hips.position has zero horizontal X/Z drift (and locked Y for jump)
//
//   node scripts/check-rebind.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const models = join(here, '..', 'public', 'models')

globalThis.window = globalThis
globalThis.self = globalThis
// Minimal DOM shims so FBXLoader can parse embedded textures without choking.
class FakeImage {
  constructor() {
    this.style = {}
  }
  addEventListener() {}
  removeEventListener() {}
}
globalThis.Image = FakeImage
globalThis.document = {
  createElementNS: () => new FakeImage(),
  createElement: () => new FakeImage(),
}

const THREE = await import('three')
const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
const {
  retargetClipWorld,
  collectBoneMap,
  findRestBone,
  createPlayerRoot,
  sanitizePlayerMesh,
} = await import('../src/player.js')

const assert = (cond, msg) => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
}

function parseFbx(name) {
  const buf = readFileSync(join(models, name))
  return new FBXLoader().parse(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    '',
  )
}

function boneDir(boneA, boneB, out) {
  const pa = new THREE.Vector3().setFromMatrixPosition(boneA.matrixWorld)
  const pb = new THREE.Vector3().setFromMatrixPosition(boneB.matrixWorld)
  return out.subVectors(pb, pa).normalize()
}

// --- Verify spawn orientation convention (0 = +Z, PI = -Z) -----------------
const testScene = new THREE.Scene()
const testRoot = createPlayerRoot(testScene)
assert(
  Math.abs(testRoot.rotation.y - Math.PI) < 1e-6,
  `player root should spawn facing -Z (PI), got ${testRoot.rotation.y}`,
)

// --- Load player model -----------------------------------------------------
const playerModel = parseFbx('male_character_rigged.fbx')
playerModel.scale.setScalar(0.01)
playerModel.updateMatrixWorld(true)
const playerBones = collectBoneMap(playerModel)

assert(playerBones.size > 20, 'player FBX must expose a skeleton')
assert(playerBones.has('Hips'), 'player must expose a "Hips" bone')
assert(playerBones.has('Chest'), 'player must expose a "Chest" bone')

const CORE_BONES = [
  'Hips',
  'Spine',
  'Chest',
  'Neck',
  'Head',
  'LeftArm',
  'LeftForeArm',
  'LeftHand',
  'RightArm',
  'RightForeArm',
  'RightHand',
  'LeftUpLeg',
  'LeftLeg',
  'LeftFoot',
  'RightUpLeg',
  'RightLeg',
  'RightFoot',
]

const ARM_PAIRS = [
  ['LeftArm', 'LeftForeArm'],
  ['LeftForeArm', 'LeftHand'],
  ['RightArm', 'RightForeArm'],
  ['RightForeArm', 'RightHand'],
]

const LEG_PAIRS = [
  ['LeftUpLeg', 'LeftLeg'],
  ['LeftLeg', 'LeftFoot'],
  ['RightUpLeg', 'RightLeg'],
  ['RightLeg', 'RightFoot'],
]

const CLIPS = [
  ['idle', 'Idle.fbx'],
  ['walk', 'Walking_male.fbx'],
  ['run', 'Run.fbx'],
  ['jump', 'Jumping.fbx'],
]

const tgtHipsRest = playerBones.get('Hips').position.clone()

for (const [key, file] of CLIPS) {
  // Fresh target & source instances per clip so mixers never bleed state.
  const srcRoot = parseFbx(file)
  const srcClip = srcRoot.animations?.[0]
  assert(!!srcClip, `${file} must contain an animation clip`)

  let srcSkinned = null
  srcRoot.traverse((o) => {
    if (!srcSkinned && o.isSkinnedMesh) srcSkinned = o
  })
  const srcBones = collectBoneMap(srcRoot)

  const tgtRoot = parseFbx('male_character_rigged.fbx')
  tgtRoot.scale.setScalar(0.01)
  tgtRoot.updateMatrixWorld(true)
  const sanitizeStats = sanitizePlayerMesh(tgtRoot)
  assert(
    sanitizeStats.cutTriangles === 0,
    `[${key}] sanitizePlayerMesh must not cut triangles, got ${sanitizeStats.cutTriangles}`,
  )
  assert(
    sanitizeStats.reassignedKeys > 100 && sanitizeStats.reassignedKeys < 1500,
    `[${key}] unexpected reassignedKeys count: ${sanitizeStats.reassignedKeys}`,
  )
  const tgtBones = collectBoneMap(tgtRoot)

  const retargeted = retargetClipWorld(
    srcClip,
    key,
    { root: srcRoot, bones: srcBones, skinned: srcSkinned },
    { root: tgtRoot, bones: tgtBones },
  )
  assert(!!retargeted, `retargetClipWorld returned null for ${key}`)

  // 1. Core bone tracks present (including Chest)
  for (const bName of CORE_BONES) {
    const track = retargeted.tracks.find((t) => t.name === `${bName}.quaternion`)
    assert(!!track, `[${key}] missing quaternion track for ${bName}`)
  }

  // 2. Zero NaN values across all tracks
  for (const track of retargeted.tracks) {
    for (let i = 0; i < track.values.length; i++) {
      assert(Number.isFinite(track.values[i]), `[${key}] non-finite value in ${track.name}[${i}]`)
    }
  }

  // 3. Hips.position drift check
  const hipsPosTrack = retargeted.tracks.find((t) => t.name === 'Hips.position')
  assert(!!hipsPosTrack, `[${key}] missing Hips.position track`)
  let maxXZDrift = 0
  let maxYDelta = 0
  for (let i = 0; i < hipsPosTrack.values.length; i += 3) {
    const dx = Math.abs(hipsPosTrack.values[i] - tgtHipsRest.x)
    const dy = Math.abs(hipsPosTrack.values[i + 1] - tgtHipsRest.y)
    const dz = Math.abs(hipsPosTrack.values[i + 2] - tgtHipsRest.z)
    maxXZDrift = Math.max(maxXZDrift, dx, dz)
    maxYDelta = Math.max(maxYDelta, dy)
  }
  assert(maxXZDrift < 1e-4, `[${key}] Hips horizontal X/Z drift too large: ${maxXZDrift}`)
  if (key === 'jump') {
    assert(maxYDelta < 1e-4, `[jump] Hips Y should be locked to rest, got max delta ${maxYDelta}`)
  }

  // 4. Evaluate both rigs with real AnimationMixers at 0%, 25%, 50%, 75%
  const srcMixer = new THREE.AnimationMixer(srcSkinned ?? srcRoot)
  const srcAction = srcMixer.clipAction(srcClip)
  srcAction.setLoop(THREE.LoopOnce, 1)
  srcAction.clampWhenFinished = true
  srcAction.play()

  const tgtMixer = new THREE.AnimationMixer(tgtRoot)
  const tgtAction = tgtMixer.clipAction(retargeted)
  tgtAction.setLoop(THREE.LoopOnce, 1)
  tgtAction.clampWhenFinished = true
  tgtAction.play()

  const vSrc = new THREE.Vector3()
  const vTgt = new THREE.Vector3()
  let maxArmErr = 0
  let maxLegErr = 0

  for (const frac of [0, 0.25, 0.5, 0.75]) {
    const t = srcClip.duration * frac
    srcMixer.setTime(t)
    srcRoot.updateMatrixWorld(true)
    tgtMixer.setTime(t)
    tgtRoot.updateMatrixWorld(true)

    for (const [a, b] of ARM_PAIRS) {
      const sa = findRestBone(srcBones, a)
      const sb = findRestBone(srcBones, b)
      const ta = tgtBones.get(a)
      const tb = tgtBones.get(b)
      boneDir(sa, sb, vSrc)
      boneDir(ta, tb, vTgt)
      const deg = THREE.MathUtils.radToDeg(vSrc.angleTo(vTgt))
      maxArmErr = Math.max(maxArmErr, deg)
    }

    for (const [a, b] of LEG_PAIRS) {
      const sa = findRestBone(srcBones, a)
      const sb = findRestBone(srcBones, b)
      const ta = tgtBones.get(a)
      const tb = tgtBones.get(b)
      boneDir(sa, sb, vSrc)
      boneDir(ta, tb, vTgt)
      const deg = THREE.MathUtils.radToDeg(vSrc.angleTo(vTgt))
      maxLegErr = Math.max(maxLegErr, deg)
    }

    // Idle check: hands must stay outside the torso (not crossed inward).
    if (key === 'idle' && frac === 0) {
      const lHandX = new THREE.Vector3().setFromMatrixPosition(tgtBones.get('LeftHand').matrixWorld).x
      const rHandX = new THREE.Vector3().setFromMatrixPosition(tgtBones.get('RightHand').matrixWorld).x
      const hipsX = new THREE.Vector3().setFromMatrixPosition(tgtBones.get('Hips').matrixWorld).x
      assert(lHandX > hipsX + 0.1, `[idle] LeftHand crossed inward (lHandX=${lHandX.toFixed(3)}, hipsX=${hipsX.toFixed(3)})`)
      assert(rHandX < hipsX - 0.1, `[idle] RightHand crossed inward (rHandX=${rHandX.toFixed(3)}, hipsX=${hipsX.toFixed(3)})`)
    }
  }

  console.log(
    `[${key.padEnd(4)}] tracks=${retargeted.tracks.length} dur=${srcClip.duration.toFixed(2)}s maxArmErr=${maxArmErr.toFixed(1)}deg maxLegErr=${maxLegErr.toFixed(1)}deg hipsXZDrift=${maxXZDrift.toFixed(5)} hipsYDelta=${maxYDelta.toFixed(2)}cm`,
  )

  assert(maxArmErr < 15, `[${key}] arm angular error too high: ${maxArmErr.toFixed(1)}deg`)
  assert(maxLegErr < 35, `[${key}] leg angular error too high: ${maxLegErr.toFixed(1)}deg`)

  // 5. Verify posed mesh edge stretch across ALL triangles on idle, walk, jump.
  if (key === 'idle' || key === 'walk' || key === 'jump') {
    let skinnedMesh = null
    tgtRoot.traverse((o) => {
      if (!skinnedMesh && o.isSkinnedMesh) skinnedMesh = o
    })
    assert(!!skinnedMesh, `[${key}] missing SkinnedMesh for stretch check`)

    const geo = skinnedMesh.geometry
    const pos = geo.attributes.position
    const idx = geo.index
    const triCount = Math.floor((idx ? idx.count : pos.count) / 3)

    // Capture rest positions once from a fresh un-animated clone.
    const restRoot = parseFbx('male_character_rigged.fbx')
    restRoot.scale.setScalar(0.01)
    restRoot.updateMatrixWorld(true)
    let restMesh = null
    restRoot.traverse((o) => {
      if (!restMesh && o.isSkinnedMesh) restMesh = o
    })
    const restVerts = new Array(pos.count)
    const tmpV = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      restVerts[i] = new THREE.Vector3()
        .fromBufferAttribute(pos, i)
        .applyMatrix4(restMesh.matrixWorld)
    }

    const sampleFracs =
      key === 'idle' ? [0, 0.5] : key === 'walk' ? [0.1, 0.35, 0.6, 0.85] : [0.25, 0.4, 0.55, 0.75]
    let maxStretch = 0
    for (const frac of sampleFracs) {
      tgtMixer.setTime(srcClip.duration * frac)
      tgtRoot.updateMatrixWorld(true)
      skinnedMesh.skeleton.update()

      const posedVerts = new Array(pos.count)
      for (let i = 0; i < pos.count; i++) {
        tmpV.fromBufferAttribute(pos, i)
        skinnedMesh.applyBoneTransform(i, tmpV)
        tmpV.applyMatrix4(skinnedMesh.matrixWorld)
        posedVerts[i] = tmpV.clone()
      }

      for (let t = 0; t < triCount; t++) {
        const a = idx ? idx.getX(t * 3) : t * 3
        const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1
        const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2
        const pairs = [[a, b], [b, c], [c, a]]
        for (let p = 0; p < 3; p++) {
          const u = pairs[p][0]
          const w = pairs[p][1]
          const rLen = restVerts[u].distanceTo(restVerts[w])
          if (rLen < 1e-4) continue
          const diff = posedVerts[u].distanceTo(posedVerts[w]) - rLen
          if (diff > maxStretch) maxStretch = diff
        }
      }
    }

    console.log(
      `  mesh check [${key}]: tris=${triCount} cut=${sanitizeStats.cutTriangles} reassigned=${sanitizeStats.reassignedKeys} maxStretch=+${maxStretch.toFixed(3)}m`,
    )
    const limit = key === 'idle' ? 0.08 : key === 'walk' ? 0.18 : 0.25
    assert(
      maxStretch < limit,
      `[${key}] mesh edge stretch too large: +${maxStretch.toFixed(3)}m (limit ${limit}m)`,
    )
  }
}

console.log('PASS: all 4 clips retargeted accurately onto male_character_rigged.fbx.')
