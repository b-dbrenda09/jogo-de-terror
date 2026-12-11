import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const { lerp, smoothstep } = THREE.MathUtils;
const EYE_X = 0.073;
const EYE_Y = 0.254;
const MOUTH_WIDTH = 0.084;
const gaussian = (value, width) => Math.exp(-((value / width) ** 2));

// Cross sections from the base of the chin through the crown. Each section
// specifies height, half width, facial depth and the back of the cranium.
const SKULL = [
  [-0.008, 0.012, 0.086, -0.015], [0.003, 0.045, 0.101, -0.061],
  [0.025, 0.074, 0.111, -0.084], [0.060, 0.097, 0.112, -0.106],
  [0.103, 0.116, 0.109, -0.122], [0.151, 0.129, 0.107, -0.137],
  [0.202, 0.142, 0.118, -0.146], [0.254, 0.143, 0.117, -0.149],
  [0.300, 0.139, 0.123, -0.148], [0.345, 0.141, 0.129, -0.146],
  [0.390, 0.129, 0.121, -0.133], [0.430, 0.104, 0.096, -0.110],
  [0.461, 0.064, 0.054, -0.079], [0.478, 0.001, -0.010, -0.012],
];

function lips(u) {
  const curve = u * u;
  const edge = Math.pow(Math.max(0, 1 - curve), 0.75);
  const center = 0.095 + 0.047 * curve + u * 0.003;
  return [center + 0.012 * edge, center - 0.023 * edge];
}

function faceRelief(x, y) {
  const side = Math.abs(x);
  const eyeY = EYE_Y + (side - EYE_X) * 0.18 + x * 0.034;
  const orbit = gaussian(side - EYE_X, 0.033);
  const cheek = gaussian(side - 0.095, 0.032);
  const bridge = gaussian(x + 0.002, lerp(0.015, 0.024, smoothstep(y, 0.17, 0.25)));
  return -0.043 * orbit * gaussian(y - eyeY, 0.025)
    + 0.022 * orbit * gaussian(y - eyeY - 0.033, 0.014)
    + 0.025 * cheek * gaussian(y - 0.192, 0.023)
    - 0.013 * cheek * gaussian(y - 0.145, 0.026)
    + 0.027 * bridge * gaussian(y - 0.217, 0.054)
    + 0.044 * gaussian(x + 0.002, 0.022) * gaussian(y - 0.159, 0.020)
    + 0.022 * gaussian(side - 0.024, 0.011) * gaussian(y - 0.148, 0.010)
    - 0.015 * gaussian(side - 0.018, 0.007) * gaussian(y - 0.141, 0.006)
    + 0.011 * gaussian(x, 0.048) * gaussian(y - 0.118, 0.018)
    + 0.012 * gaussian(x, 0.055) * gaussian(y - 0.033, 0.023);
}

function sectionAt(y, result) {
  let upper = 1;
  while (upper < SKULL.length - 1 && SKULL[upper][0] < y) upper++;
  const a = SKULL[upper - 1], b = SKULL[upper];
  const previous = SKULL[Math.max(0, upper - 2)], next = SKULL[Math.min(SKULL.length - 1, upper + 1)];
  const span = b[0] - a[0];
  const t = (y - a[0]) / span;
  const t2 = t * t, t3 = t2 * t;
  for (let axis = 1; axis <= 3; axis++) {
    const m0 = (b[axis] - previous[axis]) * span / (b[0] - previous[0]);
    const m1 = (next[axis] - a[axis]) * span / (next[0] - a[0]);
    result[axis - 1] = (2 * t3 - 3 * t2 + 1) * a[axis] + (t3 - 2 * t2 + t) * m0 +
      (-2 * t3 + 3 * t2) * b[axis] + (t3 - t2) * m1;
  }
}

