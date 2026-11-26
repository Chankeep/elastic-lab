import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Mesh, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three'
import { createServer } from 'vite'

let server
let SoftBody
let profiles
let buildModel

before(async () => {
  server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    appType: 'custom',
  })
  const physics = await server.ssrLoadModule('/src/physics/SoftBody.ts')
  const models = await server.ssrLoadModule('/src/models/models.ts')
  SoftBody = physics.SoftBody
  profiles = physics.PHYSICS_PROFILES
  buildModel = models.buildModel
})

after(async () => server?.close())

function surfacePoint(geometry, direction) {
  const position = geometry.getAttribute('position')
  const { index } = geometry
  const a = new Vector3(), b = new Vector3(), c = new Vector3()
  const point = new Vector3()
  let score = -Infinity
  let face
  for (let i = 0; i < index.count; i += 3) {
    const ia = index.getX(i), ib = index.getX(i + 1), ic = index.getX(i + 2)
    a.fromBufferAttribute(position, ia).add(b.fromBufferAttribute(position, ib))
      .add(c.fromBufferAttribute(position, ic)).divideScalar(3)
    const candidate = a.x * direction + a.z * 0.1
    if (candidate <= score) continue
    score = candidate
    point.copy(a)
    face = { a: ia, b: ib, c: ic }
  }
  return { point, face }
}

function verifySignedVolumes(body, description) {
  const { positions, cage: { tetrahedra }, restVolumes } = body
  let total = 0
  for (let i = 0; i < tetrahedra.length; i += 4) {
    const a = tetrahedra[i] * 3, b = tetrahedra[i + 1] * 3
    const c = tetrahedra[i + 2] * 3, d = tetrahedra[i + 3] * 3
    const bx = positions[b] - positions[a]
    const by = positions[b + 1] - positions[a + 1]
    const bz = positions[b + 2] - positions[a + 2]
    const cx = positions[c] - positions[a]
    const cy = positions[c + 1] - positions[a + 1]
    const cz = positions[c + 2] - positions[a + 2]
    const dx = positions[d] - positions[a]
    const dy = positions[d + 1] - positions[a + 1]
    const dz = positions[d + 2] - positions[a + 2]
    const volume = bx * (cy * dz - cz * dy) + by * (cz * dx - cx * dz) + bz * (cx * dy - cy * dx)
    assert.ok(Number.isFinite(volume) && volume > restVolumes[i / 4] * 0.1, description)
    total += volume
  }
  return total
}

for (const kind of ['duck', 'jelly', 'metal', 'silicone']) {
  test(`${kind} keeps its cage oriented during fast pulls and two-sided deformation`, () => {
    const { surface, signedDistance } = buildModel(kind, 'medium')
    const profile = profiles[kind]
    const body = new SoftBody(surface, profile, signedDistance)
    const right = surfacePoint(surface, 1)
    const left = surfacePoint(surface, -1)
    const center = right.point.clone().add(left.point).multiplyScalar(0.5)
    const rightTarget = new Vector3()
    const leftTarget = new Vector3()
    const flick = new Vector3()
    const overreach = profile.maxStretch * 1.1
    for (const iterations of [3, 7]) {
      body.grab(1, right.point, right.face)
      body.grab(2, left.point, left.face)
      for (let frame = 0; frame < 64; frame++) {
        const closing = Math.min(0.93, frame * 0.075)
        body.moveGrab(1, rightTarget.copy(right.point).lerp(center, closing))
        body.moveGrab(2, leftTarget.copy(left.point).lerp(center, closing))
        body.update(1 / 60, iterations)
        verifySignedVolumes(body, `compression, ${iterations} passes, frame ${frame}`)
      }
      for (let frame = 0; frame < 48; frame++) {
        const extension = overreach * Math.min(1, (frame + 1) / 24)
        rightTarget.copy(right.point).x += extension
        leftTarget.copy(left.point).x -= extension
        body.moveGrab(1, rightTarget)
        body.moveGrab(2, leftTarget)
        body.update(1 / 60, iterations)
        verifySignedVolumes(body, `extension, ${iterations} passes, frame ${frame}`)
      }
      body.release(2)
      for (let frame = 0; frame < 64; frame++) {
        flick.set(Math.cos(frame * 0.44) * overreach, Math.sin(frame * 0.6) * overreach, Math.cos(frame * 0.33) * 0.3)
        body.moveGrab(1, rightTarget.copy(right.point).add(flick))
        body.update(1 / 60, iterations)
        verifySignedVolumes(body, `flick, ${iterations} passes, frame ${frame}`)
      }
      assert.ok(body.strain > 0.2, 'cage displaced under drag')
      body.release(1)
      for (let frame = 0; frame < 360 && body.awake; frame++) body.update(1 / 60, iterations)
      assert.equal(body.awake, false, 'cage returns to rest and sleeps')
    }
  })
}

