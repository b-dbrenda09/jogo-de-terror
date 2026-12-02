import * as THREE from 'three';
import { CaptureSequence } from './src/systems/CaptureSequence.js';
import { CaptureFace } from './src/systems/CaptureFace.js';
import { Ghost } from './src/systems/Ghost.js';
import { AudioEngine } from './src/systems/AudioEngine.js';

const canvas = document.querySelector('canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const camera = new THREE.PerspectiveCamera(72, 1, 0.05, 60);
const face = new CaptureFace();
const world = new THREE.Scene();
world.background = new THREE.Color(0x030303);
const key = new THREE.DirectionalLight(0xffffff, 0.82);
key.position.set(-1, 3, 4);
world.add(key, new THREE.HemisphereLight(0xa0a0a0, 0x222222, 0.38));
const ghost = new Ghost(world, face, 16);
const capture = new CaptureSequence(face, false);
const target = new THREE.Vector3();
const orbit = new THREE.Vector3();
const clock = new THREE.Clock(false);
let angle = 0;
let audio;
let scene = capture.scene;
const spawn = new THREE.Vector3();
const destination = new THREE.Vector3();
const poses = {
  chase: { distance: 2.9 },
  stalk: { distance: 3.2 },
  hallway: { distance: 5.5, x: -0.38, duration: 1.15 },
  door: { distance: 4.2, x: 0.42, duration: 1.15 },
  study: { distance: 3.3, x: 0.32, duration: 1.05 },
  window: { distance: 5, z: 0.62, duration: 1.15 },
};

function render() {
  renderer.render(scene, camera);
}

function select(button) {
  for (const control of document.querySelectorAll('nav button')) {
    control.setAttribute('aria-pressed', String(control === button));
  }
}

function resetCamera() {
  scene = capture.scene;
  camera.up.set(0, 1, 0);
  camera.position.set(0, 1.62, 0.55);
  camera.rotation.set(0, 0.55, 0);
  capture.start(camera, ghost);
}

function pose() {
  playbackStop();
  resetCamera();
  capture.update(0.7, camera);
  capture.head.rotation.set(0, 0, 0);
  target.copy(capture.model.position);
  camera.up.set(0, 1, 0).applyQuaternion(capture.model.quaternion);
  camera.position.copy(target)
    .addScaledVector(orbit.set(Math.sin(angle), 0, Math.cos(angle))
      .applyQuaternion(capture.model.quaternion), 0.55);
  camera.lookAt(target);
  render();
}

function playbackStop() {
  renderer.setAnimationLoop(null);
  audio?.stopCaptureAudio();
}

function play() {
  playbackStop();
  resetCamera();
  audio ??= AudioEngine.optional();
  audio.resume();
  audio.beginCaptureAudio();
  clock.start();
  renderer.setAnimationLoop(() => {
    const previous = capture.phase;
    const done = capture.update(clock.getDelta(), camera);
    if (capture.phase && capture.phase !== previous) {
      audio.playCaptureCue(capture.phase, capture.cueRemaining, false);
    }
    canvas.style.opacity = 1 - capture.fade;
    render();
    if (done) playbackStop();
  });
}

function worldPose(mode) {
  playbackStop();
  scene = world;
  const {distance, x = 0, z = 0, duration} = poses[mode];
  camera.position.set(0, 1.7, distance);
  camera.up.set(0, 1, 0);
  camera.lookAt(0, 1.55, 0);
  if (mode === 'chase') {
    ghost.startChase(spawn);
    // Hold the inspection shot before the corrupted-frame fade starts in gameplay.
    ghost.flickerClock = 1;
  }
  else if (mode === 'stalk') ghost.startStalk(spawn);
  else ghost.appearAt(spawn, duration, destination.set(x, 0, z));
  ghost.update(0, camera.position, 0);
  let time = 0;
  clock.start();
  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.033);
    time += dt;
    ghost.update(dt, camera.position, time);
    render();
    if (time >= (duration ?? 0.24)) playbackStop();
  });
}

for (const button of document.querySelectorAll('[data-event]')) {
  button.addEventListener('click', () => {
    select(button);
    canvas.style.opacity = 1;
    worldPose(button.dataset.event);
  });
}
for (const button of document.querySelectorAll('[data-angle]')) {
  button.addEventListener('click', () => {
    select(button);
    angle = THREE.MathUtils.degToRad(Number(button.dataset.angle));
    canvas.style.opacity = 1;
    pose();
  });
}
document.getElementById('animate').addEventListener('click', event => {
  select(event.currentTarget);
  canvas.style.opacity = 1;
  play();
});
new ResizeObserver(() => {
  const { clientWidth, clientHeight } = canvas;
  if (!clientWidth || !clientHeight) return;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(clientWidth, clientHeight, false);
  camera.aspect = clientWidth / clientHeight;
  camera.updateProjectionMatrix();
  render();
}).observe(canvas);

pose();