function skinNoise(x, y, z) {
  return Math.sin(x * 134 + Math.sin(y * 119)) * Math.sin(z * 111 - y * 115) * 0.11
    + Math.sin(x * 411 + z * 317) * Math.sin(y * 417 + x * 119) * 0.065
    + Math.sin(x * 37 + y * 52) * Math.cos(z * 59 - y * 41) * 0.14;
}

function geometryFrom(positions, indices, colors) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (colors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// A real jaw hinge, with soft-tissue weighting that falls off toward the nose and joint.
function jawPoint(x, y, z, weight) {
  const angle = 0.37 * weight;
  const dy = y - 0.174, dz = z + 0.043;
  return [x, 0.174 + dy * Math.cos(angle) - dz * Math.sin(angle),
    -0.043 + dy * Math.sin(angle) + dz * Math.cos(angle)];
}

function jawWeight(x, y, index, z) {
  const [top, bottom] = lips(THREE.MathUtils.clamp(x / MOUTH_WIDTH, -1, 1));
  const lowerFace = 1 - smoothstep(y, bottom + 0.001, top + 0.004);
  const corners = 1 - 0.72 * smoothstep(Math.abs(x), 0.063, MOUTH_WIDTH + 0.012) *
    smoothstep(y, 0.052, 0.122);
  return lowerFace * corners * smoothstep(z, -0.113, -0.025);
}

function morphJaw(geometry, weight) {
  const rest = geometry.attributes.position;
  const restNormal = geometry.attributes.normal;
  const opened = rest.clone();
  for (let i = 0; i < rest.count; i++) {
    const x = rest.getX(i), y = rest.getY(i), z = rest.getZ(i);
    opened.setXYZ(i, ...jawPoint(x, y, z, weight(x, y, i, z)));
  }
  geometry.setAttribute('position', opened);
  geometry.deleteAttribute('normal');
  geometry.computeVertexNormals();
  geometry.morphAttributes.position = [opened];
  geometry.morphAttributes.normal = [geometry.attributes.normal];
  geometry.setAttribute('position', rest);
  geometry.setAttribute('normal', restNormal);
  geometry.computeBoundingSphere();
  return geometry;
}

function skullGeometry(sides = 144, rows = 112) {
  const section = [];
  const points = [], indices = [], colors = [];
  const skin = new THREE.Color(0xa0a0a0);
  for (let row = 0; row <= rows; row++) {
    const y = lerp(SKULL[0][0], SKULL.at(-1)[0], row / rows);
    sectionAt(y, section);
    const [width, front, back] = section;
    for (let i = 0; i < sides; i++) {
      const angle = i * Math.PI * 2 / sides;
      const forward = Math.cos(angle);
      const x = Math.sin(angle) * width;
      const profile = forward > 0 ? Math.pow(forward, 0.63) : forward;
      const z = (front + back) / 2 + (front - back) * profile / 2 +
        faceRelief(x, y) * smoothstep(forward, 0.35, 0.8);
      const texture = skinNoise(x, y, z);
      points.push(x, y, z + texture * 0.004);
      const eyeRadius = Math.hypot((Math.abs(x) - EYE_X) / 0.033,
        (y - EYE_Y - x * 0.034) / 0.023);
      const shadow = 0.78 * (1 - smoothstep(eyeRadius, 0.68, 1.20)) * Math.max(0, forward)
        + 0.57 * gaussian(Math.abs(x) - 0.018, 0.008) * gaussian(y - 0.141, 0.006) * Math.max(0, forward);
      const tone = 0.88 + texture - shadow;
      colors.push(skin.r * tone, skin.g * tone, skin.b * tone);
      if (row < rows) {
        const a = row * sides + i, b = row * sides + (i + 1) % sides;
        indices.push(a, b, a + sides, b, b + sides, a + sides);
      }
    }
  }
  const surface = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const x = (points[a] + points[b] + points[c]) / 3;
    const y = (points[a + 1] + points[b + 1] + points[c + 1]) / 3;
    const z = (points[a + 2] + points[b + 2] + points[c + 2]) / 3;
    if (z > 0 && Math.abs(x) < MOUTH_WIDTH - 0.002) {
      const [top, bottom] = lips(x / MOUTH_WIDTH);
      if (y < top + 0.0015 && y > bottom - 0.0015) continue;
    }
    surface.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  return morphJaw(geometryFrom(points, surface, colors), jawWeight);
}

function depthFunction() {
  const section = [];
  return (x, y) => {
    sectionAt(y, section);
    const [width, front, back] = section;
    const forward = Math.sqrt(Math.max(0, 1 - (x / width) ** 2));
    const z = (front + back) / 2 + (front - back) * Math.pow(forward, 0.63) / 2 +
      faceRelief(x, y) * smoothstep(forward, 0.35, 0.8);
    return z + skinNoise(x, y, z) * 0.004;
  };
}

function stripGeometry(samples, sample) {
  const points = [], indices = [];
  for (let i = 0; i <= samples; i++) {
    points.push(...sample(i / samples, 0), ...sample(i / samples, 1));
    if (i < samples) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  return geometryFrom(points, indices);
}

function surfaceDetails(head, depth, skin, mark) {
  const globe = new THREE.SphereGeometry(1, 28, 18);
  const sclera = new AnomalyMaterial({ color: 0x141414, roughness: 0.62 });
  const irisGeometry = globe.clone();
  const colors = [];
  const glow = new THREE.Color(0x777777);
  const dark = new THREE.Color(0x080808);
  const color = new THREE.Color();
  for (let i = 0; i < irisGeometry.attributes.position.count; i++) {
    const z = irisGeometry.attributes.position.getZ(i);
    color.copy(dark).lerp(glow, smoothstep(z, 0.2, 1) ** 1.75);
    colors.push(color.r, color.g, color.b);
  }
  irisGeometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const iris = new THREE.MeshBasicMaterial({ vertexColors: true, alphaHash: true });
  const eyeCatchlight = new THREE.MeshBasicMaterial({ color: 0xf2f2f2, alphaHash: true });
  const creaseMaterial = new AnomalyMaterial({
    color: 0x555555, roughness: 0.96, side: THREE.DoubleSide,
  });
  const stainPaths = [
    [[0.045, 0.236], [0.047, 0.212], [0.047, 0.193], [0.051, 0.174]],
    [[0.061, 0.234], [0.060, 0.220], [0.062, 0.197]],
    [[0.080, 0.235], [0.079, 0.218], [0.082, 0.207]],
    [[0.101, 0.243], [0.102, 0.220], [0.106, 0.194], [0.117, 0.183]],
  ];
  const addCrease = (points, width) => {
    const curve = new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, 0)));
    const point = new THREE.Vector3(), tangent = new THREE.Vector3();
    const geometry = stripGeometry(36, (t, edge) => {
      curve.getPoint(t, point);
      curve.getTangent(t, tangent);
      const offset = (edge * 2 - 1) * width * (0.55 + 0.45 * Math.sin(Math.PI * t));
      const x = point.x + tangent.y * offset;
      const y = point.y - tangent.x * offset;
      return [x, y, depth(x, y) + 0.0015];
    });
    head.add(new THREE.Mesh(geometry, creaseMaterial));
  };
  for (const side of [-1, 1]) {
    const cx = side * EYE_X, cy = EYE_Y + cx * 0.034;
    const z = depth(cx, cy);
    const eye = new THREE.Mesh(globe, sclera);
    eye.position.set(cx, cy, z - 0.004);
    eye.scale.set(0.0205, 0.0175, 0.021);
    head.add(eye);
    const detail = new THREE.Mesh(irisGeometry, iris);
    detail.position.set(cx - side * 0.001, cy, z + 0.011);
    detail.scale.set(0.0135, 0.013, 0.0085);
    head.add(detail);

    const reflection = new THREE.Mesh(globe, eyeCatchlight);
    reflection.position.set(cx - side * 0.004, cy + 0.004, z + 0.019);
    reflection.scale.set(0.0024, 0.0032, 0.0012);
    head.add(reflection);

    // Raised, slanted brow ridges deepen the eye sockets and keep the face
    // threatening without relying on a painted expression.
    const brow = stripGeometry(40, (t, edge) => {
      const u = t * 2 - 1;
      const x = cx + u * (0.034 + edge * 0.008);
      const arch = Math.sqrt(Math.max(0, 1 - u * u));
      const y = cy + 0.021 + u * side * 0.008 + arch * (0.004 + edge * 0.006);
      return [x, y, depth(x, y) + 0.002 + arch * 0.004];
    });
    head.add(new THREE.Mesh(brow, skin));

    for (const lid of [-1, 1]) {
      const geometry = stripGeometry(32, (t, edge) => {
        const u = t * 2 - 1;
        const x = cx + side * u * (0.027 + edge * 0.003);
        const arch = Math.sqrt(Math.max(0, 1 - u * u));
        const y = cy + u * 0.006 + lid * arch * (0.014 + edge * (lid > 0 ? 0.006 : 0.004));
        return [x, y, depth(x, y) + 0.001 + Math.sin(edge * Math.PI / 2) * 0.002];
      });
      head.add(new THREE.Mesh(geometry, skin));
    }

    for (const [index, path] of stainPaths.entries()) {
      const curve = new THREE.CatmullRomCurve3(path.map(([x, y], i) =>
        new THREE.Vector3(side * (x + (side < 0 ? 0.002 : 0)), y - (side > 0 ? i * 0.005 : 0), 0)));
      const point = new THREE.Vector3();
      const stain = stripGeometry(24, (t, edge) => {
        curve.getPoint(t, point);
        const width = (0.002 + 0.00055 * (index % 3)) * (1 - 0.78 * smoothstep(t, 0.62, 1));
        const x = point.x + (edge * 2 - 1) * width * (1 + 0.18 * Math.sin(t * 31 + index));
        return [x, point.y, depth(x, point.y) + 0.0017];
      });
      head.add(new THREE.Mesh(stain, mark));
    }

    // Fine folds under the eyes and beside the mouth break up the smooth
    // surface with shallow, light-catching contours rather than graphic lines.
    addCrease([
      [cx - side * 0.027, cy - 0.019], [cx - side * 0.010, cy - 0.027],
      [cx + side * 0.012, cy - 0.028], [cx + side * 0.028, cy - 0.019],
    ], 0.0018);
    addCrease([
      [side * 0.031, 0.153], [side * 0.049, 0.148],
      [side * 0.070, 0.137], [side * 0.087, 0.119],
    ], 0.0017);

    const ear = new THREE.Mesh(globe, skin);
    ear.position.set(side * 0.138, 0.203, -0.006);
    ear.scale.set(0.015, 0.035, 0.018);
    ear.rotation.z = -side * 0.18;
    head.add(ear);
    const concha = new THREE.Mesh(globe, sclera);
    concha.position.set(side * 0.144, 0.204, 0.009);
    concha.scale.set(0.006, 0.016, 0.003);
    head.add(concha);
  }

  // Small recessed nostrils make the sculpted nose read clearly in close-up.
  const nostrilMaterial = new THREE.MeshBasicMaterial({
    color: 0x101010, side: THREE.DoubleSide, alphaHash: true,
  });
  for (const side of [-1, 1]) {
    const x = side * 0.014, y = 0.145;
    const nostril = new THREE.Mesh(globe, nostrilMaterial);
    nostril.position.set(x, y, depth(x, y) + 0.002);
    nostril.scale.set(0.006, 0.0035, 0.0025);
    nostril.rotation.z = side * -0.18;
    head.add(nostril);
  }
  return iris;
}