test('pinching silicone compresses the contact axis and pushes out the free surface', () => {
  const { surface, signedDistance } = buildModel('silicone', 'medium')
  const body = new SoftBody(surface, profiles.silicone, signedDistance)
  const mesh = new Mesh(surface)
  const ray = new Raycaster(new Vector3(), new Vector3(0, 0, -1))
  const contacts = [-0.57, 0.57].map(x => {
    ray.ray.origin.set(x, 0, 4)
    return ray.intersectObject(mesh)[0]
  })
  const restVolume = verifySignedVolumes(body, 'uncompressed silicone cage')
  surface.computeBoundingBox()
  const restSize = surface.boundingBox.getSize(new Vector3())

  contacts.forEach(({ point, face }, id) => body.grab(id, point, face))
  const target = new Vector3()
  for (let frame = 0; frame < 50; frame++) {
    const compression = 0.55 * Math.min(1, frame / 20)
    contacts.forEach(({ point }, id) => {
      target.set(point.x * (1 - compression), point.y, point.z - 0.3 * compression)
      body.moveGrab(id, target)
    })
    body.update(1 / 60, 5)
  }

  surface.computeBoundingBox()
  const size = surface.boundingBox.getSize(new Vector3())
  const volume = verifySignedVolumes(body, 'pinched silicone cage')
  assert.ok(size.x < restSize.x * 0.97, 'silicone narrows along the squeeze')
  assert.ok(size.y > restSize.y * 1.08, 'free surface bulges away from the squeeze')
  assert.ok(Math.abs(volume / restVolume - 1) < 0.02, 'silicone retains its volume')
})

test('silicone keeps traction after a fast drag across the body and reverses cleanly', () => {
  const { surface, signedDistance } = buildModel('silicone', 'high')
  const body = new SoftBody(surface, profiles.silicone, signedDistance)
  const mesh = new Mesh(surface)
  const camera = new PerspectiveCamera(34, 1366 / 900, 0.1, 40)
  const height = 4.3
  camera.position.set(0, -0.215, height / (2 * Math.tan(17 * Math.PI / 180)))
  camera.updateMatrixWorld()
  const raycaster = new Raycaster()
  const ndc = new Vector2()
  const start = { x: 0.42, y: 0.62 }
  const cursor = (x, y) => raycaster.setFromCamera(ndc.set(x * 2 - 1, 1 - y * 2), camera)
  const centerDistance = (x, y) => Math.hypot((x - 0.5) * camera.aspect, y - 0.45)
  const grabbedPoint = () => body.deformPoint(hit.point, new Vector3())
  cursor(start.x, start.y)
  const hit = raycaster.intersectObject(mesh)[0]
  const plane = new Plane().setFromNormalAndCoplanarPoint(new Vector3(0, 0, 1), hit.point)
  const scale = (camera.position.z - hit.point.z) * height / camera.position.z
  const target = new Vector3()
  const drag = (x, y, frames) => {
    cursor(x, y)
    raycaster.ray.intersectPlane(plane, target)
    const inward = Math.max(0, centerDistance(start.x, start.y) - centerDistance(x, y))
    target.addScaledVector(raycaster.ray.direction, scale * inward * 0.3)
    for (let frame = 0; frame < frames; frame++) {
      body.moveGrab(1, target)
      body.update(1 / 60, 5)
      verifySignedVolumes(body, `crossing drag, frame ${frame}`)
    }
  }

  body.grab(1, hit.point, hit.face)
  drag(0.69, 0.62, 14)
  const crossed = grabbedPoint().x
  drag(0.725, 0.608, 25)
  const advanced = grabbedPoint().x
  assert.ok(advanced > crossed + 0.08, 'continued drag moves the grabbed surface after the fold')
  drag(0.395, 0.637, 30)
  assert.ok(grabbedPoint().x < advanced - 0.8, 'reversing pulls the same surface back across the body')

  body.release(1)
  for (let frame = 0; frame < 360 && body.awake; frame++) body.update(1 / 60, 5)
  assert.equal(body.awake, false, 'releasing fully relaxes the silicone')
  assert.ok(grabbedPoint().distanceTo(hit.point) < 0.001)
})

test('a reactivated render mesh recovers its original positions and normals after reset', () => {
  const { surface, signedDistance } = buildModel('metal', 'medium')
  const low = buildModel('metal', 'low').surface
  const body = new SoftBody(surface, profiles.metal, signedDistance)
  const originalPositions = surface.getAttribute('position').array.slice()
  const originalNormals = surface.getAttribute('normal').array.slice()
  const handle = surfacePoint(surface, 1)
  body.grab(1, handle.point, handle.face)
  body.moveGrab(1, handle.point.clone().add(new Vector3(0.6, 0.4, -0.08)))
  for (let frame = 0; frame < 32; frame++) body.update(1 / 60)
  assert.notDeepEqual(surface.getAttribute('normal').array, originalNormals)
  body.release(1)
  body.setSurfaceGeometry(low)
  body.reset()
  body.setSurfaceGeometry(surface)
  assert.deepEqual(surface.getAttribute('position').array, originalPositions)
  assert.deepEqual(surface.getAttribute('normal').array, originalNormals)
})
