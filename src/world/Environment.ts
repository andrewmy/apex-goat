import * as THREE from 'three';
import { getScenePreset, ScenePreset, ScenePresetId } from './WeatherPresets';

/** Deterministic hash noise for alpine peaks & valley details */
function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2(x: number, z: number): number {
  let v = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < 4; i++) {
    v += amp * valueNoise2(x * freq, z * freq);
    freq *= 2.07;
    amp *= 0.5;
  }
  return v;
}

export class AlpineEnvironment {
  public readonly sunLight: THREE.DirectionalLight;

  private readonly scene: THREE.Scene;
  private readonly fog: THREE.FogExp2;
  private readonly skyMesh: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunOffset = new THREE.Vector3();
  private readonly snowPoints: THREE.Points;
  private readonly snowPositions: Float32Array;
  private readonly snowSpeeds: Float32Array;
  private readonly snowCount: number;
  private readonly snowBoxX = 44;
  private readonly snowBoxY = 26;
  private readonly snowBoxZ = 44;
  private snowIntensity = 0;

  constructor(scene: THREE.Scene, options?: { isMobile?: boolean }) {
    const isMobile = options?.isMobile ?? false;
    const noon = getScenePreset('noon');
    this.scene = scene;
    scene.background = new THREE.Color(noon.sceneBg);
    this.fog = new THREE.FogExp2(noon.fogColor, noon.fogDensity);
    scene.fog = this.fog;
    this.sunOffset.set(noon.sunOffset[0], noon.sunOffset[1], noon.sunOffset[2]);

    // Sky dome with alpine zenith-to-horizon gradient + sun halo
    const skyGeo = new THREE.SphereGeometry(2800, 32, 20);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(noon.skyTop) },
        midColor: { value: new THREE.Color(noon.skyMid) },
        horizonColor: { value: new THREE.Color(noon.skyHorizon) },
        sunDir: { value: this.sunOffset.clone().normalize() },
        sunHaloColor: { value: new THREE.Color(noon.sunHaloColor) },
        sunHaloStrength: { value: noon.sunHaloStrength },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 horizonColor;
        uniform vec3 sunDir;
        uniform vec3 sunHaloColor;
        uniform float sunHaloStrength;
        varying vec3 vWorldDir;
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.28, h));
          col = mix(col, topColor, smoothstep(0.25, 0.85, h));
          float sunAmt = max(dot(d, sunDir), 0.0);
          col += sunHaloColor * pow(sunAmt, 64.0) * sunHaloStrength;
          col += mix(sunHaloColor, vec3(1.0), 0.35) * pow(sunAmt, 7.0) * (0.18 * sunHaloStrength);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    this.skyMesh.frustumCulled = false;
    scene.add(this.skyMesh);

    // Dramatic alpine sunlight (high cross-light from right-rear so BOTH the inner left cliff
    // AND the opposite Chasm Leap rock face catch golden alpine sun, never solid black!)
    this.hemiLight = new THREE.HemisphereLight(noon.hemiSky, noon.hemiGround, noon.hemiIntensity);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(noon.sunColor, noon.sunIntensity);
    this.sunLight.position.copy(this.sunOffset);
    this.sunLight.castShadow = true;
    const shadowSize = isMobile ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 1100;
    const d = 140;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0006;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    // Lightweight driving-snow particle volume (active during 'squall' preset)
    this.snowCount = isMobile ? 250 : 600;
    this.snowPositions = new Float32Array(this.snowCount * 3);
    this.snowSpeeds = new Float32Array(this.snowCount);
    for (let i = 0; i < this.snowCount; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * this.snowBoxX;
      this.snowPositions[i * 3 + 1] = (Math.random() - 0.5) * this.snowBoxY;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * this.snowBoxZ;
      this.snowSpeeds[i] = 0.72 + Math.random() * 0.56;
    }
    const snowGeo = new THREE.BufferGeometry();
    snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    const snowMat = new THREE.PointsMaterial({
      color: 0xf4f9ff,
      map: this.createSnowflakeTexture(),
      size: isMobile ? 0.28 : 0.24,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
      sizeAttenuation: true,
      fog: false,
    });
    this.snowPoints = new THREE.Points(snowGeo, snowMat);
    this.snowPoints.frustumCulled = false;
    this.snowPoints.visible = false;
    scene.add(this.snowPoints);

    this.buildValleyAndPeaks(scene);
    this.buildPineForest(scene, isMobile ? 320 : 700);
  }

  private createSnowflakeTexture(): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const size = 32;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    grad.addColorStop(0.55, 'rgba(235, 246, 255, 0.85)');
    grad.addColorStop(1, 'rgba(235, 246, 255, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public setPreset(
    id: ScenePresetId,
    renderer: Pick<THREE.WebGLRenderer, 'toneMappingExposure'>,
  ): ScenePreset {
    const preset = getScenePreset(id);

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.setHex(preset.sceneBg);
    } else {
      this.scene.background = new THREE.Color(preset.sceneBg);
    }

    this.fog.color.setHex(preset.fogColor);
    this.fog.density = preset.fogDensity;

    (this.skyMat.uniforms.topColor.value as THREE.Color).setHex(preset.skyTop);
    (this.skyMat.uniforms.midColor.value as THREE.Color).setHex(preset.skyMid);
    (this.skyMat.uniforms.horizonColor.value as THREE.Color).setHex(preset.skyHorizon);
    (this.skyMat.uniforms.sunHaloColor.value as THREE.Color).setHex(preset.sunHaloColor);
    this.skyMat.uniforms.sunHaloStrength.value = preset.sunHaloStrength;

    this.sunOffset.set(preset.sunOffset[0], preset.sunOffset[1], preset.sunOffset[2]);
    (this.skyMat.uniforms.sunDir.value as THREE.Vector3).copy(this.sunOffset).normalize();

    this.sunLight.color.setHex(preset.sunColor);
    this.sunLight.intensity = preset.sunIntensity;
    this.hemiLight.color.setHex(preset.hemiSky);
    this.hemiLight.groundColor.setHex(preset.hemiGround);
    this.hemiLight.intensity = preset.hemiIntensity;

    renderer.toneMappingExposure = preset.exposure;

    this.snowIntensity = preset.snowIntensity;
    this.snowPoints.visible = this.snowIntensity > 0.01;
    return preset;
  }

  public updateSunAnchor(playerPos: THREE.Vector3): void {
    this.sunLight.position.set(
      playerPos.x + this.sunOffset.x,
      playerPos.y + this.sunOffset.y,
      playerPos.z + this.sunOffset.z,
    );
    this.sunLight.target.position.copy(playerPos);
    this.sunLight.target.updateMatrixWorld();
  }

  public update(dt: number, anchorPos: THREE.Vector3): void {
    // Keep sky dome centered on the camera so horizon & sun halo never drift down the 1.3km course
    this.skyMesh.position.copy(anchorPos);
    if (this.snowIntensity <= 0.01) return;

    const halfX = this.snowBoxX * 0.5;
    const halfY = this.snowBoxY * 0.5;
    const halfZ = this.snowBoxZ * 0.5;
    const pos = this.snowPositions;

    // Anchor snow box around the player/camera and wrap each flake cleanly (zero allocations)
    for (let i = 0; i < this.snowCount; i++) {
      const sp = this.snowSpeeds[i];
      const idx = i * 3;
      let x = pos[idx] - 9.2 * sp * dt;
      let y = pos[idx + 1] - 6.4 * sp * dt;
      let z = pos[idx + 2] + 4.8 * sp * dt;

      const dx = x - anchorPos.x;
      if (dx < -halfX) x += this.snowBoxX * Math.ceil((-halfX - dx) / this.snowBoxX);
      else if (dx > halfX) x -= this.snowBoxX * Math.ceil((dx - halfX) / this.snowBoxX);

      const dy = y - (anchorPos.y + 3.0);
      if (dy < -halfY) y += this.snowBoxY * Math.ceil((-halfY - dy) / this.snowBoxY);
      else if (dy > halfY) y -= this.snowBoxY * Math.ceil((dy - halfY) / this.snowBoxY);

      const dz = z - anchorPos.z;
      if (dz < -halfZ) z += this.snowBoxZ * Math.ceil((-halfZ - dz) / this.snowBoxZ);
      else if (dz > halfZ) z -= this.snowBoxZ * Math.ceil((dz - halfZ) / this.snowBoxZ);

      pos[idx] = x;
      pos[idx + 1] = y;
      pos[idx + 2] = z;
    }

    (this.snowPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private buildValleyAndPeaks(scene: THREE.Scene): void {
    // Huge alpine valley floor ~260m below the finish + towering surrounding mountain range
    const size = 3400;
    const segs = 128;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const col = new THREE.Color();
    const tmpCol = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i) - 520; // center around the descent
      pos.setZ(i, z);

      // Deep glacial valley carved along x ~ +260 (right of the cliff drop!)
      const valleyCenterX = 280 + Math.sin(z * 0.0022) * 140;
      const distFromValley = Math.abs(x - valleyCenterX);

      // Keep the valley dramatically deep below our cliff track (y around -240m)
      const baseValleyY = -245;
      const ridgeNoise = fbm2(x * 0.0026 + 3.1, z * 0.0026 - 1.7);
      const sharpPeak = Math.pow(Math.abs(fbm2(x * 0.0018 - 4.2, z * 0.0018 + 2.4) * 2 - 1), 1.2);

      let y = baseValleyY;
      // Rise into epic jagged alpine peaks across the valley & far background
      if (distFromValley > 220) {
        const rise = Math.min(1, (distFromValley - 220) / 720);
        // Smoothly suppress mountains inside the full playable cliff corridor (including Finish Meadow down to z = -1350)
        const dxBox = Math.max(0, -190 - x, x - 180);
        const dzBox = Math.max(0, z - 160, -1350 - z);
        const boxDist = Math.hypot(dxBox, dzBox);
        const tMask = THREE.MathUtils.clamp(boxDist / 90, 0, 1);
        const corridorMask = 0.08 + 0.92 * (tMask * tMask * (3 - 2 * tMask));
        y +=
          corridorMask * (rise * rise * 780 * (0.45 + ridgeNoise * 0.75) + rise * sharpPeak * 340);
      } else {
        // Gentle valley undulations + river trough
        y += ridgeNoise * 26;
      }

      // Dramatic Matterhorn-like jagged spires in the far horizon (-Z)
      if (z < -1350) {
        const farFactor = Math.min(1, (-1350 - z) / 550);
        y += farFactor * (460 + ridgeNoise * 520 + sharpPeak * 380);
      }

      pos.setY(i, y);

      // Alpine altitude coloring: valley meadow -> dark pine -> rocky grey -> snow peaks
      if (y < -218) {
        // Glacial turquoise river bed in valley floor
        col.setHex(0x3a7d8c);
      } else if (y < -140) {
        col.setHex(0x385432).lerp(tmpCol.setHex(0x4c683d), ridgeNoise);
      } else if (y < 90) {
        col.setHex(0x63676e).lerp(tmpCol.setHex(0x8a867e), ridgeNoise);
      } else if (y < 230) {
        col.setHex(0x8f8c86).lerp(tmpCol.setHex(0xeef5fc), (y - 90) / 140);
      } else {
        col.setHex(0xf2f7fc);
      }

      colors[i * 3] = col.r;
      colors[i * 3 + 1] = col.g;
      colors[i * 3 + 2] = col.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.02,
      flatShading: true,
    });
    const terrain = new THREE.Mesh(geo, mat);
    terrain.receiveShadow = false;
    scene.add(terrain);

    // Winding glacial river strip way down in the valley for extreme height parallax
    const riverGeo = new THREE.PlaneGeometry(58, 2800, 4, 80);
    riverGeo.rotateX(-Math.PI / 2);
    const rPos = riverGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < rPos.count; i++) {
      const rz = rPos.getZ(i) - 520;
      const rx = rPos.getX(i) + 280 + Math.sin(rz * 0.0022) * 140;
      rPos.setX(i, rx);
      rPos.setZ(i, rz);
      rPos.setY(i, -230);
    }
    const riverMat = new THREE.MeshStandardMaterial({
      color: 0x3da4be,
      roughness: 0.25,
      metalness: 0.15,
    });
    scene.add(new THREE.Mesh(riverGeo, riverMat));
  }

  private buildPineForest(scene: THREE.Scene, treeCount = 700): void {
    // Hundreds of tiny instanced pine trees down in the valley floor to sell the 600m vertigo drop
    const coneGeo = new THREE.ConeGeometry(4.2, 16, 5);
    coneGeo.translate(0, 8, 0);
    const coneMat = new THREE.MeshStandardMaterial({
      color: 0x24422a,
      roughness: 0.95,
      flatShading: true,
    });
    const inst = new THREE.InstancedMesh(coneGeo, coneMat, treeCount);
    const dummy = new THREE.Object3D();

    for (let i = 0; i < treeCount; i++) {
      const z = -1250 + hash2(i, 1.3) * 1450;
      const valleyCenter = 280 + Math.sin(z * 0.0022) * 140;
      const side = hash2(i, 7.9) > 0.5 ? 1 : -1;
      const offset = 46 + hash2(i, 4.1) * 185;
      const x = valleyCenter + side * offset;
      const s = 0.7 + hash2(i, 9.7) * 0.95;
      dummy.position.set(x, -232 + hash2(i, 2.5) * 14, z);
      dummy.scale.set(s, s * (0.9 + hash2(i, 5.2) * 0.5), s);
      dummy.rotation.y = hash2(i, 8.1) * Math.PI * 2;
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
  }
}
