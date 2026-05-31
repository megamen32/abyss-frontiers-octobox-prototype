import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  TorusGeometry,
  Vector3,
  type Material,
} from 'three';
import type { ChunkData, Face, Obstacle } from '../types';
import { GAME_CONFIG } from '../config';

export function createStaticChunkMesh(chunk: ChunkData, material: Material): Mesh | null {
  const data = chunk.staticMeshData;
  if (!data || data.indices.length === 0) {
    return null;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
  geometry.computeBoundingSphere();
  const base = material instanceof MeshStandardMaterial ? material : new MeshStandardMaterial();
  const chunkMaterial = createAbyssStaticMaterial(chunk, base);
  const mesh = new Mesh(geometry, chunkMaterial);
  mesh.position.copy(chunk.bounds.min);
  return mesh;
}


const ABYSS_STATIC_PALETTE = [
  { color: '#5b3427', accent: '#c07149', emissive: '#160915', glow: '#4d1c52', roughness: 0.86, metalness: 0.1 },
  { color: '#342447', accent: '#8864c8', emissive: '#120b2d', glow: '#492bff', roughness: 0.9, metalness: 0.16 },
  { color: '#1d3441', accent: '#4fa8bd', emissive: '#061f32', glow: '#0b9dd0', roughness: 0.82, metalness: 0.22 },
  { color: '#4a2636', accent: '#b05a78', emissive: '#220816', glow: '#a21e67', roughness: 0.88, metalness: 0.12 },
  { color: '#3b372f', accent: '#a79265', emissive: '#15120c', glow: '#79632a', roughness: 0.94, metalness: 0.08 },
] as const;

const ABYSS_STATIC_VERTEX = /* glsl */ `
varying vec3 vAbyssWorldPos;
`;

const ABYSS_STATIC_FRAGMENT = /* glsl */ `
uniform vec3 abyssBaseColor;
uniform vec3 abyssAccentColor;
uniform vec3 abyssGlowColor;
uniform float abyssRelief;
uniform float fogFade;
varying vec3 vAbyssWorldPos;

float abyssHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.17, 0.11, 0.23));
  p += dot(p, p.yzx + 19.19);
  return fract((p.x + p.y) * p.z);
}

float abyssNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = abyssHash(i + vec3(0.0, 0.0, 0.0));
  float n100 = abyssHash(i + vec3(1.0, 0.0, 0.0));
  float n010 = abyssHash(i + vec3(0.0, 1.0, 0.0));
  float n110 = abyssHash(i + vec3(1.0, 1.0, 0.0));
  float n001 = abyssHash(i + vec3(0.0, 0.0, 1.0));
  float n101 = abyssHash(i + vec3(1.0, 0.0, 1.0));
  float n011 = abyssHash(i + vec3(0.0, 1.0, 1.0));
  float n111 = abyssHash(i + vec3(1.0, 1.0, 1.0));
  float x00 = mix(n000, n100, f.x);
  float x10 = mix(n010, n110, f.x);
  float x01 = mix(n001, n101, f.x);
  float x11 = mix(n011, n111, f.x);
  return mix(mix(x00, x10, f.y), mix(x01, x11, f.y), f.z);
}

float abyssFbm(vec3 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 4; i++) {
    v += abyssNoise(p) * a;
    p = p * 2.03 + vec3(7.1, 3.4, 5.8);
    a *= 0.5;
  }
  return v;
}
`;

const ABYSS_DITHER_LOGIC = /* glsl */ `
  if (fogFade < 0.999) {
    float threshold = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    if (threshold > fogFade) discard;
  }
`;

function createAbyssStaticMaterial(chunk: ChunkData, base: MeshStandardMaterial): MeshStandardMaterial {
  const palette = ABYSS_STATIC_PALETTE[chunkMaterialIndex(chunk)];
  const mat = base.clone();
  mat.color = new Color(chunk.isCaveChunk ? '#6f8e9a' : palette.color);
  mat.emissive = new Color(chunk.isCaveChunk ? '#143a52' : palette.emissive);
  mat.emissiveIntensity = chunk.isCaveChunk ? 0.74 : 0.38;
  mat.roughness = chunk.isCaveChunk ? 0.58 : palette.roughness;
  mat.metalness = chunk.isCaveChunk ? 0.08 : palette.metalness;
  mat.userData.fogFade = 1.0;
  mat.userData.abyssPalette = palette;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.abyssBaseColor = { value: new Color(chunk.isCaveChunk ? '#6f8e9a' : palette.color) };
    shader.uniforms.abyssAccentColor = { value: new Color(chunk.isCaveChunk ? '#a2e4ff' : palette.accent) };
    shader.uniforms.abyssGlowColor = { value: new Color(chunk.isCaveChunk ? '#42cfff' : palette.glow) };
    shader.uniforms.abyssRelief = { value: chunk.isCaveChunk ? 0.09 : 0.16 };
    shader.uniforms.fogFade = { value: mat.userData.fogFade ?? 1.0 };
    mat.userData.fogFadeUniform = shader.uniforms.fogFade;
    shader.vertexShader = ABYSS_STATIC_VERTEX + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>\n  vAbyssWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
    );
    shader.fragmentShader = ABYSS_STATIC_FRAGMENT + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>\n  float abyssReliefNoise = abyssFbm(vAbyssWorldPos * 0.18);\n  normal = normalize(normal + vec3(dFdx(abyssReliefNoise), dFdy(abyssReliefNoise), 0.0) * abyssRelief);`,
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>\n  float abyssLarge = abyssFbm(vAbyssWorldPos * 0.035);\n  float abyssFine = abyssFbm(vAbyssWorldPos * 0.22);\n  float abyssStrata = smoothstep(0.35, 0.5, abs(fract(vAbyssWorldPos.y * 0.045 + abyssLarge * 0.65) - 0.5));\n  vec3 abyssRock = mix(abyssBaseColor, abyssAccentColor, clamp(abyssLarge * 0.62 + abyssStrata * 0.28 + abyssFine * 0.10, 0.0, 1.0));\n  diffuseColor.rgb *= abyssRock;\n  diffuseColor.rgb += abyssGlowColor * (0.035 + abyssFine * 0.055 + abyssStrata * 0.035);`,
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      ABYSS_DITHER_LOGIC,
    );
  };
  return mat;
}

