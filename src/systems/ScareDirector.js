import * as THREE from 'three';
import { ZONES, BOUNDS } from '../world/House.js';

const APPARITION_INTERVAL = 5;
const APPARITION_CLEARANCE = 0.34;
const HALL_GLIMPSES = [
  [-8.65, 0.5, -0.7, 0], [8.65, 0.5, 0.7, 0], [-0.5, -2.1, 0.45, -0.38],
  [-7.25, 1.45, -0.52, 0], [5.9, 1.45, 0.52, 0],
];
const STUDY_GLIMPSES = [
  [-7.15, -1.75, 0.46, -0.18], [-5.1, -3.7, 0.45, 0], [-8.6, -6.5, -0.4, 0],
  [-6.1, -6.65, 0.4, 0], [-5.05, -6.4, 0.35, 0],
];
const WINDOW_GLIMPSES = [[8.86, 5.0, 0, 0.62], [8.86, 5.65, 0, 0.54]];

function inZone(pos, z) {
  return pos.x >= z.minX && pos.x <= z.maxX && pos.z >= z.minZ && pos.z <= z.maxZ;
}

/**
 * Orchestrates dread: one-shot scripted scares per room, plus a randomized
 * ambient event scheduler that keeps the air heavy between the big hits.
 */
export class ScareDirector {
  constructor(game) {
    this.game = game;
    this.fired = new Set();
    this.ambientTimer = 9 + Math.random() * 8; // first ambient event comes early
    this.lightningTimer = 14 + Math.random() * 14;
    this.stalkTimer = 10 + Math.random() * 8; // grace period after the 2nd key
    this.dynamicTimer = 12 + Math.random() * 10;
    this.chairAnim = null;
    this.corridorAnim = null;
    this.doorDisturbance = null;
    this.time = 0;
    this.quietUntil = 0;
    this.nextApparition = 0;
    this.nextViewCheck = 0;
    this.pending = [];
    this.activeApparition = null;
    this.timers = new Set();
    this.disposed = false;
    this.ray = new THREE.Raycaster();
    this.hits = [];
    this.sample = new THREE.Vector3();
    this.projected = new THREE.Vector3();
    this.direction = new THREE.Vector3();
    this.spawn = new THREE.Vector3();
    this.destination = new THREE.Vector3();
    this.pathBox = new THREE.Box3();
    this.pathRay = new THREE.Ray();
    this.pathEnd = new THREE.Vector3();
    this.pathHit = new THREE.Vector3();

    game.dynamics.register('kitchen-chair-drag', {
      duration: 1.15,
      cooldown: 24,
      start: (_context, house) => {
        const chair = house.props.kitchenChair;
        if (!chair) return;
        const player = this.game.player.position;
        const dx = chair.position.x - player.x;
        const dz = chair.position.z - player.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 1.55 || this._playerCanSeeObject(
          chair.position.x, 0.55, chair.position.z, house.props.kitchenChairOccluder)) return;
        const step = Math.min(0.34, Math.max(0.16, (distance - 1.2) * 0.12));
        const from = chair.position.clone();
        const rotation = chair.rotation.y;
        this.chairAnim = {
          mesh: chair,
          proxy: house.props.kitchenChairOccluder,
          from,
          to: from.clone().add(new THREE.Vector3(dx / distance * step, 0, dz / distance * step)),
          rotation,
        };
      },
      update: (progress) => {
        const animation = this.chairAnim;
        if (!animation) return;
        const p = animation.mesh.position;
        if (this._playerCanSeeObject(p.x, 0.55, p.z, animation.proxy)) return;
        const eased = 1 - Math.pow(1 - progress, 3);
        const player = this.game.player.position;
        const nextX = THREE.MathUtils.lerp(animation.from.x, animation.to.x, eased);
        const nextZ = THREE.MathUtils.lerp(animation.from.z, animation.to.z, eased);
        if (Math.hypot(nextX - player.x, nextZ - player.z) < 1.25) return;
        animation.mesh.position.lerpVectors(animation.from, animation.to, eased);
        animation.mesh.rotation.y = animation.rotation + eased * 0.12;
      },
      end: () => { this.chairAnim = null; },
    });
    game.dynamics.register('bedroom-door-slam', {
      start: (_context, house) => house.props.bedroomDoor.setOpen(false, 14),
    });
    game.dynamics.register('corridor-distortion', {
      duration: 3.8,
      cooldown: 22,
      start: (_context, house) => {
        const table = house.props.hallTable;
        const player = this.game.player.position;
        const safeToMove = table && Math.hypot(player.x - table.position.x, player.z - table.position.z) > 1.45 &&
          !this._playerCanSeeObject(table.position.x, 0.65, table.position.z, house.props.hallTableOccluder);
        this.corridorAnim = table ? {
          table,
          proxy: house.props.hallTableOccluder,
          x: table.position.x,
          sign: Math.random() < 0.5 ? -1 : 1,
          safeToMove,
        } : null;
        this.game.audio.thump(0.18);
      },
      update: (progress, context, house) => {
        const envelope = Math.sin(Math.PI * progress);
        house.setHallwayMood(envelope * (context.anomalyNearby ? 0.82 : 0.58));
        const motion = this.corridorAnim;
        if (!motion?.safeToMove || this._playerCanSeeObject(
          motion.table.position.x, 0.65, motion.table.position.z, motion.proxy)) return;
        motion.table.position.x = motion.x + motion.sign * 0.055 * envelope;
      },
      end: (_context, house) => {
        house.setHallwayMood(0);
        if (this.corridorAnim) this.corridorAnim.table.position.x = this.corridorAnim.x;
        this.corridorAnim = null;
      },
    });
    game.dynamics.register('corridor-flicker', {
      duration: 1.25,
      cooldown: 10,
      update: (progress, context, house) => {
        const phase = progress * 8;
        const strobe = Math.floor(phase) % 3 === 1 ? 0.9 : 0.28;
        house.setHallwayMood(strobe * (context.anomalyNearby ? 1 : 0.75));
      },
      end: (_context, house) => house.setHallwayMood(0),
    });
    game.dynamics.register('supernatural-door', {
      duration: 2.8,
      cooldown: 20,
      start: (context, house) => {
        const player = context.playerPosition ?? this.game.player.position;
        const candidates = [house.props.studyDoor, house.props.bedroomDoor].filter((door) => {
          const x = door.hingeX + door.width / 2;
          const z = door.wallZ;
          return Math.hypot(player.x - x, player.z - z) > 3.2 &&
            !this._playerCanSeeObject(x, 1.35, z, door.mesh);
        });
        if (!candidates.length) return;
        const door = candidates[Math.floor(Math.random() * candidates.length)];
        const originalTarget = door.target;
        const forcedTarget = originalTarget < 0.5 ? door.openAngle : 0;
        door.setOpen(forcedTarget > 0.5, 1.7);
        this.doorDisturbance = { door, originalTarget, forcedTarget };
        this.game.audio.doorCreak();
      },
      update: (_progress, context) => {
        const event = this.doorDisturbance;
        if (!event || Math.abs(event.door.target - event.forcedTarget) > 0.01) return;
        const player = context.playerPosition ?? this.game.player.position;
        const x = event.door.hingeX + event.door.width / 2;
        if (Math.hypot(player.x - x, player.z - event.door.wallZ) < 2.9) {
          event.door.setOpen(event.originalTarget > 0.5, 2.2);
          this.doorDisturbance = null;
        }
      },
      end: (context) => {
        const event = this.doorDisturbance;
        this.doorDisturbance = null;
        if (!event || Math.abs(event.door.target - event.forcedTarget) > 0.01) return;
        const player = context.playerPosition ?? this.game.player.position;
        const x = event.door.hingeX + event.door.width / 2;
        if (Math.hypot(player.x - x, player.z - event.door.wallZ) > 1.8) {
          event.door.setOpen(event.originalTarget > 0.5, 1.8);
        }
      },
    });
    game.dynamics.register('reveal-secret-passage', {
      once: true,
      start: (_context, house) => {
        if (house.revealSecretPassage()) {
          this.game.audio.doorCreak();
          this.game.audio.staticBurst(0.12);
        }
      },
    });

