import assert from 'node:assert/strict';
import { Scene, Group, Mesh, InstancedMesh, BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, Matrix4, Box3 } from '../atlantis-renderer/vendor/tidewater/src/engine/index.js';
import { Material } from '../atlantis-renderer/vendor/tidewater/src/engine/render/Material.js';
import { Viewer } from '../atlantis-renderer/frontend/webgpu/viewer.js';
import { installShadowCasterBatching } from '../atlantis-renderer/frontend/webgpu/shadow_caster_batching.js';

let boundsScans = 0;
function geometry(width = 1) {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute([0,0,0, width,0,0, 0,1,0], 3));
  const compute = g.computeBoundingBox;
  g.computeBoundingBox = function () { boundsScans++; return compute.call(this); };
  return g;
}
const material = new Material({ lit: false });
const scene = new Scene(), vehicle = new Group();
scene.add(vehicle);
const unique = new Mesh(geometry(), material);
const shared = geometry(2);
const wheelA = new Mesh(shared, material), wheelB = new Mesh(shared, material);
const tracks = new InstancedMesh(geometry(.5), material, 2);
tracks.setMatrixAt(1, new Matrix4().makeTranslation(2, 0, 0));
vehicle.add(unique, wheelA, wheelB, tracks);
const groundA = new Mesh(geometry(4), material), groundB = new Mesh(geometry(5), material);
groundB.position.x = 6;
scene.add(groundA, groundB);
scene.traverse(o => { if (o.isMesh) o.castShadow = true; });
scene.updateMatrixWorld(true);
const renderer = { collect() { return { opaque: [], transparent: [] }; } };
const viewer = { frame: 0, scene, shadowRevision: 0, cameraRevision: 0, shadowCacheRevision: 0,
  meshRenderer: { nativeCasterBounds: new Map([[vehicle, {}]]) },
  pointShadows: { invalidateObjects: () => null, invalidate() {} },
  shadows: { cascades: [{ dirty: false }] },
  receiverShadows: { enabled: true, invalidate() {} },
};
const unified = installShadowCasterBatching(renderer, { viewer, Mesh, InstancedMesh, BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, Material, global: false });
viewer.shadowUnified = unified;
const prepare = () => { viewer.frame++; unified.prepare(scene, { kind: 'depth', apsShadowUnified: true }); };
prepare();
Viewer.prototype.invalidateObjectTransforms.call(viewer, [vehicle]);
prepare();
assert.equal(unified.broken, false);
assert.equal(viewer.shadowRevision, 0, 'Motion with no point-light cache must preserve structural revision');
const layout = unified.batches.slice(), rebuilds = unified.rebuildCount, scans = boundsScans;
const staticAtlas = layout.find(b => b.kind === 'merged');
assert.ok(staticAtlas, 'Static unique meshes should retain their merged atlas');
for (const object of [unique, wheelA, wheelB, tracks]) {
  const batch = layout.find(b => b.sourceObjects.has(object));
  assert.equal(batch?.kind, 'instanced', 'Unique and repeated moving meshes must all use reusable geometry');
  assert.equal(batch.geometry, object.geometry);
}
const near = (a, b) => {
  assert.equal(a.length, b.length);
  a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 2e-5, `${x} vs ${b[i]}`));
};
for (let frame = 1; frame <= 120; frame++) {
  vehicle.position.set(frame / 20, 0, -frame / 30);
  vehicle.rotation.y = frame / 100;
  unique.rotation.x = frame / 90;
  tracks.setMatrixAt(1, new Matrix4().makeTranslation(2 + frame / 100, 0, 0));
  tracks.instanceMatrix.needsUpdate = true;
  Viewer.prototype.invalidateObjectTransforms.call(viewer, [vehicle, unique]);
  prepare();
  assert.equal(unified.rebuildCount, rebuilds, 'Pure motion must never repack shadow geometry');
  assert.equal(boundsScans, scans, 'Pure motion must never scan source vertices for shadow bounds');
  assert.equal(unified.batches.find(b => b.kind === 'merged'), staticAtlas);
  for (const batch of unified.batches.filter(b => b.kind === 'instanced')) {
    const expectedBox = new Box3().makeEmpty();
    for (const entry of batch.entries) {
      const world = entry.object.matrixWorld.clone();
      if (entry.instanceIndex !== null) {
        world.multiply(new Matrix4().fromArray(entry.object.instanceMatrix.array, entry.instanceIndex * 16));
      }
      const actual = batch.mesh.matrixWorld.clone().multiply(new Matrix4().fromArray(batch.mesh.instanceMatrix.array, entry.index * 16));
      near(actual.elements, world.elements);
      expectedBox.union(batch.geometry.boundingBox.clone().applyMatrix4(world));
    }
    near(batch.worldBox.min, expectedBox.min.toArray());
    near(batch.worldBox.max, expectedBox.max.toArray());
  }
}
assert.ok(viewer.meshRenderer.nativeCasterBounds.get(vehicle).max[0] > 1, 'Nested movement must update the registered asset bounds');
const oldBounds = viewer.meshRenderer.nativeCasterBounds.get(vehicle);
unique.position.y += 3;
Viewer.prototype.invalidateObjectTransforms.call(viewer, [unique]);
assert.notDeepEqual(viewer.meshRenderer.nativeCasterBounds.get(vehicle), oldBounds);
assert.equal(viewer.shadowRevision, 0);

unique.visible = false;
prepare();
assert.equal(unified.rebuildCount, rebuilds + 1, 'Visibility must still rebuild caster membership');
assert.ok(!unified.batches.some(b => b.sourceObjects.has(unique)));
unique.visible = true;
prepare();
const beforeGeometry = unified.rebuildCount;
unique.geometry.attributes.position.setXYZ(1, 3, 0, 0);
unique.geometry.attributes.position.needsUpdate = true;
prepare();
assert.equal(unified.rebuildCount, beforeGeometry + 1, 'Geometry edits must still refresh shadow bounds and batches');
assert.equal(unified.batches.find(b => b.sourceObjects.has(unique)).localBox.max[0], 3);
console.log('Moving shadows: 120 frames, nested pose, instances, stable geometry, bounds, visibility and geometry edits passed.');