function chunkMaterialIndex(chunk: ChunkData): number {
  let hash = 2166136261;
  const key = `${chunk.coord.x}:${chunk.coord.y}:${chunk.coord.z}:${chunk.seed}`;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const depthShift = Math.max(0, Math.floor((GAME_CONFIG.world.spawn.y - chunk.bounds.max.y) / (GAME_CONFIG.world.chunkSize * 2)));
  return Math.abs((hash >>> 0) + depthShift) % ABYSS_STATIC_PALETTE.length;
}

export function createBlackHoleEntrance(chunk: ChunkData): Group | null {
  if (!chunk.caveEntranceCenter || !chunk.caveEntranceFace || !chunk.caveEntranceRadius) return null;
  const center = new Vector3(chunk.caveEntranceCenter.x, chunk.caveEntranceCenter.y, chunk.caveEntranceCenter.z);
  const radius = chunk.caveEntranceRadius;
  const group = new Group();

  const rimRadius = radius * (1 - GAME_CONFIG.blackHole.rimThickness * 0.5);
  const rimTube = Math.max(4, radius * GAME_CONFIG.blackHole.rimThickness);
  const rimGeo = new TorusGeometry(rimRadius, rimTube, 16, 48);
  const rimPositions = rimGeo.attributes.position.array as Float32Array;
  for (let i = 0; i < rimPositions.length; i += 3) {
    const wobble = 1 + 0.08 * Math.sin(rimPositions[i] * 0.08 + rimPositions[i + 1] * 0.11 + rimPositions[i + 2] * 0.07);
    rimPositions[i] *= wobble;
    rimPositions[i + 1] *= wobble;
    rimPositions[i + 2] *= wobble;
  }
  rimGeo.attributes.position.needsUpdate = true;
  rimGeo.computeVertexNormals();
  const rimMat = new MeshStandardMaterial({
    color: new Color('#5f7680'),
    emissive: new Color('#1a303f'),
    emissiveIntensity: 0.45,
    roughness: 0.88,
    metalness: 0.05,
  });
  const rim = new Mesh(rimGeo, rimMat);

  const glowGeo = new CircleGeometry(radius * GAME_CONFIG.blackHole.glowRadiusMultiplier, 48);
  const glowMat = new MeshBasicMaterial({
    color: new Color('#8fe3ff'),
    transparent: true,
    opacity: 0.32,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const glow = new Mesh(glowGeo, glowMat);
  glow.position.z = -radius * 0.08;

  orientEntrance(group, chunk.caveEntranceFace);
  group.position.copy(center);
  group.add(glow, rim);
  return group;
}

function orientEntrance(group: Group, face: Face): void {
  switch (face) {
    case 'px':
    case 'nx':
      group.rotation.y = Math.PI / 2;
      break;
    case 'py':
    case 'ny':
      group.rotation.x = Math.PI / 2;
      break;
    case 'pz':
    case 'nz':
      break;
  }
}

export function isRepresentedByStaticChunkMesh(chunk: ChunkData, obstacle: Obstacle): boolean {
  return obstacle.type === 'box'
    && obstacle.motion === 'static'
    && chunk.staticMeshRepresentsObstacles !== false
    && Boolean(chunk.staticMeshData && chunk.staticMeshData.indices.length > 0);
}
