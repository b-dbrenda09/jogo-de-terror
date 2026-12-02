import * as THREE from 'three';

const { smoothstep, lerp } = THREE.MathUtils;
const TURN_END = 0.3;
const CLOSE_UP = 0.7;
const FADE_START = 1.6;
const END = 2;

export class CaptureSequence {
  constructor(face, reduced) {
    this.reduced = reduced;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x030303);
    this.model = new THREE.Group();
    this.face = face.clone();
    this.head = this.face.head;
    this.skull = this.face.skull;
    this.model.add(this.head, this.face.neck);
    this.scene.add(this.model);

    this.fill = new THREE.HemisphereLight(0xb9b9b9, 0x181818, 0.40);
    this.key = new THREE.DirectionalLight(0xffffff, 1);
    this.side = new THREE.DirectionalLight(0xd4d4d4, 0.38);
    this.rim = new THREE.DirectionalLight(0xb0b0b0, 0.65);
    this.scene.add(this.fill, this.key, this.side, this.rim);

    this.startRotation = new THREE.Quaternion();
    this.facing = new THREE.Quaternion();
    this.shake = new THREE.Quaternion();
    this.shakeEuler = new THREE.Euler();
    this.look = new THREE.Matrix4();
    this.anchor = new THREE.Vector3();
    this.direction = new THREE.Vector3();
    this.startPoint = new THREE.Vector3();
    this.up = new THREE.Vector3(0, 1, 0);
  }

  start(camera, ghost) {
    this.face.setOpacity(1);
    this.time = 0;
    this.phase = null;
    this.startRotation.copy(camera.quaternion);
    ghost.head.getWorldPosition(this.anchor);
    this.anchor.y += 0.22;
    this.direction.subVectors(this.anchor, camera.position);
    if (Math.hypot(this.direction.x, this.direction.z) < 0.08) {
      this.startPoint.set(0, 0, -1).applyQuaternion(camera.quaternion);
      this.startPoint.y = 0;
      this.direction.addScaledVector(this.startPoint.normalize(), 0.12);
    }
    this.direction.normalize();
    this.startDistance = Math.max(0.84, camera.position.distanceTo(this.anchor));
    this.startPoint.copy(camera.position).addScaledVector(this.direction, this.startDistance);
    this.look.lookAt(camera.position, this.startPoint, this.up);
    this.facing.setFromRotationMatrix(this.look);
    this.model.quaternion.copy(this.facing);
    this.key.position.set(-0.3, 0.48, 1).applyQuaternion(this.facing);
    this.side.position.set(0.75, 0.1, 0.48).applyQuaternion(this.facing);
    this.rim.position.set(0.6, 0.4, -0.7).applyQuaternion(this.facing);
    this.update(0, camera);
  }

  update(dt, camera) {
    const time = this.time = Math.min(this.time + dt, END);
    const turn = smoothstep(time, 0, TURN_END);
    const lunge = smoothstep(time, TURN_END, CLOSE_UP);
    const hold = smoothstep(time, CLOSE_UP, 0.84) * (1 - smoothstep(time, 1.37, FADE_START));
    const motion = this.reduced ? 0.25 : 1;
    const distance = lerp(this.startDistance, 0.49, lunge) + Math.sin(time * 17) * 0.014 * motion * hold;
    this.model.position.copy(camera.position).addScaledVector(this.direction, distance);
    this.head.position.set(
      Math.sin(time * 12) * 0.013 * hold * motion,
      -0.22 + Math.sin(time * 9) * 0.008 * hold * motion,
      0);
    this.head.rotation.set(
      (0.055 + Math.sin(time * 10) * 0.065 * hold) * lunge * motion,
      Math.sin(time * 9 + 0.8) * 0.10 * hold * motion,
      (-0.055 + Math.sin(time * 8) * 0.085 * hold) * lunge * motion);
    const jaw = 0.12 + 0.37 * lunge + hold * (0.17 + Math.sin(time * 17) * 0.18 * motion);
    this.face.animate(jaw, lunge);

    camera.quaternion.slerpQuaternions(this.startRotation, this.facing, turn);
    this.shakeEuler.set(
      Math.sin(time * 24) * hold * motion * 0.018,
      Math.sin(time * 19 + 0.6) * hold * motion * 0.022,
      Math.sin(time * 17) * hold * motion * 0.016);
    camera.quaternion.multiply(this.shake.setFromEuler(this.shakeEuler));
    // The face enters the shot only after the turn brings it safely in front of the lens.
    this.model.visible = camera.quaternion.angleTo(this.facing) < Math.PI / 3;

    this.fill.intensity = lerp(0.56, 0.28, turn);
    this.key.intensity = lerp(0.60, 1.28, lunge);
    this.fade = smoothstep(time, FADE_START, END);
    this.phase = time >= END ? null
      : time >= FADE_START ? 'fade' : time >= CLOSE_UP ? 'presence' : time >= TURN_END ? 'approach' : null;
    this.cueRemaining = this.phase === 'fade' ? END - time
      : this.phase === 'presence' ? FADE_START - time : CLOSE_UP - time;
    return time >= END;
  }
}
