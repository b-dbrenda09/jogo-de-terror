import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CaptureFace, AnomalyMaterial } from '../src/systems/CaptureFace.js';
import { CaptureSequence } from '../src/systems/CaptureSequence.js';
import { Ghost } from '../src/systems/Ghost.js';

// The apparition smoke texture only needs a small canvas surface in this model check.
globalThis.document = {
  createElement: () => ({
    width: 0,
    height: 0,
    getContext: () => ({
      createRadialGradient: () => ({ addColorStop() {} }),
      fillRect() {},
    }),
  }),
};

function assertGrayModel(root, label) {
  root.traverse((object) => {
    if (!object.isMesh && !object.isPoints) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (material.color) {
        const channels = [material.color.r, material.color.g, material.color.b];
        assert.ok(Math.max(...channels) - Math.min(...channels) < 1e-6,
          `${label}: tinted material ${material.name || material.type}`);
      }
      if (material.isMeshStandardMaterial) {
        assert.ok(material.roughness >= 0.6, `${label}: non-matte material ${material.name || material.type}`);
      }
    }
    const colors = object.geometry?.getAttribute('color');
    if (!colors) return;
    for (let i = 0; i < colors.count; i++) {
      const channels = [colors.getX(i), colors.getY(i), colors.getZ(i)];
      assert.ok(Math.max(...channels) - Math.min(...channels) < 1e-6,
        `${label}: tinted vertex color on ${object.name || object.type}`);
    }
  });
}

const face = new CaptureFace();
const ghost = new Ghost(new THREE.Scene(), face, 8);
const capture = new CaptureSequence(face, false);
const position = new THREE.Vector3(0, 0, -2);
const player = new THREE.Vector3(0, 0, 0);

for (const mode of ['apparition', 'stalk', 'chase']) {
  if (mode === 'apparition') ghost.appearAt(position, 3, position);
  else if (mode === 'stalk') ghost.startStalk(position, 10);
  else ghost.startChase(position);
  ghost._animate(1 / 60, 1, ghost.distanceTo(player), 0.2, 1.2);
  assertGrayModel(ghost.group, mode);
}

capture.start({
  position: new THREE.Vector3(0, 1.62, 0),
  quaternion: new THREE.Quaternion(),
}, ghost);
capture.update(0.45, {
  position: new THREE.Vector3(0, 1.62, 0),
  quaternion: new THREE.Quaternion(),
});
assertGrayModel(capture.scene, 'capture');
for (const light of [capture.fill, capture.key, capture.side, capture.rim]) {
  const channels = [light.color.r, light.color.g, light.color.b];
  assert.ok(Math.max(...channels) - Math.min(...channels) < 1e-6, 'Capture light is tinted');
}

const shader = { fragmentShader: '#include <opaque_fragment>' };
new AnomalyMaterial().onBeforeCompile(shader);
assert.ok(shader.fragmentShader.includes('outgoingLight = vec3(anomalyLight + anomalyBase * 0.22)'),
  'Anomaly shader does not enforce neutral grayscale');
console.log('OK: apparition, stalk, chase, and capture models use grayscale materials and neutral capture lights.');
