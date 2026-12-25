// Broom Flight 3D scene (three.js, MIT). Loaded only on the Broom Flight page.
//
// Built upon "The Aviator" by Karim Maaloul (Codrops, https://tympanus.net/codrops/?p=26501,
// licence: free to integrate or build upon in personal and commercial projects, not to be
// republished as-is). Ideas kept from it: a big rotating cylinder as the ground, low-poly
// cube clouds circling the world, a pilot that eases towards its target height and tilts with
// its speed, and pooled particles. Everything else is new: a night wizard world (hills with
// pine trees, rocks, far mountains, castles, a sky gradient, stars and a moon), a wizard on a
// broom, word rings at three heights, a magic-dust trail, spell bursts and a shock ring.
// Written for modern three.js (BufferGeometry, InstancedMesh, no TweenMax). The game rules
// live in the React reducer (broom-flight.tsx); this file only draws.
//
// Running cost: scenery that repeats (trees, rocks, mountains) is one InstancedMesh each and
// clouds share one box geometry, so a frame is about 60 draw calls. The pixel ratio is capped
// at 1.5 and steps down on slow devices (lib/games/feel.ts). While the game is paused the
// loop stops after one frame. dispose() frees every geometry, material and texture and drops
// the WebGL context, and a lost context (GPU reset, too many tabs) is reported and resumed.

import * as THREE from "three";
import { initQuality, stepQuality, type Quality } from "@/lib/games/feel";

export type SceneColors = {
  night1: string;
  night2: string;
  night3: string;
  star: string;
  moon: string;
  castle: string;
  window: string;
  parchment: string;
  parchmentEdge: string;
  ink: string;
  gold: string;
  spell: string;
  good: string;
  bad: string;
  fire: string;
  ember: string;
  displayFont: string;
};

/** What the scene draws this frame (written by React, read every frame). */
export type SceneInput = {
  round: number; // changes when a new set of rings comes
  words: string[]; // top, middle, bottom ring
  gate: number; // 0 = rings far right, 1 = rings at the broom
  lane: number; // 0 top, 1 middle, 2 bottom
  result: "" | "right" | "wrong"; // the rings were passed
  resultLane: number;
  speed: number; // 1 = start speed
  paused: boolean;
  reduced: boolean;
};

const WORLD_R = 600;
const LANE_GAP = 38;
const MID_Y = 72;
const MAX_DUST = 500;
const LABEL_W = 768;
const LABEL_H = 208;

type Dust = { x: number; y: number; z: number; vx: number; vy: number; life: number; max: number; r: number; g: number; b: number };

export class BroomScene {
  /** Called when the GPU drops the context (the scene stops) and when it is back. */
  onContextLost?: () => void;
  onContextRestored?: () => void;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(55, 1, 1, 2000);
  private world = new THREE.Group();
  private sky = new THREE.Group();
  private far = new THREE.Group(); // far mountains, turning slower than the hills
  private clouds: THREE.Group[] = [];
  private player = new THREE.Group();
  private cape!: THREE.Mesh;
  private rings: { group: THREE.Group; ring: THREE.Mesh; label: THREE.Sprite; tex: THREE.CanvasTexture; mat: THREE.MeshStandardMaterial }[] = [];
  private shock!: THREE.Sprite;
  private shockT = 1;
  private dust: THREE.Points;
  private dustData: Dust[] = [];
  private col: Record<keyof Omit<SceneColors, "displayFont">, THREE.Color>;
  private font: string;
  private input: SceneInput;
  private raf = 0;
  private running = false; // start() was called and dispose() was not
  private lost = false;
  private drewPaused = false;
  private last = 0;
  private round = -1;
  private resultShown = "";
  private halfW = 100;
  private playerX = -60;
  private playerY = MID_Y;
  private camY = MID_Y;
  private camRoll = 0;
  private vy = 0;
  private time = 0;
  private flash = 0;
  private shake = 0;
  private hemi: THREE.HemisphereLight;
  private size = { w: 1, h: 1 };
  private quality: Quality;
  private extraTextures: THREE.Texture[] = [];