    this.triggers = [
      { id: 'living', zone: ZONES.living, run: () => this._livingRoom() },
      { id: 'hallway', zone: ZONES.hallway, run: () => this._hallway() },
      { id: 'kitchen', zone: ZONES.kitchen, run: () => this._kitchen() },
      { id: 'bedroom', zone: ZONES.bedroom, run: () => this._bedroomSlam() },
      { id: 'dining', zone: ZONES.dining, run: () => this._diningWindow() },
    ];
  }

  /* ---------------- scripted one-shots ---------------- */

  _later(callback, delay) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.disposed) callback();
    }, delay);
    this.timers.add(timer);
    return timer;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.pending.length = 0;
    this.activeApparition = null;
    this.chairAnim = null;
  }

  _livingRoom() {
    const { audio } = this.game;
    this._later(() => {
      if (this.game.state === 'playing') audio.thump(0.5);
    }, 700);
    this._later(() => {
      if (this.game.state === 'playing') audio.whisper(-0.7);
    }, 1800);
  }

  _hallway() {
    const { audio } = this.game;
    this._queueApparition(ZONES.hallway, HALL_GLIMPSES, 6, 1.15,
      () => audio.slam(), () => audio.slam(), 0.45);
  }

  _kitchen() {
    const { audio, house } = this.game;
    this.quietUntil = this.time + 1.15;
    audio.stinger(0.8);
    // the chair drags itself away from the table
    if (house.props.kitchenChair) {
      const playerPosition = this.game.player.position;
      const triggered = this.game.dynamics.trigger('kitchen-chair-drag', {
        playerPosition,
        anomalyNearby: this.game.ghost.distanceTo(playerPosition) < 6.5,
      });
      if (triggered && this.chairAnim) audio.chairScrape();
    }
  }

  _bedroomSlam() {
    const { audio } = this.game;
    this.quietUntil = this.time + 1;
    this.game.dynamics.trigger('bedroom-door-slam');
    this._later(() => {
      if (this.game.state === 'playing') audio.slam();
    }, 160);
  }

  _diningWindow() {
    this._queueApparition(ZONES.dining, WINDOW_GLIMPSES, 10, 1.15,
      () => this.game.audio.stinger(0.42));
  }

  /** Called by Game when the study key is picked up. */
  studyKeyScare() {
    if (this.fired.has('studyKey')) return;
    this.fired.add('studyKey');
    const { audio, keysFound } = this.game;
    this._queueApparition(ZONES.study, STUDY_GLIMPSES, keysFound >= 3 ? 1.2 : 9, 1.05,
      () => {
        audio.staticBurst(0.2);
        audio.stinger(0.8);
      }, null, 0, true);
    this.game.dynamics.trigger('reveal-secret-passage');
  }

  _queueApparition(zone, positions, timeout, duration, cue, fallback = null, delay = 0, priority = false) {
    const event = { zone, positions, duration, cue, fallback, ready: this.time + delay, expires: this.time + timeout };
    if (priority) this.pending.unshift(event);
    else this.pending.push(event);
  }

  _hasClearView(x, z, y) {
    const { camera, house } = this.game;
    this.sample.set(x, y, z);
    this.projected.copy(this.sample).project(camera);
    if (this.projected.z < -1 || this.projected.z > 1 ||
        Math.abs(this.projected.x) > 0.74 || Math.abs(this.projected.y) > 0.88) return false;
    this.direction.subVectors(this.sample, camera.position);
    const distance = this.direction.length();
    this.ray.set(camera.position, this.direction.multiplyScalar(1 / distance));
    this.ray.far = distance - 0.14;
    this.hits.length = 0;
    this.ray.intersectObjects(house.scareOccluders, false, this.hits);
    return this.hits.length === 0;
  }

  _playerCanSeeObject(x, y, z, target = null) {
    const { camera, house } = this.game;
    camera.updateMatrixWorld();
    target?.updateWorldMatrix(true, false);
    this.sample.set(x, y, z);
    this.direction.subVectors(this.sample, camera.position);
    const distance = this.direction.length();
    if (distance < 0.01) return true;
    camera.getWorldDirection(this.projected);
    if (this.projected.dot(this.direction) / distance < 0.82) return false;

    this.ray.set(camera.position, this.direction.multiplyScalar(1 / distance));
    this.ray.near = 0;
    this.ray.far = distance + 0.1;
    this.hits.length = 0;
    this.ray.intersectObjects(house.scareOccluders, false, this.hits);
    return !this.hits.some(hit => hit.object !== target && hit.distance < distance - 0.18);
  }

  _updateDynamicHaunting(dt, playerPos) {
    this.dynamicTimer -= dt;
    if (this.dynamicTimer > 0) return;

    const { game } = this;
    const { ghost, dynamics, hud, chaseActive } = game;
    const anomalyNearby = ghost.mode !== 'hidden' && ghost.mode !== 'banished' &&
      ghost.distanceTo(playerPos) < 6.5;
    this.dynamicTimer = anomalyNearby ? 8 + Math.random() * 7 : 17 + Math.random() * 15;
    if (hud.noteOpen || dynamics.active.size > 0) return;

    const context = { playerPosition: playerPos, anomalyNearby };
    const inHallway = inZone(playerPos, ZONES.hallway);
    const inKitchen = inZone(playerPos, ZONES.kitchen);
    if (inHallway) {
      const event = anomalyNearby && Math.random() < 0.48
        ? 'corridor-flicker' : 'corridor-distortion';
      if (dynamics.trigger(event, context)) return;
    }

    if (inKitchen && (!chaseActive || !anomalyNearby) && Math.random() < (anomalyNearby ? 0.68 : 0.22)) {
      if (dynamics.trigger('kitchen-chair-drag', context)) return;
    }

    if (anomalyNearby && !chaseActive && dynamics.trigger('supernatural-door', context)) return;
    if (inHallway) dynamics.trigger('corridor-flicker', context);
  }

  _findApparitionPosition(event) {
    const { camera, scene } = this.game;
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    for (const [x, z, dx, dz] of event.positions) {
      const distance = Math.hypot(camera.position.x - x, camera.position.z - z);
      if (distance < 1.65 || distance > 10) continue;

      if (!this._hasClearView(x, z, 1.62) || !this._hasClearView(x, z, 2.58)) continue;
      this.spawn.set(x, 0, z);
      if (this._apparitionPathBlocked(this.spawn, this.spawn)) continue;
      this.destination.set(x + dx, 0, z + dz);
      if (this._apparitionPathBlocked(this.spawn, this.destination)) this.destination.copy(this.spawn);
      return true;
    }
    return false;
  }

  _pathHits(box, start, end, inverse) {
    const ray = this.pathRay;
    ray.origin.set(start.x, 1.62, start.z);
    this.pathEnd.set(end.x, 1.62, end.z);
    if (inverse) {
      ray.origin.applyMatrix4(inverse);
      this.pathEnd.applyMatrix4(inverse);
    }
    if (box.containsPoint(ray.origin)) return true;
    ray.direction.subVectors(this.pathEnd, ray.origin);
    if (ray.direction.lengthSq() === 0) return false;
    return ray.intersectBox(box, this.pathHit) !== null &&
      ray.origin.distanceToSquared(this.pathHit) <= ray.direction.lengthSq();
  }

  _apparitionPathBlocked(start, end, doorsOnly = false) {
    const { house } = this.game;
    const area = this.pathBox;
    const clearance = APPARITION_CLEARANCE;
    if (!doorsOnly) {
      for (const box of house.staticColliders) {
        area.min.set(box.minX - clearance, 0, box.minZ - clearance);
        area.max.set(box.maxX + clearance, 3, box.maxZ + clearance);
        if (this._pathHits(area, start, end)) return true;
      }
    }
    for (const door of house.doors) {
      area.copy(door.mesh.geometry.boundingBox).expandByScalar(clearance);
      if (this._pathHits(area, start, end, door.interactionInverse)) return true;
    }
    return false;
  }

  _updateApparitions(playerPos) {
    const { ghost, player, hud, chaseActive } = this.game;
    if (ghost.mode !== 'apparition') {
      this.activeApparition = null;
    } else {
      const position = ghost.group.position;
      ghost.group.visible = !this._apparitionPathBlocked(position, position, true);
      if (this._apparitionPathBlocked(position, ghost.apparitionEnd, true)) {
        ghost.apparitionStart.copy(position);
        ghost.apparitionEnd.copy(position);
      }
    }
    const free = !this.activeApparition && this.time >= this.quietUntil;
    const checkView = this.time >= this.nextViewCheck;
    for (let i = 0; i < this.pending.length; i++) {
      const event = this.pending[i];
      if (this.time >= event.expires) {
        if (event.fallback && !free) continue;
        this.pending.splice(i--, 1);
        if (event.fallback) {
          event.fallback();
          this.quietUntil = this.time + 0.8;
          return;
        }
        continue;
      }
      if (!free || this.time < this.nextApparition || this.time < event.ready ||
          !checkView || !player.enabled || hud.noteOpen || chaseActive || ghost.mode !== 'hidden' ||
          !inZone(playerPos, event.zone)) continue;
      this.nextViewCheck = this.time + 0.08;
      if (!this._findApparitionPosition(event)) continue;
      this.pending.splice(i, 1);
      this.activeApparition = event;
      this.nextApparition = this.time + APPARITION_INTERVAL;
      ghost.appearAt(this.spawn, event.duration, this.destination);
      return;
    }
  }

  onRendered() {
    const event = this.activeApparition;
    if (event?.cue && this.game.ghost.mode === 'apparition' && this.game.ghost.group.visible) {
      event.cue();
      event.cue = null;
    }
  }

  /* ---------------- ambient dread ---------------- */

  _ambientEvent() {
    const { audio, house, player } = this.game;
    const roll = Math.random();
    if (roll < 0.3) audio.whisper(Math.random() * 2 - 1);
    else if (roll < 0.55) audio.creak(0.5 + Math.random() * 0.4);
    else if (roll < 0.75) audio.thump(0.2 + Math.random() * 0.25);
    else if (roll < 0.9) house.flickerAll(0.5 + Math.random() * 0.6);
    else player.flashlightFlicker(0.6);
  }

  /* ---------------- the storm ---------------- */

  _lightning() {
    const { audio, house, hud } = this.game;
    const close = Math.random() < 0.3;
    house.lightningFlash();
    hud.flash('#9fb2e8', close ? 0.22 : 0.1, 320);
    audio.thunder(close ? 0.45 : 1.1 + Math.random() * 1.2, close);
  }

  /* ---------------- stalking phase (after 2nd key) ---------------- */

  _maybeStartStalk(dt, playerPos) {
    const { ghost, audio, hud } = this.game;
    if (this.game.keysFound < 2 || this.game.chaseActive ||
        (ghost.mode !== 'hidden' && ghost.mode !== 'apparition')) return;
    this.stalkTimer -= dt;
    if (this.stalkTimer > 0) return;
    this.stalkTimer = 24 + Math.random() * 20;
    // he manifests ~8m away and drifts toward you
    const a = Math.random() * Math.PI * 2;
    const x = THREE.MathUtils.clamp(playerPos.x + Math.cos(a) * 8, BOUNDS.minX + 1, BOUNDS.maxX - 1);
    const z = THREE.MathUtils.clamp(playerPos.z + Math.sin(a) * 8, BOUNDS.minZ + 1, BOUNDS.maxZ - 1);
    ghost.startStalk(new THREE.Vector3(x, 0, z), 18);
    audio.growl();
    audio.staticBurst(0.25);
    hud.toast('He is here. Burn him with the light.', 2800);
  }

  /* ---------------- update ---------------- */

  update(dt, playerPos) {
    this.time += dt;
    for (const t of this.triggers) {
      if (!this.fired.has(t.id) && inZone(playerPos, t.zone)) {
        if ((t.id === 'kitchen' || t.id === 'bedroom') && this.game.ghost.mode === 'apparition') continue;
        this.fired.add(t.id);
        t.run();
      }
    }

    // rolling storm outside, all game long
    this.lightningTimer -= dt;
    if (this.lightningTimer <= 0 && this.game.ghost.mode !== 'apparition') {
      this._lightning();
      this.lightningTimer = 16 + Math.random() * 26;
    }

    this._maybeStartStalk(dt, playerPos);
    this._updateApparitions(playerPos);
    this._updateDynamicHaunting(dt, playerPos);

    if (!this.game.chaseActive) {
      this.ambientTimer -= dt;
      if (this.ambientTimer <= 0 && this.game.ghost.mode !== 'apparition') {
        this._ambientEvent();
        this.ambientTimer = 16 + Math.random() * 18;
      }
    }
  }
}
