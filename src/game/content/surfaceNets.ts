import type { StaticChunkMeshData } from '../types';
import { GAME_CONFIG } from '../config';

export interface SurfaceNetBox {
  min: [number, number, number];
  max: [number, number, number];
}

interface SurfaceNetOptions {
  step?: number;
  rounding?: number;
  noise?: number;
}

const CUBE_CORNERS: Array<[number, number, number]> = [
  [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
  [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
];

const CUBE_EDGES: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

export function buildSurfaceNetStaticMesh(
  boxes: SurfaceNetBox[],
  origin: [number, number, number],
  options: SurfaceNetOptions = {},
): StaticChunkMeshData {
  if (boxes.length === 0) return emptyMesh();
  const step = options.step ?? GAME_CONFIG.world.meshStepNear;
  const rounding = options.rounding ?? Math.max(1.5, step * 0.34);
  const noise = options.noise ?? step * 0.12;
  const chunkSize = GAME_CONFIG.world.chunkSize;
  const cellsPerAxis = Math.max(2, Math.ceil(chunkSize / step));
  const minIndex = -1;
  const maxIndex = cellsPerAxis + 1;

  const scalarCache = new Map<string, number>();
  const vertexForCell = new Map<string, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  const gridPoint = (x: number, y: number, z: number): [number, number, number] => [
    origin[0] + x * step,
    origin[1] + y * step,
    origin[2] + z * step,
  ];
  const scalar = (x: number, y: number, z: number): number => {
    const key = `${x}:${y}:${z}`;
    const cached = scalarCache.get(key);
    if (cached !== undefined) return cached;
    const value = densityAt(gridPoint(x, y, z), boxes, rounding, noise);
    scalarCache.set(key, value);
    return value;
  };

  for (let x = minIndex; x < maxIndex; x += 1) {
    for (let y = minIndex; y < maxIndex; y += 1) {
      for (let z = minIndex; z < maxIndex; z += 1) {
        const densities = CUBE_CORNERS.map(([dx, dy, dz]) => scalar(x + dx, y + dy, z + dz));
        const minDensity = Math.min(...densities);
        const maxDensity = Math.max(...densities);
        if (minDensity >= 0 || maxDensity <= 0) continue;

        const crossings: Array<[number, number, number]> = [];
        for (const [a, b] of CUBE_EDGES) {
          const da = densities[a];
          const db = densities[b];
          if ((da < 0 && db < 0) || (da > 0 && db > 0) || da === db) continue;
          const ca = CUBE_CORNERS[a];
          const cb = CUBE_CORNERS[b];
          const t = da / (da - db);
          crossings.push([
            origin[0] + (x + ca[0] + (cb[0] - ca[0]) * t) * step,
            origin[1] + (y + ca[1] + (cb[1] - ca[1]) * t) * step,
            origin[2] + (z + ca[2] + (cb[2] - ca[2]) * t) * step,
          ]);
        }
        if (crossings.length === 0) continue;
        const pos = averagePoints(crossings);
        const normal = surfaceNormal(pos, boxes, rounding, noise, step * 0.5);
        const vertexIndex = positions.length / 3;
        positions.push(pos[0] - origin[0], pos[1] - origin[1], pos[2] - origin[2]);
        normals.push(normal[0], normal[1], normal[2]);
        vertexForCell.set(cellKey(x, y, z), vertexIndex);
      }
    }
  }

  // Build quads around scalar-grid edges where the sign changes. Each quad links
  // the four surface-net cell vertices adjacent to that grid edge.
  for (let x = minIndex; x < maxIndex; x += 1) {
    for (let y = minIndex; y <= maxIndex; y += 1) {
      for (let z = minIndex; z <= maxIndex; z += 1) {
        if (scalar(x, y, z) * scalar(x + 1, y, z) < 0) {
          addQuad(indices, positions, normals, [
            vertexForCell.get(cellKey(x, y - 1, z - 1)),
            vertexForCell.get(cellKey(x, y, z - 1)),
            vertexForCell.get(cellKey(x, y, z)),
            vertexForCell.get(cellKey(x, y - 1, z)),
          ]);
        }
      }
    }
  }
  for (let x = minIndex; x <= maxIndex; x += 1) {
    for (let y = minIndex; y < maxIndex; y += 1) {
      for (let z = minIndex; z <= maxIndex; z += 1) {
        if (scalar(x, y, z) * scalar(x, y + 1, z) < 0) {
          addQuad(indices, positions, normals, [
            vertexForCell.get(cellKey(x - 1, y, z - 1)),
            vertexForCell.get(cellKey(x, y, z - 1)),
            vertexForCell.get(cellKey(x, y, z)),
            vertexForCell.get(cellKey(x - 1, y, z)),
          ]);
        }
      }
    }
  }
  for (let x = minIndex; x <= maxIndex; x += 1) {
    for (let y = minIndex; y <= maxIndex; y += 1) {
      for (let z = minIndex; z < maxIndex; z += 1) {
        if (scalar(x, y, z) * scalar(x, y, z + 1) < 0) {
          addQuad(indices, positions, normals, [
            vertexForCell.get(cellKey(x - 1, y - 1, z)),
            vertexForCell.get(cellKey(x, y - 1, z)),
            vertexForCell.get(cellKey(x, y, z)),
            vertexForCell.get(cellKey(x - 1, y, z)),
          ]);
        }
      }
    }
  }

  if (indices.length === 0) return emptyMesh();
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
}

function densityAt(point: [number, number, number], boxes: SurfaceNetBox[], rounding: number, noise: number): number {
  let sdf = Number.POSITIVE_INFINITY;
  for (const box of boxes) {
    sdf = Math.min(sdf, roundedBoxSdf(point, box, rounding));
  }
  const n = noise === 0 ? 0 : (hashNoise(point[0] * 0.071, point[1] * 0.071, point[2] * 0.071) - 0.5) * noise;
  return -(sdf + n);
}

function roundedBoxSdf(point: [number, number, number], box: SurfaceNetBox, rounding: number): number {
  const cx = (box.min[0] + box.max[0]) * 0.5;
  const cy = (box.min[1] + box.max[1]) * 0.5;
  const cz = (box.min[2] + box.max[2]) * 0.5;
  const hx = Math.max(0.001, (box.max[0] - box.min[0]) * 0.5 - rounding);
  const hy = Math.max(0.001, (box.max[1] - box.min[1]) * 0.5 - rounding);
  const hz = Math.max(0.001, (box.max[2] - box.min[2]) * 0.5 - rounding);
  const qx = Math.abs(point[0] - cx) - hx;
  const qy = Math.abs(point[1] - cy) - hy;
  const qz = Math.abs(point[2] - cz) - hz;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  const oz = Math.max(qz, 0);
  const outside = Math.hypot(ox, oy, oz);
  const inside = Math.min(Math.max(qx, qy, qz), 0);
  return outside + inside - rounding;
}

function surfaceNormal(
  point: [number, number, number],
  boxes: SurfaceNetBox[],
  rounding: number,
  noise: number,
  eps: number,
): [number, number, number] {
  const dx = densityAt([point[0] + eps, point[1], point[2]], boxes, rounding, noise)
    - densityAt([point[0] - eps, point[1], point[2]], boxes, rounding, noise);
  const dy = densityAt([point[0], point[1] + eps, point[2]], boxes, rounding, noise)
    - densityAt([point[0], point[1] - eps, point[2]], boxes, rounding, noise);
  const dz = densityAt([point[0], point[1], point[2] + eps], boxes, rounding, noise)
    - densityAt([point[0], point[1], point[2] - eps], boxes, rounding, noise);
  const len = Math.hypot(dx, dy, dz) || 1;
  // density is positive inside, so the outward normal is -gradient(density).
  return [-dx / len, -dy / len, -dz / len];
}

function addQuad(
  indices: number[],
  positions: number[],
  normals: number[],
  quad: Array<number | undefined>,
): void {
  if (quad.some((v) => v === undefined)) return;
  const [a, b, c, d] = quad as [number, number, number, number];
  if (a === b || b === c || c === d || d === a) return;
  const pa = vertex(positions, a);
  const pb = vertex(positions, b);
  const pc = vertex(positions, c);
  const cross = crossProduct(subtract(pb, pa), subtract(pc, pa));
  const avgNormal = normalize([
    normals[a * 3] + normals[b * 3] + normals[c * 3] + normals[d * 3],
    normals[a * 3 + 1] + normals[b * 3 + 1] + normals[c * 3 + 1] + normals[d * 3 + 1],
    normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2] + normals[d * 3 + 2],
  ]);
  if (dot(cross, avgNormal) < 0) {
    indices.push(a, c, b, a, d, c);
  } else {
    indices.push(a, b, c, a, c, d);
  }
}

function averagePoints(points: Array<[number, number, number]>): [number, number, number] {
  const acc: [number, number, number] = [0, 0, 0];
  for (const point of points) {
    acc[0] += point[0];
    acc[1] += point[1];
    acc[2] += point[2];
  }
  return [acc[0] / points.length, acc[1] / points.length, acc[2] / points.length];
}

function hashNoise(x: number, y: number, z: number): number {
  const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return v - Math.floor(v);
}

function cellKey(x: number, y: number, z: number): string {
  return `${x}:${y}:${z}`;
}

function vertex(positions: number[], index: number): [number, number, number] {
  return [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
}

function subtract(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function crossProduct(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function emptyMesh(): StaticChunkMeshData {
  return { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array() };
}