function buildMouth(head, depth) {
  const morphs = [];
  const dark = new AnomalyMaterial({ color: 0x090909, roughness: 0.88, side: THREE.DoubleSide });
  const lip = new AnomalyMaterial({ color: 0x4e4e4e, roughness: 0.69, side: THREE.DoubleSide });
  const cavity = [], triangles = [];
  const rows = 8, sections = 80;
  for (let i = 0; i <= sections; i++) {
    const u = i / sections * 2 - 1;
    const x = u * MOUTH_WIDTH;
    const [top, bottom] = lips(u);
    for (let row = 0; row <= rows; row++) {
      const t = row / rows;
      const y = lerp(top + 0.003, bottom - 0.003, t);
      const recess = 0.031 * (1 - u * u) * Math.sin(t * Math.PI);
      cavity.push(x, y, depth(x, y) + 0.001 - recess);
      if (row < rows && i < sections) {
        const a = i * (rows + 1) + row, b = a + rows + 1;
        triangles.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  const mouth = new THREE.Mesh(morphJaw(geometryFrom(cavity, triangles),
    (x, y, i) => i % (rows + 1) / rows * jawWeight(x, y, i, 0.1)), dark);
  head.add(mouth);
  morphs.push(mouth);

  for (const lower of [false, true]) {
    const geometry = stripGeometry(80, (t, edge) => {
      const u = t * 2 - 1, x = u * MOUTH_WIDTH;
      const y = lips(u)[lower ? 1 : 0] + (lower ? -1 : 1) * lerp(-0.004, 0.008, edge) * (1 - u * u);
      return [x, y, depth(x, y) + 0.0018 + 0.0022 * Math.sin(edge * Math.PI)];
    });
    const mesh = new THREE.Mesh(morphJaw(geometry, (x, y, i, z) => lower ? jawWeight(x, y, i, z) : 0), lip);
    head.add(mesh);
    morphs.push(mesh);
  }

  const teeth = [];
  const dental = new AnomalyMaterial({ color: 0xb0b0b0, roughness: 0.68 });
  const toothShape = new RoundedBoxGeometry(1, 1, 1, 2, 0.17);
  for (const lower of [false, true]) {
    for (let i = -5; i <= 5; i++) {
      const x = i * 0.012 + (lower ? 0.002 : 0);
      const y = lips(x / MOUTH_WIDTH)[lower ? 1 : 0] + (lower ? 0.004 : -0.004) + Math.sin(i * 3.9) * 0.0008;
      const z = depth(x, lips(x / MOUTH_WIDTH)[lower ? 1 : 0]) - 0.010;
      const tooth = new THREE.Mesh(toothShape, dental);
      tooth.position.set(x, y, z);
      tooth.scale.set(0.0118 - Math.abs(i) * 0.00035, lower ? 0.0095 : 0.012, 0.012);
      tooth.rotation.y = i * 0.095;
      tooth.rotation.z = i * 0.024;
      head.add(tooth);
      if (lower) {
        const weight = jawWeight(x, y - 0.005, 0, z);
        teeth.push({ tooth, y, z, weight, open: jawPoint(x, y, z, weight) });
      }
    }
  }
  return { mouth, morphs, teeth };
}

// Colored lights in the house remain unchanged. Only the anomaly receives
// a neutral response, with a small fill that preserves its sculpted shadows.
export class AnomalyMaterial extends THREE.MeshStandardMaterial {
  constructor(options) {
    super({ alphaHash: true, ...options });
  }

  onBeforeCompile(shader) {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      float anomalyLight = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
      float anomalyBase = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      outgoingLight = vec3(anomalyLight + anomalyBase * 0.22);
      #include <opaque_fragment>
    `);
  }
}

export class CaptureFace {
  constructor() {
    this.head = new THREE.Group();
    const skin = new AnomalyMaterial({
      color: 0xffffff, vertexColors: true, roughness: 0.87,
    });
    this.skull = new THREE.Mesh(skullGeometry(), skin);
    this.head.add(this.skull);
    const depth = depthFunction();
    const detailSkin = new AnomalyMaterial({ color: 0x858585, roughness: 0.82, side: THREE.DoubleSide });
    const mark = new THREE.MeshBasicMaterial({ color: 0x111111, side: THREE.DoubleSide, alphaHash: true });
    this.iris = surfaceDetails(this.head, depth, detailSkin, mark);
    const { mouth, morphs, teeth } = buildMouth(this.head, depth);
    this.mouth = mouth;
    this.morphs = [this.skull, ...morphs];
    this.teeth = teeth;

    // Continuous neck and shoulder contour under the articulated head.
    const collar = new THREE.LatheGeometry([
      new THREE.Vector2(0.30, -0.20), new THREE.Vector2(0.27, -0.139),
      new THREE.Vector2(0.20, -0.090), new THREE.Vector2(0.112, -0.047),
      new THREE.Vector2(0.068, -0.021), new THREE.Vector2(0.064, 0.029),
      new THREE.Vector2(0.060, 0.070),
    ], 48);
    this.neck = new THREE.Mesh(collar, new AnomalyMaterial({ color: 0x515151, roughness: 0.96 }));
    this.neck.scale.z = 0.58;
    this.neck.position.set(0, -0.215, -0.035);
    this.materials = new Set();
    this.head.traverse(mesh => { if (mesh.isMesh) this.materials.add(mesh.material); });
  }

  clone() {
    const face = Object.create(CaptureFace.prototype);
    face.head = this.head.clone();
    const copies = new Map(this.head.children.map((child, index) => [child, face.head.children[index]]));
    face.skull = copies.get(this.skull);
    face.morphs = this.morphs.map(mesh => copies.get(mesh));
    face.teeth = this.teeth.map(part => ({ ...part, tooth: copies.get(part.tooth) }));
    face.iris = this.iris;
    face.materials = this.materials;
    face.neck = this.neck.clone();
    return face;
  }

  buildDistantHead() {
    const head = new THREE.Group();
    const simplified = skullGeometry(64, 48);
    const toothGeometry = this.teeth[0].tooth.geometry;
    const distantTooth = new RoundedBoxGeometry(1, 1, 1, 1, 0.17);
    const distantGlobe = new THREE.SphereGeometry(1, 12, 8);
    const batches = new Map();
    // Bake the distant expression once. Close views retain the articulated jaw.
    this.animate(0.39, 0);
    this.head.updateMatrixWorld(true);
    for (const mesh of this.head.children) {
      let geometry = mesh.geometry;
      if (geometry === toothGeometry) geometry = distantTooth;
      else if (geometry instanceof THREE.SphereGeometry && !geometry.attributes.color) geometry = distantGlobe;
      const part = mesh === this.skull ? simplified : geometry.clone();
      for (const attribute of ['position', 'normal']) {
        const morph = part.morphAttributes[attribute]?.[0];
        if (!morph) continue;
        const base = part.attributes[attribute];
        for (let i = 0; i < base.array.length; i++) {
          base.array[i] = lerp(base.array[i], morph.array[i], 0.39);
        }
      }
      part.morphAttributes = {};
      part.deleteAttribute('uv');
      part.applyMatrix4(mesh.matrix);
      if (!batches.has(mesh.material)) batches.set(mesh.material, []);
      batches.get(mesh.material).push(part);
    }
    for (const [material, parts] of batches) {
      head.add(new THREE.Mesh(mergeGeometries(parts), material));
      for (const part of parts) part.dispose();
    }
    distantTooth.dispose();
    distantGlobe.dispose();
    return head;
  }

  setOpacity(opacity) {
    for (const material of this.materials) material.opacity = opacity;
  }

  animate(jaw, approach) {
    for (const mesh of this.morphs) mesh.morphTargetInfluences[0] = jaw;
    for (const { tooth, y, z, weight, open } of this.teeth) {
      tooth.position.y = lerp(y, open[1], jaw);
      tooth.position.z = lerp(z, open[2], jaw);
      tooth.rotation.x = 0.37 * jaw * weight;
    }
    this.iris.color.setScalar(lerp(0.32, 0.73, approach));
  }
}