  constructor(
    private canvas: HTMLCanvasElement,
    colors: SceneColors,
    input: SceneInput,
  ) {
    this.input = input;
    this.font = colors.displayFont;
    const { displayFont: _f, ...rest } = colors;
    void _f;
    this.col = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, new THREE.Color(v)])) as BroomScene["col"];

    this.quality = initQuality(window.devicePixelRatio || 1);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(this.quality.dpr);
    this.renderer.setClearColor(this.col.night1);

    // Sky: a vertical gradient behind everything; the fog fades the far hills into its horizon.
    const horizon = this.col.night2.clone().lerp(this.col.night3, 0.45);
    this.scene.background = this.gradientTexture([
      [0, this.col.night1],
      [0.55, this.col.night2],
      [1, horizon],
    ]);
    this.scene.fog = new THREE.Fog(horizon, 280, 950);

    this.hemi = new THREE.HemisphereLight(this.col.night3, this.col.night1, 1.4);
    const moonLight = new THREE.DirectionalLight(this.col.moon, 1.8);
    moonLight.position.set(-150, 350, 250);
    const rim = new THREE.DirectionalLight(this.col.spell, 0.5); // cool back light on the edges
    rim.position.set(200, 120, -300);
    const glow = new THREE.PointLight(this.col.gold, 2.2, 160, 1.2);
    glow.position.set(0, 0, 30);
    this.player.add(glow);
    this.scene.add(this.hemi, moonLight, rim, new THREE.AmbientLight(this.col.night2, 0.6));

    this.buildSky();
    this.buildWorld();
    this.buildPlayer();
    this.buildRings();
    this.dust = this.buildDust();
    this.scene.add(this.world, this.far, this.sky, this.player);

    this.camera.position.set(0, MID_Y, 210);
    this.camera.lookAt(0, MID_Y, 0);

    canvas.addEventListener("webglcontextlost", this.handleLost, false);
    canvas.addEventListener("webglcontextrestored", this.handleRestored, false);
  }

  // ---------- building ----------

  private buildSky() {
    // Stars on a big band behind everything.
    const n = 700;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const h = Math.random() * 700 - 120;
      pos.set([Math.cos(a) * 900, h, -500 - Math.random() * 300], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const stars = new THREE.Points(g, new THREE.PointsMaterial({ color: this.col.star, size: 2.2, sizeAttenuation: false, fog: false }));
    this.scene.add(stars);

    const moon = new THREE.Mesh(new THREE.SphereGeometry(34, 32, 16), new THREE.MeshBasicMaterial({ color: this.col.moon, fog: false }));
    moon.position.set(180, 230, -420);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTexture(this.col.moon), transparent: true, depthWrite: false, fog: false, opacity: 0.55 }));
    halo.scale.set(220, 220, 1);
    halo.position.copy(moon.position);
    this.scene.add(moon, halo);

    // Far mountains: one instanced cone ring behind the hills, turning slower (parallax).
    const mountGeo = new THREE.ConeGeometry(1, 1, 5);
    mountGeo.translate(0, 0.5, 0);
    const mounts = new THREE.InstancedMesh(mountGeo, new THREE.MeshStandardMaterial({ color: this.col.night3, flatShading: true, roughness: 1 }), 36);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const z = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2 + Math.random() * 0.08;
      const r = WORLD_R + 40;
      const w = 70 + Math.random() * 70;
      q.setFromAxisAngle(z, a - Math.PI / 2);
      m4.compose(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, -560), q, new THREE.Vector3(w, 120 + Math.random() * 160, w * 0.6));
      mounts.setMatrixAt(i, m4);
    }
    this.far.add(mounts);
    this.far.position.y = -WORLD_R;

    // Aviator-style clouds: a few tumbling cubes (one shared box geometry), circling the world.
    const box = new THREE.BoxGeometry(20, 20, 20);
    const mat = new THREE.MeshStandardMaterial({ color: this.col.night3, flatShading: true, roughness: 1 });
    for (let i = 0; i < 16; i++) {
      const c = new THREE.Group();
      const blocks = 3 + Math.floor(Math.random() * 3);
      for (let b = 0; b < blocks; b++) {
        const m = new THREE.Mesh(box, mat);
        m.position.set(b * 15, Math.random() * 10, Math.random() * 10);
        m.rotation.set(0, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2);
        const s = 0.2 + Math.random() * 0.9;
        m.scale.set(s, s, s);
        c.add(m);
      }
      const a = (i / 16) * Math.PI * 2;
      const h = WORLD_R + 160 + Math.random() * 160;
      c.position.set(Math.cos(a) * h, Math.sin(a) * h - WORLD_R, -180 - Math.random() * 300);
      c.rotation.z = a + Math.PI / 2;
      const s = 1 + Math.random() * 1.6;
      c.scale.set(s, s, s);
      this.clouds.push(c);
      this.sky.add(c);
    }
  }

  private buildWorld() {
    // Ground: a low-poly cylinder with bumpy hills, rotating under the broom.
    const geo = new THREE.CylinderGeometry(WORLD_R, WORLD_R, 900, 60, 8);
    geo.rotateX(-Math.PI / 2);
    const p = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const r = Math.hypot(v.x, v.y);
      if (r > 1) {
        const k = 1 + (Math.random() * 10) / r;
        p.setXY(i, v.x * k, v.y * k);
      }
    }
    geo.computeVertexNormals();
    const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: this.col.night2, flatShading: true, roughness: 1 }));
    this.world.add(ground);

    // Pine trees and rocks on the hills: one instanced mesh each.
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const z = new THREE.Vector3(0, 0, 1);
    const place = (mesh: THREE.InstancedMesh, count: number, r0: number, size: () => THREE.Vector3, zMin: number, zSpan: number) => {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        q.setFromAxisAngle(z, a - Math.PI / 2);
        m4.compose(new THREE.Vector3(Math.cos(a) * r0, Math.sin(a) * r0, zMin - Math.random() * zSpan), q, size());
        mesh.setMatrixAt(i, m4);
      }
      this.world.add(mesh);
    };
    const treeGeo = new THREE.ConeGeometry(1, 1, 6);
    treeGeo.translate(0, 0.5, 0);
    const trees = new THREE.InstancedMesh(treeGeo, new THREE.MeshStandardMaterial({ color: this.col.castle, flatShading: true, roughness: 1 }), 120);
    place(trees, 120, WORLD_R - 2, () => {
      const w = 8 + Math.random() * 6;
      return new THREE.Vector3(w, 30 + Math.random() * 34, w);
    }, -30, 320);
    const rockGeo = new THREE.DodecahedronGeometry(1, 0);
    const rocks = new THREE.InstancedMesh(rockGeo, new THREE.MeshStandardMaterial({ color: this.col.night3, flatShading: true, roughness: 1 }), 40);
    place(rocks, 40, WORLD_R + 2, () => {
      const s = 4 + Math.random() * 7;
      return new THREE.Vector3(s * 1.4, s, s);
    }, -20, 260);

    // Castles with lit windows, now and then along the way (shared geometries).
    const wallMat = new THREE.MeshStandardMaterial({ color: this.col.castle, flatShading: true });
    const roofMat = new THREE.MeshStandardMaterial({ color: this.col.night3, flatShading: true });
    const winMat = new THREE.MeshBasicMaterial({ color: this.col.window });
    const towerGeo = new THREE.CylinderGeometry(9, 11, 1, 8);
    towerGeo.translate(0, 0.5, 0);
    const roofGeo = new THREE.ConeGeometry(13, 26, 8);
    const winGeo = new THREE.PlaneGeometry(4, 7);
    const wallGeo = new THREE.BoxGeometry(80, 34, 14);
    for (let c = 0; c < 4; c++) {
      const castle = new THREE.Group();
      for (let t = 0; t < 4; t++) {
        const h = 50 + Math.random() * 70;
        const x = t * 26 - 39;
        const tower = new THREE.Mesh(towerGeo, wallMat);
        tower.scale.y = h;
        tower.position.set(x, 0, 0);
        const roof = new THREE.Mesh(roofGeo, roofMat);
        roof.position.set(x, h + 13, 0);
        const win = new THREE.Mesh(winGeo, winMat);
        win.position.set(x, h * 0.7, 11);
        castle.add(tower, roof, win);
      }
      const wall = new THREE.Mesh(wallGeo, wallMat);
      wall.position.y = 17;
      castle.add(wall);
      const a = (c / 4) * Math.PI * 2 + 0.4;
      castle.position.set(Math.cos(a) * WORLD_R, Math.sin(a) * WORLD_R, -150 - c * 30);
      castle.rotation.z = a - Math.PI / 2;
      this.world.add(castle);
    }
    this.world.position.y = -WORLD_R;
  }

  private buildPlayer() {
    // A wizard on a broom, made of simple low-poly shapes.
    const flat = (color: THREE.Color, emissive?: THREE.Color) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.8, emissive: emissive ?? new THREE.Color(0), emissiveIntensity: emissive ? 1 : 0 });
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 54, 6), flat(this.col.parchmentEdge));
    stick.rotation.z = Math.PI / 2;
    const bristles = new THREE.Mesh(new THREE.ConeGeometry(7, 20, 8), flat(this.col.ember));
    bristles.rotation.z = Math.PI / 2;
    bristles.position.x = -33;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, 3, 8), flat(this.col.gold));
    band.rotation.z = Math.PI / 2;
    band.position.x = -23;

    const robe = new THREE.Mesh(new THREE.ConeGeometry(9, 22, 8), flat(this.col.night3));
    robe.position.set(-4, 12, 0);
    const head = new THREE.Mesh(new THREE.SphereGeometry(5, 10, 8), flat(this.col.parchment));
    head.position.set(-3, 27, 0);
    const beard = new THREE.Mesh(new THREE.ConeGeometry(3.5, 8, 6), flat(this.col.star));
    beard.position.set(1, 22, 0);
    beard.rotation.z = Math.PI;
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 1.2, 12), flat(this.col.night2));
    brim.position.set(-3, 31, 0);
    const hat = new THREE.Mesh(new THREE.ConeGeometry(6, 18, 10), flat(this.col.night2));
    hat.position.set(-6, 40, 0);
    hat.rotation.z = 0.35;
    const wand = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 16, 5), flat(this.col.parchmentEdge));
    wand.position.set(9, 16, 4);
    wand.rotation.z = -1;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(1.8, 8, 6), flat(this.col.spell, this.col.spell));
    tip.position.set(15.5, 20.5, 4);
    const tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTexture(this.col.spell), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    tipGlow.scale.set(16, 16, 1);
    tipGlow.position.copy(tip.position);
    this.cape = new THREE.Mesh(new THREE.PlaneGeometry(18, 16, 4, 2), new THREE.MeshStandardMaterial({ color: this.col.bad, side: THREE.DoubleSide, flatShading: true }));
    this.cape.position.set(-14, 16, -3);
    this.player.add(stick, bristles, band, robe, head, beard, brim, hat, wand, tip, tipGlow, this.cape);
    this.player.scale.setScalar(1.25);
  }

  private buildRings() {
    const torus = new THREE.TorusGeometry(15, 2.2, 8, 28);
    const glowTex = this.glowTexture(this.col.gold);
    for (let i = 0; i < 3; i++) {
      const group = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ color: this.col.gold, emissive: this.col.gold, emissiveIntensity: 0.9, flatShading: true, metalness: 0.3, roughness: 0.4 });
      const ring = new THREE.Mesh(torus, mat);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.6 }));
      glow.scale.set(60, 60, 1);
      const c = document.createElement("canvas");
      c.width = LABEL_W;
      c.height = LABEL_H;
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      // fog: false keeps the banner colors exact at any distance; no depth test (drawn last) so
      // the tilting ring never cuts through the word.
      const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, fog: false }));
      label.position.set(0, 0, 4);
      label.renderOrder = 2;
      group.add(glow, ring, label);
      group.visible = false;
      this.scene.add(group);
      this.rings.push({ group, ring, label, tex, mat });
    }
    // A shock ring that grows out of a passed ring (right answers).
    this.shock = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.ringTexture(), color: this.col.gold, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, fog: false }));
    this.shock.visible = false;
    this.scene.add(this.shock);
  }

  private buildDust(): THREE.Points {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX_DUST * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(MAX_DUST * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    const pts = new THREE.Points(
      g,
      new THREE.PointsMaterial({ size: 5, map: this.glowTexture(new THREE.Color(1, 1, 1)), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    pts.frustumCulled = false;
    this.scene.add(pts);
    return pts;
  }

  private glowTexture(color: THREE.Color): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d")!;
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, `#${color.getHexString()}`);
    grd.addColorStop(0.3, `#${color.getHexString()}88`);
    grd.addColorStop(1, `#${color.getHexString()}00`);
    g.fillStyle = grd;
    g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  private ringTexture(): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const grd = g.createRadialGradient(64, 64, 40, 64, 64, 62);
    grd.addColorStop(0, "#ffffff00");
    grd.addColorStop(0.6, "#ffffffff");
    grd.addColorStop(1, "#ffffff00");
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  }

  private gradientTexture(stops: [number, THREE.Color][]): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = 2;
    c.height = 256;
    const g = c.getContext("2d")!;
    const grd = g.createLinearGradient(0, 0, 0, 256);
    for (const [at, color] of stops) grd.addColorStop(at, `#${color.getHexString()}`);
    g.fillStyle = grd;
    g.fillRect(0, 0, 2, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.extraTextures.push(tex);
    return tex;
  }

  private drawLabel(i: number, word: string, state: "" | "right" | "wrong") {
    const { tex, label } = this.rings[i];
    const c = tex.image as HTMLCanvasElement;
    const g = c.getContext("2d")!;
    const W = c.width;
    const H = c.height;
    g.clearRect(0, 0, W, H);
    const edge = state === "right" ? this.col.good : state === "wrong" ? this.col.bad : this.col.parchmentEdge;
    // A dark halo first, so the light banner stands out from the night sky and the moon glow.
    g.save();
    g.shadowColor = `#${this.col.castle.getHexString()}`;
    g.shadowBlur = 22;
    g.fillStyle = `#${this.col.parchment.getHexString()}`;
    g.beginPath();
    g.roundRect(18, 26, W - 36, H - 52, 56);
    g.fill();
    g.restore();
    // The parchment banner with rounded ends and a colored edge.
    g.strokeStyle = `#${edge.getHexString()}`;
    g.lineWidth = state ? 16 : 9;
    g.beginPath();
    g.roundRect(18, 26, W - 36, H - 52, 56);
    g.stroke();
    // Dark ink on parchment (contrast about 11:1), shrunk to fit long words.
    g.fillStyle = `#${this.col.ink.getHexString()}`;
    let size = 92;
    g.font = `800 ${size}px ${this.font}`;
    while (g.measureText(word).width > W - 110 && size > 40) {
      size -= 4;
      g.font = `800 ${size}px ${this.font}`;
    }
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(word, W / 2, H / 2 + 6);
    tex.needsUpdate = true;
    label.userData.aspect = W / H;
  }

  private burst(x: number, y: number, color: THREE.Color, n: number, power = 1) {
    for (let i = 0; i < n && this.dustData.length < MAX_DUST; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = (0.4 + Math.random()) * power;
      this.dustData.push({ x, y, z: 6, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: 0.6 + Math.random() * 0.6, r: color.r, g: color.g, b: color.b });
    }
  }

  // ---------- running ----------

  laneY(lane: number) {
    return MID_Y + (1 - lane) * LANE_GAP;
  }

  setInput(input: SceneInput) {
    const wasPaused = this.input.paused;
    this.input = input;
    if (wasPaused !== input.paused) this.drewPaused = false;
    if (!input.paused) this.kick();
  }

  /** The pixel ratio the scene draws at now (for tests and the report). */
  get pixelRatio() {
    return this.quality.dpr;
  }

  resize(w: number, h: number) {
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Visible half width at z = 0; the broom sits at 22% from the left edge.
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.position.z;
    this.halfW = halfH * this.camera.aspect;
    this.playerX = -this.halfW + this.halfW * 2 * 0.22;
    // Narrow screens: a smaller wizard so the rings keep room.
    this.player.scale.setScalar(THREE.MathUtils.clamp(this.halfW / 130, 0.75, 1.25));
    this.drewPaused = false;
    this.kick();
  }

  start() {
    this.running = true;
    this.kick();
  }

  /** Starts the frame loop if it is not running (after a pause, a resize or a restored context). */
  private kick() {
    if (!this.running || this.lost || this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.raf = 0;
    if (!this.running || this.lost) return;
    const ms = now - this.last;
    this.last = now;
    const paused = this.input.paused;
    if (!paused) {
      // Adapt the pixel ratio to how fast frames come (only while playing).
      const q = stepQuality(this.quality, ms);
      if (q.dpr !== this.quality.dpr) {
        this.renderer.setPixelRatio(q.dpr);
        this.renderer.setSize(this.size.w, this.size.h, false);
      }
      this.quality = q;
    }
    this.update(Math.min(0.1, ms / 1000));
    this.renderer.render(this.scene, this.camera);
    // Paused: one frame shows the paused state, then the loop sleeps until setInput wakes it.
    if (paused) {
      if (this.drewPaused) return;
      this.drewPaused = true;
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  private handleLost = (e: Event) => {
    e.preventDefault(); // tells the browser we want the context back
    this.lost = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.onContextLost?.();
  };

  private handleRestored = () => {
    // three.js sets its GL state up again and re-uploads geometries and textures on the next render.
    this.lost = false;
    this.round = -1; // redraw the banners
    this.onContextRestored?.();
    this.kick();
  };

  private update(dt: number) {
    const inp = this.input;
    const run = inp.paused ? 0 : dt;
    this.time += run;
    const speed = inp.speed;

    // World and sky turn under the broom (Aviator style); still with reduced motion.
    const turn = inp.reduced ? 0 : run * speed;
    this.world.rotation.z += turn * 0.18;
    this.sky.rotation.z += turn * 0.06;
    this.far.rotation.z += turn * 0.07;
    if (!inp.reduced) for (const c of this.clouds) for (let i = 0; i < c.children.length; i++) c.children[i].rotation.z += run * 0.06 * (i + 1);

    // Broom: ease to the lane height, tilt with the vertical speed, bob, flap the cape.
    const target = this.laneY(inp.lane);
    const prev = this.playerY;
    this.playerY += (target - this.playerY) * (1 - Math.exp(-run * 9));
    this.vy = run > 0 ? (this.playerY - prev) / run : 0;
    const bob = inp.reduced ? 0 : Math.sin(this.time * 3) * 2.2;
    this.player.position.set(this.playerX, this.playerY + bob, 0);
    this.player.rotation.z = THREE.MathUtils.clamp(this.vy * 0.004, -0.4, 0.4);
    if (!inp.reduced && run > 0) {
      const cp = this.cape.geometry.attributes.position;
      for (let i = 0; i < cp.count; i++) {
        const x = cp.getX(i);
        cp.setZ(i, Math.sin(this.time * 10 + x * 0.4) * (9 - x) * 0.15);
      }
      cp.needsUpdate = true;
    }

    // Rings: a new set each round, moving from the right edge to the broom.
    if (inp.round !== this.round) {
      this.round = inp.round;
      this.resultShown = "";
      inp.words.forEach((w, i) => this.drawLabel(i, w, ""));
    }
    // Reduced motion: the rings wait halfway (the HUD bar shows the time) and jump to the
    // broom when they are passed.
    const gate = inp.reduced ? (inp.result ? 1 : 0.55) : Math.min(1, inp.gate);
    const startX = this.halfW + 40;
    const x = startX + (this.playerX - startX) * gate;
    const labelW = Math.min(64, this.halfW * 0.74); // wider share on phones, where the lane buttons show no words
    this.rings.forEach((r, i) => {
      r.group.visible = i < inp.words.length && inp.round > 0;
      r.group.position.set(x, this.laneY(i), 0);
      r.ring.rotation.y = inp.reduced ? 0 : Math.sin(this.time * 2 + i) * 0.3;
      const aspect = (r.label.userData.aspect as number) || 3.5;
      r.label.scale.set(labelW, labelW / aspect, 1);
      // The banner fades as the ring reaches the broom, so it never hides the wizard.
      (r.label.material as THREE.SpriteMaterial).opacity = THREE.MathUtils.clamp((0.92 - gate) / 0.12, 0, 1);
      const passed = inp.result !== "" && i === inp.resultLane;
      // The ring in the broom's lane glows brighter: you can see where you will fly through.
      const aimed = !inp.result && i === inp.lane;
      r.mat.emissive.copy(passed ? (inp.result === "right" ? this.col.good : this.col.bad) : this.col.gold);
      r.mat.emissiveIntensity = passed ? 1.6 : (aimed ? 1.25 : 0.7) + Math.sin(this.time * 4 + i) * 0.15;
      const s = passed && inp.result === "right" ? 1 + Math.min(0.6, (this.flash > 0 ? 1 - this.flash : 1) * 0.6) : aimed ? 1.06 : 1;
      r.group.scale.setScalar(s);
    });

    // A result: redraw that ring's banner, burst and flash (once per round).
    if (inp.result && this.resultShown !== inp.result) {
      this.resultShown = inp.result;
      const right = inp.result === "right";
      this.drawLabel(inp.resultLane, inp.words[inp.resultLane], inp.result);
      if (!inp.reduced) {
        const y = this.laneY(inp.resultLane);
        this.burst(this.playerX + 10, y, right ? this.col.gold : this.col.bad, right ? 90 : 50, right ? 1.6 : 1.1);
        if (right) {
          this.burst(this.playerX + 10, y, this.col.spell, 40, 1.2);
          this.shock.position.set(this.playerX + 10, y, 8);
          this.shockT = 0;
        }
        this.flash = 1;
        if (!right) this.shake = 1;
      }
    }
    this.flash = Math.max(0, this.flash - run * 2.5);
    this.hemi.intensity = 1.4 + this.flash * (inp.result === "right" ? 1.5 : 0.8);
    this.shockT = Math.min(1, this.shockT + run * 2.2);
    this.shock.visible = this.shockT < 1;
    if (this.shock.visible) {
      const k = 1 - (1 - this.shockT) ** 2;
      this.shock.scale.setScalar(20 + k * 120);
      (this.shock.material as THREE.SpriteMaterial).opacity = (1 - this.shockT) * 0.9;
    }

    // Magic dust trail from the bristles.
    if (!inp.reduced && run > 0 && Math.random() < 0.9) {
      const c = Math.random() < 0.5 ? this.col.gold : this.col.spell;
      this.dustData.push({ x: this.playerX - 32, y: this.player.position.y + (Math.random() - 0.5) * 6, z: 0, vx: -0.6 - Math.random() * 0.6 * speed, vy: (Math.random() - 0.5) * 0.3, life: 0, max: 0.8 + Math.random() * 0.5, r: c.r, g: c.g, b: c.b });
    }
    // Move the dust and drop the dead grains in place (no new arrays per frame).
    const pos = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const col = this.dust.geometry.attributes.color as THREE.BufferAttribute;
    let n = 0;
    for (const d of this.dustData) {
      d.life += run;
      if (d.life >= d.max) continue;
      d.x += d.vx * run * 60;
      d.y += d.vy * run * 60;
      d.vy -= run * 0.4;
      const k = 1 - d.life / d.max;
      pos.setXYZ(n, d.x, d.y, d.z);
      col.setXYZ(n, d.r * k, d.g * k, d.b * k);
      this.dustData[n++] = d;
    }
    this.dustData.length = n;
    pos.needsUpdate = true;
    col.needsUpdate = true;
    this.dust.geometry.setDrawRange(0, n);

    // Camera: follows the broom with a soft spring, leans a little into climbs; shakes after a wrong ring.
    const ease = 1 - Math.exp(-dt * 4);
    this.camY += (MID_Y + (this.playerY - MID_Y) * 0.3 - this.camY) * ease;
    this.camRoll += ((inp.reduced ? 0 : THREE.MathUtils.clamp(-this.vy * 0.00025, -0.03, 0.03)) - this.camRoll) * ease;
    this.shake = Math.max(0, this.shake - run * 2.2);
    const sx = this.shake > 0 ? (Math.random() - 0.5) * 6 * this.shake : 0;
    const sy = this.shake > 0 ? (Math.random() - 0.5) * 6 * this.shake : 0;
    this.camera.position.set(sx, this.camY + sy, 210);
    this.camera.lookAt(0, MID_Y + (this.camY - MID_Y) * 0.7, 0);
    this.camera.rotation.z += this.camRoll;
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleRestored);
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      for (const mat of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) mats.add(mat);
      if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((mat) => {
      (mat as THREE.MeshBasicMaterial).map?.dispose();
      mat.dispose();
    });
    this.extraTextures.forEach((t) => t.dispose());
    this.scene.clear();
    this.renderer.dispose();
    // Give the context back now: browsers keep only about 16 alive and GC frees them late.
    this.renderer.forceContextLoss();
  }
}

export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    const gl = (c.getContext("webgl2") || c.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext(); // free the test context at once
    return true;
  } catch {
    return false;
  }
}
