/* Eddie Simulator — 3D game logic (Claude owns this file). Uses global THREE (r147).
   Art: models/textures at the paths in ASSETS are used when present (needs an
   http server); otherwise placeholder shapes are built in code. */
(() => {
  'use strict';

  // ---------- Config ----------
  const SAVE_KEY = 'eddie-sim-v1';
  const AWAKE = { hunger: 0.2,  fun: 0.2, energy: 0,    clean: 0.015 };   // loss per second
  const ASLEEP = { hunger: 0.015, fun: 0.01, energy: -1,    clean: 0.005 }; // negative = gain (sleeping refills energy 4x faster)
  const OFFLINE_CAP = 8 * 3600, OFFLINE_FLOOR = 15;
  const MOODS = ['idle', 'happy', 'sad', 'sleepy', 'sleeping', 'eating', 'excited', 'grumpy', 'silly', 'hungry'];
  const STATS = ['hunger', 'fun', 'energy', 'clean'];
  const BALL_R = 0.055, BALL_Z = 0.25;
  const MODEL_EXT = window.EDDIE_MODEL_EXT || '.glb'; // hosted preview uses .glb.json
  const ASSETS = {
    eddie: 'assets/models/eddie' + MODEL_EXT,
    room: 'assets/models/room' + MODEL_EXT,
    ball: 'assets/models/ball' + MODEL_EXT,
    face: (m) => `assets/textures/face_${m}.png`,
    fx: (k) => `assets/fx/${k}.png`,
  };
  const served = location.protocol !== 'file:';

  const now = () => performance.now();
  const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  // ---------- Bedtime (local clock) ----------
  // Asleep 7:00pm-6:00am; tired for 5 minutes before bedtime and 5 after waking.
  const SLEEPY_BELOW = 20;             // Eddie is sleepy (won't play, can nap) below this energy
  const BED = 19 * 60, WAKE = 6 * 60, TIRED = 5;
  function dayPhase(d = new Date()) {
    const m = d.getHours() * 60 + d.getMinutes();
    if (m >= BED || m < WAKE) return 'night';
    if (m >= BED - TIRED || m < WAKE + TIRED) return 'tired';
    return 'day';
  }
  let lastPhase = null;
  let nextHungry = performance.now() + 300000;
  function wakeHungry() { S.hunger = 5; S.hungry = false; getHungry(); S.hunger = 5; }   // wakes up starving
  function getHungry() {              // Eddie wants a snack until he is fed
    if (S.hungry) return;
    S.hungry = true;
    S.hunger = Math.min(S.hunger, 45);
    say(pick(['My tummy is rumbling!', 'Snack time?', 'Feed me, please!']), 3000);
  }

  // ---------- Save state ----------
  function freshState() {
    const now = Date.now();
    return { hunger: 80, fun: 80, energy: 80, clean: 80, asleep: false, hungry: false, best: 0, born: now, last: now };
  }
  function loadState() {
    try {
      if (new URLSearchParams(location.search).has('reset')) localStorage.removeItem(SAVE_KEY);
      const saved = JSON.parse(localStorage.getItem(SAVE_KEY));
      if (saved) return { ...freshState(), ...saved };
    } catch (e) { /* no storage or bad save */ }
    return freshState();
  }
  const S = loadState();
  const save = () => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) {} };

  function decay(seconds, offline) {
    const rates = S.asleep ? ASLEEP : AWAKE;
    for (const k of STATS) {
      const before = S[k];
      S[k] = clamp(S[k] - rates[k] * seconds);
      if (offline && rates[k] > 0) S[k] = Math.max(S[k], Math.min(before, OFFLINE_FLOOR));
    }
    if (S.infinite) for (const k of STATS) S[k] = 100;   // infinite play: nothing ever runs down
    if (S.asleep && S.energy >= 100 && dayPhase() !== 'night') { S.asleep = false; say('Eddie woke up refreshed!', 3000); wakeHungry(); }
  }

  // ---------- DOM ----------
  const canvas = document.querySelector('#stage canvas');
  const speechEl = document.getElementById('speech');
  const scoreEl = document.getElementById('score');
  const ageEl = document.getElementById('age');
  const statEls = {};
  for (const k of STATS) statEls[k] = document.querySelector(`.stat[data-stat="${k}"]`);
  const buttons = {};
  document.querySelectorAll('button[data-action]').forEach((b) => { buttons[b.dataset.action] = b; });
  const settingsBtn = document.getElementById('settings-btn'), settingsPanel = document.getElementById('settings');
  if (settingsBtn && settingsPanel) settingsBtn.addEventListener('click', () => {
    const open = settingsPanel.hidden;                 // currently closed -> open it
    settingsPanel.hidden = !open;
    settingsBtn.setAttribute('aria-expanded', String(open));
    settingsBtn.textContent = open ? '⚙ Settings ▲' : '⚙ Settings';
  });

  let speechTimer = 0, nextChatter = performance.now() + 6000;
  function say(text, ms = 2500) {
    speechEl.textContent = text;
    speechEl.hidden = false;
    clearTimeout(speechTimer);
    speechTimer = setTimeout(() => { speechEl.hidden = true; }, ms);
    nextChatter = performance.now() + rand(12000, 20000);
  }

  // speech bubbles for the animals: each sits next to the animal that is talking (positioned every frame in render())
  const bubbles = {};
  function sayAnimal(who, text, ms = 2200) {
    let b = bubbles[who];
    if (!b) {
      const el = document.createElement('div');
      el.className = 'animal-bubble'; el.hidden = true;
      document.getElementById('stage').appendChild(el);
      b = bubbles[who] = { el, timer: 0, until: 0 };
    }
    b.el.textContent = text; b.el.hidden = false; b.until = performance.now() + ms;
  }

  if (!window.THREE) {
    say('Could not load 3D engine. Check your internet connection.', 1e9);
    return;
  }

  // ---------- Three.js scene ----------
  if (THREE.ColorManagement) THREE.ColorManagement.legacyMode = false; // hex colors are sRGB
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const DAY_BG = new THREE.Color('#fdf6e3'), NIGHT_BG = new THREE.Color('#2b3045');
  scene.background = DAY_BG.clone();

  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 20);
  camera.position.set(0, 0.3, 0.95);
  camera.lookAt(0, 0.13, 0);

  const hemi = new THREE.HemisphereLight('#fffaf0', '#b9a27a', 0.6);
  const sun = new THREE.DirectionalLight('#ffffff', 0.9);
  sun.position.set(0.6, 1.4, 1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -0.6, right: 0.6, top: 0.6, bottom: -0.6, near: 0.1, far: 4 });
  scene.add(hemi, sun);

  let enterK = 0, gardenSwing = null;
  const drive = { on: false, t0: 0, said: 0, carX: -2 };                  // Eddie and Lucky driving to the supermarket
  let driveCar = null, driveWheels = [];
  let gardenPlanes = [], nextPlane = performance.now() + 2000, lastSkyTap = -1e9;
  function launchPlane() {                                                 // send one airplane across the garden sky
    const idx = gardenPlanes.findIndex((q) => !q.on);
    if (idx < 0) return false;
    const free = gardenPlanes[idx];
    Object.assign(free, { on: true, t0: performance.now(), dur: rand(7000, 12000), dir: Math.random() < 0.5 ? 1 : -1, y: (idx === 0 ? 0.17 : 0.31) + rand(0, 0.03) });   // each plane has its own lane so they never cross through each other
    return true;
  }
  let roomGlb = null, sitK = 0, couchK = 0;
  // placeholder room
  const room = new THREE.Group();
  const floor = new THREE.Mesh(new THREE.CircleGeometry(2, 48), new THREE.MeshStandardMaterial({ color: '#e6d3ad', roughness: 1 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const rug = new THREE.Mesh(new THREE.CircleGeometry(0.3, 48), new THREE.MeshStandardMaterial({ color: '#c5e1a5', roughness: 1 }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.y = 0.002;
  rug.receiveShadow = true;
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshStandardMaterial({ color: '#f6ead2', roughness: 1 }));
  wall.position.set(0, 1, -0.8);
  room.add(floor, rug, wall);
  scene.add(room);

  const SEAT = 0.05, TABLE_TOP = 0.11;     // chair height Eddie is lifted by, and dining table height
  // dining room: swapped in for the living room while Eddie eats
  const dining = new THREE.Group();
  {
    const mat = (c, r = 0.9) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; dining.add(o); return o; };
    const dFloor = add(new THREE.CircleGeometry(2, 48), mat('#b98a5b', 0.8), 0, 0, 0); dFloor.rotation.x = -Math.PI / 2;
    const dRug = add(new THREE.CircleGeometry(0.34, 48), mat('#d9b48f'), 0, 0.002, 0); dRug.rotation.x = -Math.PI / 2;
    add(new THREE.PlaneGeometry(4, 2), mat('#ecc99b'), 0, 1, -0.8);
    add(new THREE.BoxGeometry(4, 0.18, 0.01), mat('#a9763f'), 0, 0.09, -0.795);          // wainscot
    add(new THREE.BoxGeometry(0.34, 0.26, 0.008), mat('#8fd0f0', 0.3), -0.38, 0.5, -0.79); // window
    add(new THREE.BoxGeometry(0.02, 0.26, 0.012), mat('#f6ead2'), -0.38, 0.5, -0.785);
    add(new THREE.BoxGeometry(0.34, 0.02, 0.012), mat('#f6ead2'), -0.38, 0.5, -0.785);
    add(new THREE.BoxGeometry(0.2, 0.15, 0.01), mat('#c5e1a5'), 0.4, 0.5, -0.79);        // picture
    // Eddie sits on a chair behind a table in front of him (he is raised by SEAT while eating)
    add(new THREE.BoxGeometry(0.5, 0.012, 0.15), mat('#c9965a', 0.7), 0, TABLE_TOP, 0.17);           // table top
    add(new THREE.BoxGeometry(0.5, 0.004, 0.06), mat('#fff8e7'), 0, TABLE_TOP + 0.008, 0.17);        // runner
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(new THREE.CylinderGeometry(0.01, 0.013, TABLE_TOP, 10), mat('#a9763f'), sx * 0.22, TABLE_TOP / 2, 0.17 + sz * 0.06);
    add(new THREE.CylinderGeometry(0.05, 0.035, 0.012, 24), mat('#ffffff', 0.4), 0, TABLE_TOP + 0.012, 0.17);   // plate
    add(new THREE.CylinderGeometry(0.02, 0.02, 0.045, 16), mat('#f2b5a0', 0.5), 0.17, TABLE_TOP + 0.03, 0.15);  // jug
    add(new THREE.BoxGeometry(0.16, 0.012, 0.14), mat('#a9763f'), 0, SEAT - 0.006, -0.02);                      // chair seat
    add(new THREE.BoxGeometry(0.16, 0.14, 0.012), mat('#a9763f'), 0, SEAT + 0.07, -0.09);                       // chair back
    for (const lx of [-1, 1]) for (const lz of [-1, 1]) add(new THREE.CylinderGeometry(0.007, 0.007, SEAT, 8), mat('#8b5e34'), lx * 0.07, SEAT / 2, -0.02 + lz * 0.06);
    add(new THREE.CylinderGeometry(0.003, 0.003, 0.5, 6), mat('#555555'), 0, 0.95, -0.5); // hanging lamp
    add(new THREE.ConeGeometry(0.1, 0.07, 24, 1, true), mat('#f6c26b', 0.5), 0, 0.68, -0.5).material.side = THREE.DoubleSide;
    dining.visible = false;
    scene.add(dining);
  }

  // couch: Eddie sits on it whenever he is not doing anything (lifted by COUCH)
  const COUCH = 0.05;
  const couch = new THREE.Group();
  {
    const mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 });
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; couch.add(o); return o; };
    const body = mat('#f2b5a0'), cushion = mat('#f7c9b6'), dark = mat('#d99a84');
    add(new THREE.BoxGeometry(0.52, COUCH - 0.012, 0.2), body, 0, (COUCH - 0.012) / 2, -0.03);          // base
    add(new THREE.BoxGeometry(0.4, 0.014, 0.17), cushion, 0, COUCH - 0.007, -0.01);                     // seat cushion
    add(new THREE.BoxGeometry(0.52, 0.16, 0.05), body, 0, 0.1, -0.13);                                   // back
    add(new THREE.BoxGeometry(0.38, 0.1, 0.03), cushion, 0, 0.115, -0.1);                                // back cushion
    for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.06, 0.1, 0.2), dark, sx * 0.23, 0.05, -0.03);  // arms
    couch.visible = false;
    scene.add(couch);
  }

  // TV to the left of the couch; Eddie alternates between the laptop and the TV while sitting
  const TV_POS = { x: -0.42, z: -0.12 };
  const tv = new THREE.Group();
  const tvScreenMat = new THREE.MeshBasicMaterial({ color: '#111418' });
  // the TV plays the owner's video while Eddie watches (muted until the first tap, since browsers block autoplay with sound)
  const tvVideo = document.createElement('video');
  if (window.EDDIE_MODEL_EXT) {            // hosted preview can't serve .mp4, so it comes wrapped as base64 JSON
    fetch('assets/video/offbrand.mp4.json').then((r) => r.json()).then((j) => {
      const bin = atob(j.mp4), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      tvVideo.src = URL.createObjectURL(new Blob([u8], { type: 'video/mp4' }));
    }).catch(() => {});
  } else tvVideo.src = 'assets/video/offbrand.mp4';
  tvVideo.loop = true; tvVideo.muted = true; tvVideo.playsInline = true; tvVideo.preload = 'auto'; tvVideo.volume = 0.6;
  const tvTex = new THREE.VideoTexture(tvVideo); tvTex.encoding = THREE.sRGBEncoding;
  window.addEventListener('pointerdown', () => { tvVideo.muted = false; }, { once: true });
  let tvPaused = false, tvPauseIcon = null;
  const tvGlow = new THREE.PointLight('#9fd0ff', 0, 0.7);
  {
    const dark = new THREE.MeshStandardMaterial({ color: '#23272e', roughness: 0.5 });
    const wood = new THREE.MeshStandardMaterial({ color: '#c9965a', roughness: 0.7 });
    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.1), wood); stand.position.y = 0.03;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.15, 0.015), dark); frame.position.y = 0.06 + 0.085;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.13), tvScreenMat); screen.position.set(0, 0.145, 0.0085);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.012, 0.04), dark); foot.position.y = 0.066;
    // pause icon, shown while the video is paused (tap the TV to pause / play)
    tvPauseIcon = new THREE.Group();
    const shade = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.13), new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.35 })); shade.position.set(0, 0.145, 0.0092);
    tvPauseIcon.add(shade);
    for (const sx of [-1, 1]) {
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.014, 0.05), new THREE.MeshBasicMaterial({ color: '#ffffff' })); bar.position.set(sx * 0.014, 0.145, 0.0097); tvPauseIcon.add(bar);
    }
    tvPauseIcon.visible = false;
    tv.add(stand, frame, screen, foot, tvPauseIcon);
    tv.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    tvGlow.position.set(0, 0.15, 0.1);
    tv.add(tvGlow);
    tv.position.set(TV_POS.x, 0.003, TV_POS.z);
    tv.rotation.y = 0.75;                                   // screen turned toward the couch
    scene.add(tv);
  }
  const pinned = S.couchPref === 'tv' || S.couchPref === 'computer';
  let lastRoom = 'living', readK = 0;
  const BEAN = { x: -0.1, z: 0.1 };
  const couchAct = { mode: pinned ? S.couchPref : 'computer', until: pinned ? Infinity : 0 };            // what Eddie is doing on the couch
  const watching = () => couchAct.mode === 'tv';

  // laptop on Eddie's lap while he sits on the couch; its screen glows on his face
  const laptop = new THREE.Group();
  let screenCv = null, screenTex = null, laptopTurn = 0, showScreen = false;
  const nextGame = () => (S.gamePref === 'minecraft' || S.gamePref === 'run') ? S.gamePref : pick(['minecraft', 'run']);   // chosen game, else random
  let compGame = nextGame();                                     // which game is on his computer
  const GAME_NAME = { minecraft: 'Minecraft', run: 'Eddie Run' };
  const screenGlow = new THREE.PointLight('#7fb8ff', 0, 0.5);
  {
    const grey = new THREE.MeshStandardMaterial({ color: '#8d99a6', roughness: 0.5 });
    const dark = new THREE.MeshStandardMaterial({ color: '#2b3340', roughness: 0.6 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.008, 0.11), grey);
    base.position.set(0, 0, -0.055);
    const keys = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.002, 0.07), dark);
    keys.position.set(0, 0.005, -0.06);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.11, 0.006), grey);
    lid.position.set(0, 0.055, 0); lid.rotation.x = -0.1;      // leans back toward the viewer
    const logo = new THREE.Mesh(new THREE.CircleGeometry(0.009, 16), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
    logo.position.set(0, 0.058, 0.0045 + 0.002); logo.rotation.x = -0.1;
    // the screen (faces Eddie; tap the laptop to turn it toward you and see what he's playing)
    screenCv = document.createElement('canvas'); screenCv.width = 256; screenCv.height = 160;
    screenTex = new THREE.CanvasTexture(screenCv); screenTex.encoding = THREE.sRGBEncoding;
    const scrRig = new THREE.Group(); scrRig.position.set(0, 0.055, 0); scrRig.rotation.x = -0.1;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.155, 0.097), new THREE.MeshBasicMaterial({ map: screenTex }));
    scr.position.z = -0.0035; scr.rotation.y = Math.PI; scrRig.add(scr);
    laptop.add(base, keys, lid, logo, scrRig);
    laptop.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    screenGlow.position.set(0, 0.07, -0.04);
    laptop.add(screenGlow);
    laptop.position.set(0, COUCH + 0.04, 0.17);
    laptop.visible = false;
    scene.add(laptop);
  }

  // Lucky's house at the front-left of the room: Eddie walks over to visit and Lucky pops out to greet him
  const LUCKY_HOUSE = { x: 0.3, z: 0.12 };                      // right side of the garden (Doggy's house is on the left)
  const DOG_HOUSE_X = -0.36;
  const luckyHouse = new THREE.Group();
  {
    const mat = (c, r = 0.9) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
    const add = (geo, m, x, y, z) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; luckyHouse.add(o); return o; };
    add(new THREE.BoxGeometry(0.15, 0.1, 0.13), mat('#f6dcb4'), 0, 0.05, 0);                                  // walls
    const roof = add(new THREE.ConeGeometry(0.115, 0.07, 4), mat('#c9654a'), 0, 0.135, 0); roof.rotation.y = Math.PI / 4;
    add(new THREE.BoxGeometry(0.04, 0.062, 0.006), mat('#6b4423'), 0, 0.031, 0.066);                          // door
    add(new THREE.CircleGeometry(0.02, 16), mat('#6b4423'), 0, 0.062, 0.0665);                                 // door arch
    add(new THREE.SphereGeometry(0.003, 8, 8), mat('#f2c14e', 0.4), 0.012, 0.03, 0.071);                       // knob
    add(new THREE.BoxGeometry(0.026, 0.026, 0.004), mat('#8fd0f0', 0.3), -0.05, 0.065, 0.067);                // window
    add(new THREE.BoxGeometry(0.026, 0.026, 0.004), mat('#8fd0f0', 0.3), 0.05, 0.065, 0.067);
    add(new THREE.BoxGeometry(0.05, 0.016, 0.004), mat('#fff8e7'), 0, 0.093, 0.067);                          // sign
    luckyHouse.position.set(LUCKY_HOUSE.x, 0.003, LUCKY_HOUSE.z);
    scene.add(luckyHouse);
  }

  // ---------- Eddie ----------
  const eddie = new THREE.Group();        // animated transform
  scene.add(eddie);
  const GREEN = new THREE.Color('#8bc34a'), GRUBBY = new THREE.Color('#8d7a45');
  const podMat = new THREE.MeshStandardMaterial({ color: GREEN.clone(), roughness: 0.55 });
  const darkMat = new THREE.MeshStandardMaterial({ color: '#4f7f24', roughness: 0.7 });

  // face texture drawn in code (also used on a model's "Face" mesh if no PNGs exist)
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = faceCanvas.height = 256;
  const fctx = faceCanvas.getContext('2d');
  const faceTex = new THREE.CanvasTexture(faceCanvas);
  faceTex.encoding = THREE.sRGBEncoding;
  const faceMat = new THREE.MeshBasicMaterial({ map: faceTex, transparent: true });
  const faceTextures = {};               // mood -> loaded PNG texture (model's "Face" mesh only)
  const pngFaceMat = new THREE.MeshBasicMaterial({ transparent: true });

  const placeholder = new THREE.Group();
  for (const x of [-0.085, 0, 0.085]) {
    const bean = new THREE.Mesh(new THREE.SphereGeometry(0.075, 32, 24), podMat);
    bean.position.set(x, 0.09, 0);
    bean.scale.z = 0.8;
    bean.castShadow = true;
    placeholder.add(bean);
  }
  for (const x of [-0.05, 0.05]) {
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.025, 16, 12), darkMat);
    foot.position.set(x, 0.012, 0.02);
    foot.scale.y = 0.5;
    foot.castShadow = true;
    placeholder.add(foot);
  }
  const stem = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.007, 8, 16, Math.PI), darkMat);
  stem.position.set(0.16, 0.12, 0);
  stem.rotation.z = -0.6;
  placeholder.add(stem);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.12), faceMat);
  face.position.set(0, 0.09, 0.062);
  placeholder.add(face);
  eddie.add(placeholder);

  const faceBase = { x: 0, s: 1 };
  let mixer = null, clips = {}, currentClip = null, modelFace = null;
  const tinted = [];                    // model materials + original colors

  // ---------- Table (snacks are served here) ----------
  const TABLE = { x: 0.21, z: -0.03, top: 0.07 };
  let sideTable = null;
  {
    const wood = new THREE.MeshStandardMaterial({ color: '#c9965a', roughness: 0.7 });
    const dark = new THREE.MeshStandardMaterial({ color: '#a9763f', roughness: 0.75 });
    const table = new THREE.Group();
    sideTable = table;
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.008, 32), wood);
    top.position.y = TABLE.top - 0.004;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.065, 0.004, 8, 32), dark);
    rim.rotation.x = Math.PI / 2; rim.position.y = TABLE.top - 0.004;
    table.add(top, rim);
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3 + 0.5;
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.007, TABLE.top - 0.008, 10), dark);
      leg.position.set(Math.cos(a) * 0.045, (TABLE.top - 0.008) / 2 + 0.003, Math.sin(a) * 0.045);
      table.add(leg);
    }
    table.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    table.position.set(TABLE.x, 0.003, TABLE.z);
    scene.add(table);
  }

  // ---------- Bathtub (pops up while Eddie has a bath) ----------
  const tub = new THREE.Group();
  const water = new THREE.Mesh(new THREE.CircleGeometry(0.1, 40),
    new THREE.MeshStandardMaterial({ color: '#8fd3f0', roughness: 0.15, transparent: true, opacity: 0.85 }));
  {
    const porcelain = new THREE.MeshStandardMaterial({ color: '#f7f9fb', roughness: 0.3, side: THREE.DoubleSide });
    const H = 0.075;
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.1, H, 40, 1, true), porcelain);
    wall.position.y = H / 2;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.007, 10, 40), porcelain);
    rim.rotation.x = Math.PI / 2; rim.position.y = H;
    const base = new THREE.Mesh(new THREE.CircleGeometry(0.1, 40), porcelain);
    base.rotation.x = -Math.PI / 2;
    water.rotation.x = -Math.PI / 2; water.position.y = 0.058;
    tub.add(wall, rim, base, water);
    const foam = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6 });
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.05 + Math.random() * 0.045;
      const b = new THREE.Mesh(new THREE.SphereGeometry(0.01 + Math.random() * 0.012, 12, 8), foam);
      b.position.set(Math.cos(a) * r, 0.062, Math.sin(a) * r * 0.9);
      tub.add(b);
    }
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), new THREE.MeshStandardMaterial({ color: '#d8a24a', roughness: 0.5 }));
      f.position.set(sx * 0.07, 0.004, sz * 0.07); tub.add(f);
    }
    tub.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    tub.position.set(0, 0.003, -0.01);
    tub.scale.set(1, 0.001, 1);
    tub.visible = false;
    scene.add(tub);
  }
  let tubK = 0;

  // ---------- Bed (Eddie lies in it while asleep) ----------
  const BED_TOP = 0.05;
  const bed = new THREE.Group();
  {
    const frame = new THREE.MeshStandardMaterial({ color: '#b98350', roughness: 0.7 });
    const sheet = new THREE.MeshStandardMaterial({ color: '#f4efe6', roughness: 0.9 });
    const quilt = new THREE.MeshStandardMaterial({ color: '#f3f3f0', roughness: 0.95 });
    const pillowMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 });
    const box = (w, h, d, mat, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); bed.add(m); return m; };
    box(0.27, 0.02, 0.15, frame, 0, 0.01, 0);                 // base
    box(0.26, 0.03, 0.14, sheet, 0, 0.035, 0);                // mattress
    box(0.012, 0.11, 0.15, frame, -0.135, 0.055, 0);          // headboard
    box(0.012, 0.06, 0.15, frame, 0.135, 0.03, 0);            // footboard
    const pil = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), pillowMat);
    pil.scale.set(0.06, 0.028, 0.054); pil.position.set(-0.078, BED_TOP + 0.012, -0.03); bed.add(pil);
    // rounded quilt roll that tucks Eddie's legs in
    // flat white sheet draped over Eddie: a thin half-tunnel from his feet up to his shoulders
    const sheetMat = new THREE.MeshStandardMaterial({ color: '#f3f3f0', roughness: 0.95, side: THREE.DoubleSide });
    const SHEET_X0 = -0.015, SHEET_X1 = 0.128, SH = 0.103, SW = 0.074;
    const tunnel = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, SHEET_X1 - SHEET_X0, 40, 1, true, 0, Math.PI), sheetMat);
    tunnel.rotation.z = Math.PI / 2;                    // axis along x, arch on top
    tunnel.scale.set(SH, 1, SW);
    tunnel.position.set((SHEET_X0 + SHEET_X1) / 2, BED_TOP, 0.003);
    bed.add(tunnel);
    const foot = new THREE.Mesh(new THREE.CircleGeometry(1, 40, 0, Math.PI), sheetMat);   // closes the foot end
    foot.rotation.y = Math.PI / 2; foot.rotation.z = Math.PI / 2;
    foot.scale.set(SW, SH, 1);
    foot.position.set(SHEET_X1, BED_TOP, 0.003);
    bed.add(foot);
    const hem = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.006, 40, 1, true, 0, Math.PI), new THREE.MeshStandardMaterial({ color: '#e4e4e0', roughness: 0.95, side: THREE.DoubleSide }));
    hem.rotation.z = Math.PI / 2; hem.scale.set(SH + 0.002, 1, SW + 0.002);
    hem.position.set(SHEET_X0 + 0.003, BED_TOP, 0.003);
    bed.add(hem);
    bed.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    bed.position.set(0, 0.003, -0.005);
    bed.visible = false;
    scene.add(bed);
  }
  let lieK = 0;

  // ---------- Lucky, Eddie's plush bunny friend (joins the ball game) ----------
  const lucky = new THREE.Group();
  const luckyRig = {};
  {
    const fur = new THREE.MeshStandardMaterial({ color: '#cdbfa6', roughness: 1 });
    const furLight = new THREE.MeshStandardMaterial({ color: '#dbcfba', roughness: 1 });
    const pink = new THREE.MeshStandardMaterial({ color: '#f2a9a0', roughness: 0.6 });
    const dark = new THREE.MeshStandardMaterial({ color: '#2b2b2b', roughness: 0.4 });
    const ell = (mat, sx, sy, sz, x, y, z, parent = lucky) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mat);
      m.scale.set(sx, sy, sz); m.position.set(x, y, z); parent.add(m); return m;
    };
    ell(fur, 0.05, 0.06, 0.045, 0, 0.06, 0);                    // body
    luckyRig.head = new THREE.Group(); luckyRig.head.position.set(0, 0.125, 0.005); lucky.add(luckyRig.head);
    ell(fur, 0.042, 0.038, 0.038, 0, 0, 0, luckyRig.head);      // head
    ell(pink, 0.0075, 0.0055, 0.006, 0, -0.004, 0.036, luckyRig.head);     // nose
    // bunny mouth: a short line down from the nose and two little curves (a tiny "w" smile)
    const lMouth = new THREE.MeshStandardMaterial({ color: '#6b5a4a', roughness: 0.8 });
    const lLine = new THREE.Mesh(new THREE.CapsuleGeometry(0.0012, 0.004, 4, 8), lMouth);
    lLine.position.set(0, -0.0108, 0.0368); luckyRig.head.add(lLine);
    for (const sd of [-1, 1]) {
      const curve = new THREE.Mesh(new THREE.TorusGeometry(0.0062, 0.0012, 6, 14, Math.PI), lMouth);
      curve.rotation.z = Math.PI; curve.position.set(sd * 0.0062, -0.0128, 0.0366); luckyRig.head.add(curve);
    }
    ell(dark, 0.0045, 0.0045, 0.0045, -0.014, 0.008, 0.033, luckyRig.head); // eyes
    ell(dark, 0.0045, 0.0045, 0.0045, 0.014, 0.008, 0.033, luckyRig.head);
    luckyRig.ears = [];
    for (const sd of [-1, 1]) {                                  // long floppy ears
      const pivot = new THREE.Group(); pivot.position.set(sd * 0.032, 0.022, 0); luckyRig.head.add(pivot);
      const ear = ell(fur, 0.017, 0.06, 0.008, 0, 0.03, 0, pivot);
      ell(furLight, 0.011, 0.045, 0.004, 0, 0.032, 0.005, pivot);
      pivot.rotation.z = -sd * 1.15;
      pivot.userData.base = -sd * 1.15; pivot.userData.sd = sd;
      luckyRig.ears.push(pivot);
    }
    const arms = [];
    for (const sd of [-1, 1]) {
      const a = ell(fur, 0.013, 0.032, 0.013, sd * 0.053, 0.065, 0.005); a.rotation.z = sd * 0.25; arms.push(a);
      ell(fur, 0.022, 0.014, 0.032, sd * 0.027, 0.014, 0.032);   // feet
    }
    luckyRig.arms = arms;
    ell(fur, 0.016, 0.016, 0.016, 0, 0.035, -0.045);             // tail
    // rainbow collar: orange / pink / purple
    const ring = (c, start, len) => {
      const seg = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.0065, 8, 16, len),
        new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 }));
      seg.rotation.x = Math.PI / 2; seg.rotation.z = start;
      seg.position.set(0, 0.099, 0.002); lucky.add(seg);
    };
    // front (+z is angle 90deg): orange on the left, pink in the middle, purple on the right; purple round the back
    ring('#ff8a2b', Math.PI / 2 + Math.PI / 6, Math.PI / 3);
    ring('#ff4fa3', Math.PI / 2 - Math.PI / 6, Math.PI / 3);
    ring('#8a3fd1', Math.PI / 2 - Math.PI / 2, Math.PI / 3);
    ring('#8a3fd1', Math.PI / 2 + Math.PI / 2, Math.PI * 2 - Math.PI * 4 / 3 + Math.PI * 0.0001);
    lucky.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
    lucky.position.set(-0.22, 0.003, 0.07);
    lucky.rotation.y = 0.35;
    lucky.visible = false;
    scene.add(lucky);
  }
  let luckyK = 0, luckyHop = 0, luckyScore = 0;

  // ---------- Doggy, Eddie's plush puppy friend (also plays ball) ----------
  const DOG_BED = { x: 0.3, z: 0.13 };
  const doggy = new THREE.Group();
  const dogRig = {};
  {
    const M = (c, r = 1) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
    const tan = M('#d9a463'), blue = M('#bcd7e6'), brown = M('#4a2a1a'), pad = M('#d9a463'), black = M('#111111', 0.3);
    const ell = (mat, sx, sy, sz, x, y, z, parent = doggy) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), mat);
      m.scale.set(sx, sy, sz); m.position.set(x, y, z); parent.add(m); return m;
    };
    ell(blue, 0.045, 0.035, 0.042, 0, 0.04, -0.012);                  // body
    for (const sd of [-1, 1]) {
      ell(brown, 0.02, 0.02, 0.028, sd * 0.03, 0.022, 0.0);    // back legs
      ell(pad, 0.018, 0.017, 0.01, sd * 0.03, 0.022, 0.026);        // back paw pads
      ell(blue, 0.024, 0.022, 0.05, sd * 0.032, 0.026, 0.05);        // front legs
      ell(pad, 0.023, 0.021, 0.014, sd * 0.032, 0.026, 0.097);       // front paws
    }
    dogRig.head = new THREE.Group(); dogRig.head.position.set(0, 0.075, 0.05); doggy.add(dogRig.head);
    ell(tan, 0.052, 0.046, 0.046, 0, 0, 0, dogRig.head);             // head
    ell(blue, 0.036, 0.027, 0.03, 0, -0.012, 0.03, dogRig.head);     // muzzle
    ell(brown, 0.0165, 0.0135, 0.012, 0, -0.002, 0.057, dogRig.head); // big brown nose
    // mouth: short line down from the nose and a smile under it, like the plush's stitching
    const mouthMat = M('#3a2216', 0.8);
    const smile = new THREE.Mesh(new THREE.TorusGeometry(0.015, 0.0022, 8, 20, Math.PI), mouthMat);
    smile.rotation.z = Math.PI; smile.scale.set(1, 0.55, 1); smile.position.set(0, -0.0225, 0.0555);
    dogRig.head.add(smile);
    // line from the nose bottom (y -0.0155) down to the middle of the smile (y -0.031)
    const mline = new THREE.Mesh(new THREE.CapsuleGeometry(0.0022, 0.0115, 4, 8), mouthMat);
    mline.position.set(0, -0.0235, 0.0568);
    dogRig.head.add(mline);
    // pink tongue hanging out under the smile
    const tongue = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), M('#ee7d8e', 0.6));
    tongue.scale.set(0.0085, 0.0085, 0.006);
    tongue.position.set(0, -0.0385, 0.0545);
    dogRig.head.add(tongue);
    dogRig.tongue = tongue;
    const tline = new THREE.Mesh(new THREE.CapsuleGeometry(0.0009, 0.006, 3, 6), M('#c9566a', 0.6));
    tline.position.set(0, -0.0385, 0.0607);
    dogRig.head.add(tline);
    dogRig.tline = tline;
    dogRig.smile = smile; dogRig.mline = mline;
    ell(black, 0.0048, 0.0048, 0.0048, -0.02, 0.018, 0.04, dogRig.head); // bead eyes
    ell(black, 0.0048, 0.0048, 0.0048, 0.02, 0.018, 0.04, dogRig.head);
    dogRig.ears = [];
    for (const sd of [-1, 1]) {
      const pivot = new THREE.Group(); pivot.position.set(sd * 0.04, 0.028, -0.004); dogRig.head.add(pivot);
      ell(brown, 0.012, 0.04, 0.022, sd * 0.01, -0.03, 0, pivot);   // floppy ear hangs down
      pivot.rotation.z = sd * 0.12;
      pivot.userData.base = sd * 0.12; pivot.userData.sd = sd;
      dogRig.ears.push(pivot);
    }
    // chew-bone he gnaws between his front paws while napping
    dogRig.bone = new THREE.Group();
    {
      const bm = M('#fff6e0', 0.6);
      const shaft = new THREE.Mesh(new THREE.CapsuleGeometry(0.0055, 0.04, 4, 10), bm); shaft.rotation.z = Math.PI / 2; dogRig.bone.add(shaft);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const k = new THREE.Mesh(new THREE.SphereGeometry(0.0085, 12, 10), bm); k.position.set(sx * 0.03, 0, sz * 0.0065); dogRig.bone.add(k);
      }
      dogRig.bone.position.set(0, 0.04, 0.108);
      doggy.add(dogRig.bone);
    }
    doggy.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    doggy.position.set(0.2, 0.003, 0.08);
    doggy.rotation.y = -0.4;
    doggy.visible = false;
    scene.add(doggy);
  }
  let dogK = 0, dogHop = 0, dogScore = 0;
  let dogPetUntil = 0;
  const dogChew = { until: 0, next: performance.now() + (/[?&]fast\b/.test(location.search) ? 60000 : rand(12000, 30000)) };
  // dog bed in the corner of the living room: Doggy naps on it until it's time to play
  const dogBed = new THREE.Group();
  {
    const M = (c, r = 1) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.02, 14, 36), M('#7da3c9'));
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.02; dogBed.add(rim);
    const cush = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.078, 0.022, 36), M('#f4e6cf'));
    cush.position.y = 0.011; dogBed.add(cush);
    dogBed.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    dogBed.position.set(DOG_BED.x, 0.002, DOG_BED.z);
    scene.add(dogBed);
  }

  // ---------- Bedroom (replaces the living room while Eddie sleeps) ----------
  const bedroom = new THREE.Group();
  const bedLight = new THREE.PointLight('#ffcf8a', 0, 0.9);
  {
    const std = (c, r = 0.9) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
    const basic = (c, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: o < 1, opacity: o });
    const add = (geo, mat, x, y, z, rx = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.x = rx; bedroom.add(m); return m; };
    const floor = add(new THREE.CircleGeometry(0.9, 48), std('#8a6a4a', 0.8), 0, 0.001, -0.1, -Math.PI / 2);
    floor.receiveShadow = true;
    const rug = add(new THREE.CircleGeometry(0.2, 40), std('#9fb7d6', 1), 0, 0.0016, 0.1, -Math.PI / 2);
    rug.scale.set(1.4, 1, 0.7); rug.receiveShadow = true;
    add(new THREE.PlaneGeometry(1.7, 0.75), std('#5d6c94', 1), 0, 0.375, -0.22);                 // back wall
    add(new THREE.BoxGeometry(1.7, 0.03, 0.012), std('#e8dcc8', 0.7), 0, 0.015, -0.214);         // baseboard
    for (const wx of [-0.27, 0.27]) {                                                              // two windows
      add(new THREE.BoxGeometry(0.23, 0.31, 0.012), std('#f1e9dd', 0.6), wx, 0.36, -0.214);       // frame
      add(new THREE.PlaneGeometry(0.19, 0.27), basic('#16204a'), wx, 0.36, -0.207);               // night sky
      add(new THREE.BoxGeometry(0.008, 0.27, 0.006), std('#f1e9dd', 0.6), wx, 0.36, -0.204);       // bars
      add(new THREE.BoxGeometry(0.19, 0.008, 0.006), std('#f1e9dd', 0.6), wx, 0.36, -0.204);
      add(new THREE.BoxGeometry(0.25, 0.012, 0.02), std('#f1e9dd', 0.6), wx, 0.2, -0.205);         // sill
      for (const cx of [-0.15, 0.15]) add(new THREE.BoxGeometry(0.05, 0.36, 0.012), std('#c8a6d6', 1), wx + cx, 0.35, -0.2);  // curtains
      for (let i = 0; i < 9; i++) {                                                               // stars
        const r = 0.0016 + Math.random() * 0.0022;
        add(new THREE.CircleGeometry(r, 8), basic('#ffffff'), wx + (Math.random() - 0.5) * 0.17, 0.36 + (Math.random() - 0.5) * 0.25, -0.2055);
      }
    }
    add(new THREE.CircleGeometry(0.036, 28), basic('#fff6c4', 0.25), -0.27, 0.4, -0.2058);        // moon glow
    add(new THREE.CircleGeometry(0.022, 28), basic('#fff6c4'), -0.27, 0.4, -0.2054);              // moon
    // bedside lamp on the little table
    const lampBase = add(new THREE.CylinderGeometry(0.008, 0.012, 0.03, 16), std('#d9b88c', 0.6), TABLE.x, TABLE.top + 0.015, TABLE.z);
    const shade = add(new THREE.CylinderGeometry(0.018, 0.028, 0.034, 20, 1, true), new THREE.MeshStandardMaterial({ color: '#ffe3a8', emissive: '#ffb860', emissiveIntensity: 0.9, side: THREE.DoubleSide }), TABLE.x, TABLE.top + 0.045, TABLE.z);
    lampBase.castShadow = true;
    bedLight.position.set(TABLE.x, TABLE.top + 0.05, TABLE.z + 0.03);
    bedroom.add(bedLight);
    bedroom.visible = false;
    scene.add(bedroom);
  }

  // ---------- Bathroom (replaces the living room while Eddie has a bath) ----------
  const bathroom = new THREE.Group();
  {
    const std = (c, r = 0.5, extra = {}) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: r }, extra));
    const basic = (c, o = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: o < 1, opacity: o });
    const add = (geo, mat, x, y, z, rx = 0, ry = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, 0); m.castShadow = true; m.receiveShadow = true; bathroom.add(m); return m; };
    const tiles = (c1, c2, repX, repY) => {                      // simple checker tile texture
      const cv = document.createElement('canvas'); cv.width = cv.height = 64;
      const x = cv.getContext('2d');
      x.fillStyle = c1; x.fillRect(0, 0, 64, 64);
      x.fillStyle = c2; x.fillRect(0, 0, 32, 32); x.fillRect(32, 32, 32, 32);
      x.strokeStyle = 'rgba(255,255,255,0.7)'; x.lineWidth = 3; x.strokeRect(0, 0, 64, 64);
      const t = new THREE.CanvasTexture(cv);
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repX, repY); t.encoding = THREE.sRGBEncoding;
      return t;
    };
    add(new THREE.CircleGeometry(0.9, 48), std('#ffffff', 0.35, { map: tiles('#cfeaf0', '#b6dde6', 12, 12) }), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
    add(new THREE.PlaneGeometry(1.7, 0.75), std('#d9f1ee', 0.8), 0, 0.375, -0.22).castShadow = false;                          // wall
    add(new THREE.PlaneGeometry(1.7, 0.3), std('#ffffff', 0.35, { map: tiles('#e6f6f8', '#cfeaf0', 24, 4) }), 0, 0.15, -0.2195).castShadow = false;  // tiled lower wall
    add(new THREE.BoxGeometry(1.7, 0.012, 0.014), std('#ffffff', 0.4), 0, 0.3, -0.214);                                       // tile trim
    add(new THREE.CircleGeometry(0.2, 32), std('#f6b7a8', 1), 0, 0.0016, 0.11, -Math.PI / 2).scale.set(1.3, 1, 0.65);            // bath mat
    // frosted window with daylight
    add(new THREE.BoxGeometry(0.2, 0.2, 0.012), std('#ffffff', 0.5), -0.3, 0.5, -0.214);
    add(new THREE.PlaneGeometry(0.17, 0.17), basic('#cfeaff'), -0.3, 0.5, -0.207);
    add(new THREE.BoxGeometry(0.006, 0.17, 0.005), std('#ffffff', 0.5), -0.3, 0.5, -0.204);
    add(new THREE.BoxGeometry(0.17, 0.006, 0.005), std('#ffffff', 0.5), -0.3, 0.5, -0.204);
    // sink with mirror
    add(new THREE.CylinderGeometry(0.03, 0.04, 0.17, 20), std('#ffffff', 0.3), 0.32, 0.09, -0.15);                              // pedestal
    add(new THREE.CylinderGeometry(0.075, 0.05, 0.05, 28), std('#ffffff', 0.25), 0.32, 0.195, -0.15);                             // basin
    add(new THREE.CylinderGeometry(0.062, 0.062, 0.004, 28), std('#9fd3e8', 0.1), 0.32, 0.216, -0.15);                           // water in it
    add(new THREE.CylinderGeometry(0.006, 0.006, 0.05, 10), std('#c9d3da', 0.2, { metalness: 0.6 }), 0.32, 0.245, -0.19);           // faucet
    add(new THREE.CylinderGeometry(0.005, 0.005, 0.03, 10), std('#c9d3da', 0.2, { metalness: 0.6 }), 0.32, 0.268, -0.178, Math.PI / 2);
    const mirror = add(new THREE.CircleGeometry(0.085, 32), std('#e6f4fb', 0.1, { metalness: 0.1, emissive: '#a9d5ec', emissiveIntensity: 0.55 }), 0.32, 0.42, -0.2125);
    mirror.scale.set(0.85, 1.1, 1);
    add(new THREE.TorusGeometry(0.085, 0.006, 8, 32), std('#e7c98a', 0.4), 0.32, 0.42, -0.212).scale.set(0.85, 1.1, 1);
    // towel on a rod
    add(new THREE.CylinderGeometry(0.004, 0.004, 0.22, 8), std('#c9d3da', 0.3, { metalness: 0.6 }), 0.0, 0.43, -0.205, 0, 0).rotation.z = Math.PI / 2;
    add(new THREE.BoxGeometry(0.1, 0.16, 0.012), std('#f6a5b5', 1), 0.0, 0.35, -0.2);
    add(new THREE.BoxGeometry(0.1, 0.016, 0.014), std('#ffffff', 1), 0.0, 0.285, -0.199);
    // rubber duck by the tub
    const yellow = std('#ffd84a', 0.5);
    add(new THREE.SphereGeometry(0.018, 16, 12), yellow, 0.2, 0.021, 0.1).scale.set(1.2, 0.9, 1);
    add(new THREE.SphereGeometry(0.011, 14, 10), yellow, 0.213, 0.04, 0.1);
    add(new THREE.ConeGeometry(0.005, 0.01, 8), std('#ff9a3c', 0.5), 0.226, 0.039, 0.1).rotation.z = -Math.PI / 2;
    bathroom.visible = false;
    scene.add(bathroom);
  }

  // ---------- Playroom (replaces the living room while the ball game is on) ----------
  const playroom = new THREE.Group();
  {
    const std = (c, r = 0.7, extra = {}) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: r }, extra));
    const add = (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = true; m.receiveShadow = true; playroom.add(m); return m; };
    add(new THREE.CircleGeometry(0.9, 48), std('#e9c99a', 0.8), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;       // wood floor
    // puzzle-mat tiles in the middle
    const cols = ['#ff8a80', '#ffd54f', '#81c784', '#64b5f6', '#ba68c8', '#ffb74d'];
    for (let i = -3; i <= 3; i++) for (let j = -1; j <= 1; j++) {
      add(new THREE.BoxGeometry(0.098, 0.003, 0.098), std(cols[((i + 3) + (j + 1) * 2) % cols.length], 0.9), i * 0.1, 0.0025, 0.08 + j * 0.1).castShadow = false;
    }
    // back wall with stripes, window, bunting
    add(new THREE.PlaneGeometry(1.7, 0.75), std('#fff1b8', 1), 0, 0.375, -0.22).castShadow = false;
    for (let i = -8; i <= 8; i += 2) add(new THREE.PlaneGeometry(0.1, 0.75), std('#ffe28a', 1), i * 0.1, 0.375, -0.2195).castShadow = false;
    add(new THREE.BoxGeometry(1.7, 0.03, 0.012), std('#ffffff', 0.7), 0, 0.015, -0.214);
    add(new THREE.BoxGeometry(0.26, 0.26, 0.012), std('#ffffff', 0.6), 0.3, 0.42, -0.214);
    add(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshBasicMaterial({ color: '#8fd3ff' }), 0.3, 0.42, -0.207);
    add(new THREE.CircleGeometry(0.03, 24), new THREE.MeshBasicMaterial({ color: '#fff3a0' }), 0.33, 0.46, -0.2065);
    add(new THREE.BoxGeometry(0.006, 0.22, 0.005), std('#ffffff', 0.6), 0.3, 0.42, -0.204);
    add(new THREE.BoxGeometry(0.22, 0.006, 0.005), std('#ffffff', 0.6), 0.3, 0.42, -0.204);
    for (let i = 0; i < 9; i++) {                                                        // bunting flags
      const f = add(new THREE.ConeGeometry(0.022, 0.04, 3), std(cols[i % cols.length], 0.9), -0.45 + i * 0.07, 0.6 - Math.sin(i / 8 * Math.PI) * -0.0 - Math.sin(i / 8 * Math.PI) * 0.03, -0.205, 0, 0, Math.PI);
      f.scale.z = 0.2;
    }
    // toy shelf with blocks
    add(new THREE.BoxGeometry(0.3, 0.02, 0.07), std('#c98f5a', 0.8), -0.32, 0.2, -0.18);
    add(new THREE.BoxGeometry(0.3, 0.02, 0.07), std('#c98f5a', 0.8), -0.32, 0.34, -0.18);
    add(new THREE.BoxGeometry(0.02, 0.15, 0.07), std('#c98f5a', 0.8), -0.46, 0.27, -0.18);
    add(new THREE.BoxGeometry(0.02, 0.15, 0.07), std('#c98f5a', 0.8), -0.18, 0.27, -0.18);
    [['#ff8a80', -0.4], ['#64b5f6', -0.36], ['#ffd54f', -0.32]].forEach(([c, x], i) => add(new THREE.BoxGeometry(0.035, 0.035, 0.035), std(c, 0.8), x, 0.2275 + 0.0, -0.18, 0, i * 0.2));
    add(new THREE.SphereGeometry(0.02, 16, 12), std('#81c784', 0.6), -0.26, 0.23, -0.18);
    add(new THREE.CylinderGeometry(0.018, 0.018, 0.04, 16), std('#ba68c8', 0.7), -0.22, 0.23, -0.18);
    add(new THREE.BoxGeometry(0.1, 0.07, 0.05), std('#ffb74d', 0.8), -0.3, 0.38, -0.18);        // toy chest on the top shelf
    // stacked ABC blocks on the floor, right side
    add(new THREE.BoxGeometry(0.05, 0.05, 0.05), std('#ff8a80', 0.7), 0.42, 0.025, 0.02, 0, 0.3);
    add(new THREE.BoxGeometry(0.05, 0.05, 0.05), std('#64b5f6', 0.7), 0.49, 0.025, 0.0, 0, -0.2);
    add(new THREE.BoxGeometry(0.05, 0.05, 0.05), std('#ffd54f', 0.7), 0.455, 0.075, 0.01, 0, 0.1);
    // balloons
    [['#ff6f91', 0.55, 0.45, -0.15], ['#6fc3ff', 0.62, 0.52, -0.16], ['#ffd166', 0.5, 0.38, -0.17]].forEach(([c, x, y, z]) => {
      add(new THREE.SphereGeometry(0.035, 20, 16), std(c, 0.3), x, y, z).scale.y = 1.2;
      add(new THREE.CylinderGeometry(0.0008, 0.0008, y - 0.04, 4), std('#ffffff', 1), x, (y - 0.04) / 2 - 0.02, z);
    });
    playroom.visible = false;
    scene.add(playroom);
  }

  // ---------- Extra rooms (only reachable from the Room picker): kitchen, garden, library ----------
  let bookRig = null, bookFlap = null;
  const kitchen = new THREE.Group(), garden = new THREE.Group(), library = new THREE.Group(), road = new THREE.Group(), shop = new THREE.Group(), pg = new THREE.Group();
  {
    const std = (c, r = 0.7, extra = {}) => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: r }, extra));
    const mk = (g) => (geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
    const checker = (c1, c2, rep) => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 64; const x = cv.getContext('2d');
      x.fillStyle = c1; x.fillRect(0, 0, 64, 64); x.fillStyle = c2; x.fillRect(0, 0, 32, 32); x.fillRect(32, 32, 32, 32);
      const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep, rep); t.encoding = THREE.sRGBEncoding; return t;
    };
    // ----- kitchen -----
    {
      const add = mk(kitchen);
      add(new THREE.CircleGeometry(0.9, 48), std('#ffffff', 0.5, { map: checker('#fff4e0', '#e0705f', 12) }), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
      add(new THREE.PlaneGeometry(1.7, 0.75), std('#fff0cf', 1), 0, 0.375, -0.22).castShadow = false;
      add(new THREE.PlaneGeometry(1.7, 0.2), std('#ffffff', 0.4, { map: checker('#ffffff', '#cfe8f0', 28) }), 0, 0.24, -0.2185).castShadow = false;   // backsplash
      for (const cx of [-0.4, -0.2]) add(new THREE.BoxGeometry(0.17, 0.12, 0.07), std('#c98f5a', 0.8), cx, 0.5, -0.185);   // wall cabinets
      add(new THREE.BoxGeometry(0.5, 0.11, 0.07), std('#c98f5a', 0.8), -0.45, 0.5, -0.185);
      add(new THREE.BoxGeometry(0.6, 0.15, 0.1), std('#e8d8c0', 0.8), -0.33, 0.075, -0.17);        // counter base
      add(new THREE.BoxGeometry(0.62, 0.012, 0.11), std('#8c8c93', 0.4), -0.33, 0.156, -0.17);     // counter top
      add(new THREE.CylinderGeometry(0.035, 0.03, 0.012, 20), std('#c8d3da', 0.2, { metalness: 0.6 }), -0.4, 0.164, -0.17);   // sink
      add(new THREE.CylinderGeometry(0.004, 0.004, 0.04, 8), std('#c8d3da', 0.2, { metalness: 0.6 }), -0.4, 0.185, -0.205);
      add(new THREE.BoxGeometry(0.14, 0.15, 0.1), std('#f4f4f4', 0.5), 0.0, 0.075, -0.17);         // stove
      for (const sx of [-1, 1]) add(new THREE.CylinderGeometry(0.02, 0.02, 0.004, 16), std('#2b2b2b', 0.6), sx * 0.033, 0.152, -0.17);
      add(new THREE.CylinderGeometry(0.03, 0.028, 0.035, 16), std('#7a8a99', 0.3, { metalness: 0.5 }), -0.033, 0.17, -0.17);         // pot
      add(new THREE.BoxGeometry(0.15, 0.4, 0.12), std('#e6f1f7', 0.4), 0.33, 0.2, -0.16);          // fridge
      add(new THREE.BoxGeometry(0.01, 0.12, 0.012), std('#a8b4bb', 0.3), 0.28, 0.27, -0.09);
      add(new THREE.CircleGeometry(0.1, 28), new THREE.MeshBasicMaterial({ color: '#8fd3ff' }), 0.5, 0.42, -0.215);   // little window
      add(new THREE.CylinderGeometry(0.06, 0.06, 0.006, 24), std('#ffd166', 0.8), 0.2, 0.012, 0.14, 0, 0, 0).scale.set(1.3, 1, 0.8);    // mat
      // pantry: tall open cupboard between the stove and the fridge, stocked with jars, cans and boxes
      {
        const wood = std('#a9774a', 0.8), PX = 0.16, PZ = -0.175;
        add(new THREE.BoxGeometry(0.13, 0.33, 0.006), wood, PX, 0.165, -0.217);                                            // back
        for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.007, 0.33, 0.09), wood, PX + sx * 0.0615, 0.165, PZ);        // sides
        add(new THREE.BoxGeometry(0.14, 0.01, 0.1), wood, PX, 0.335, PZ);                                                  // top
        const cols = ['#e2574c', '#f2b84b', '#58a550', '#4a90d9', '#a368c9'];
        [0.004, 0.088, 0.168, 0.248].forEach((sy, r) => {
          add(new THREE.BoxGeometry(0.12, 0.005, 0.088), wood, PX, sy + 0.002, PZ);                                        // shelf board
          for (let k = 0; k < 4; k++) {
            const x = PX - 0.045 + k * 0.03, c = cols[(r + k * 2) % 5], kind = (r + k) % 3;
            if (kind === 0) { add(new THREE.CylinderGeometry(0.011, 0.011, 0.034, 12), std(c, 0.5), x, sy + 0.022, PZ + 0.005); add(new THREE.CylinderGeometry(0.012, 0.012, 0.006, 12), std('#f3ead7', 0.7), x, sy + 0.042, PZ + 0.005); }   // jar with lid
            else if (kind === 1) add(new THREE.CylinderGeometry(0.01, 0.01, 0.038, 12), std(c, 0.4, { metalness: 0.4 }), x, sy + 0.024, PZ + 0.005);   // can
            else add(new THREE.BoxGeometry(0.022, 0.044, 0.02), std(c, 0.7), x, sy + 0.027, PZ + 0.005);                       // box of cereal
          }
        });
        add(new THREE.SphereGeometry(0.02, 12, 8), std('#e8c07a', 0.8), PX + 0.03, 0.337 + 0.012, PZ).scale.set(1.4, 0.7, 1);   // loaf of bread on top
      }
      kitchen.visible = false; scene.add(kitchen);
    }
    // ----- garden -----
    {
      const add = mk(garden);
      add(new THREE.CircleGeometry(0.95, 48), std('#7ed36b', 1), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
      add(new THREE.PlaneGeometry(1.8, 0.8), new THREE.MeshBasicMaterial({ color: '#a8dcff' }), 0, 0.4, -0.3);                 // sky
      add(new THREE.CircleGeometry(0.05, 24), new THREE.MeshBasicMaterial({ color: '#fff3a0' }), 0.45, 0.58, -0.29);           // sun
      for (const [cx, cy, cw] of [[-0.3, 0.52, 0.12], [0.1, 0.62, 0.15], [-0.05, 0.45, 0.09]]) add(new THREE.CircleGeometry(cw, 20), new THREE.MeshBasicMaterial({ color: '#ffffff' }), cx, cy, -0.285).scale.set(1.8, 0.7, 1);   // clouds
      for (let i = -9; i <= 9; i++) add(new THREE.BoxGeometry(0.03, 0.14, 0.01), std('#fff6e5', 0.8), i * 0.06, 0.07, -0.21);       // picket fence
      add(new THREE.BoxGeometry(1.2, 0.015, 0.008), std('#f1e6cf', 0.8), 0, 0.05, -0.2);
      add(new THREE.BoxGeometry(1.2, 0.015, 0.008), std('#f1e6cf', 0.8), 0, 0.1, -0.2);
      add(new THREE.CylinderGeometry(0.014, 0.018, 0.2, 10), std('#8b5a35', 0.9), -0.33, 0.1, -0.16);                          // tree
      add(new THREE.SphereGeometry(0.09, 20, 16), std('#4f9f4a', 0.9), -0.33, 0.27, -0.16);
      add(new THREE.SphereGeometry(0.06, 16, 12), std('#5db05a', 0.9), -0.28, 0.32, -0.15);
      [['#ff6f91', -0.1], ['#ffd54f', 0.0], ['#ba68c8', 0.1], ['#ff8a65', 0.2]].forEach(([c, x], i) => {                          // flowers
        add(new THREE.CylinderGeometry(0.0015, 0.0015, 0.05, 6), std('#3e8e41', 1), x, 0.025, -0.1 - i * 0.012);
        add(new THREE.SphereGeometry(0.012, 12, 10), std(c, 0.6), x, 0.055, -0.1 - i * 0.012);
      });
      add(new THREE.BoxGeometry(0.1, 0.02, 0.06), std('#c98f5a', 0.8), 0.4, 0.05, -0.05);                                    // bench
      add(new THREE.BoxGeometry(0.1, 0.05, 0.01), std('#c98f5a', 0.8), 0.4, 0.085, -0.08);
      for (const sx of [-1, 1]) add(new THREE.BoxGeometry(0.01, 0.045, 0.05), std('#8b5a35', 0.8), 0.4 + sx * 0.04, 0.0225, -0.05);
      // airplanes cross the garden sky at random times (animated in render(); they only exist in the garden group)
      const makePlane = (color) => {
        const g = new THREE.Group(), mesh = (geo, c, x, y) => { const m = new THREE.Mesh(geo, std(c, 0.55)); m.position.set(x, y, 0); g.add(m); return m; };
        mesh(new THREE.CapsuleGeometry(0.012, 0.07, 6, 12), '#f4f6f8', 0, 0).rotation.z = Math.PI / 2;      // fuselage
        mesh(new THREE.BoxGeometry(0.02, 0.003, 0.09), color, 0.005, 0);                                         // wings
        mesh(new THREE.BoxGeometry(0.012, 0.003, 0.034), color, -0.04, 0.003);                                  // tail wings
        mesh(new THREE.BoxGeometry(0.014, 0.02, 0.003), color, -0.04, 0.012);                                   // tail fin
        const c = mesh(new THREE.SphereGeometry(0.008, 10, 8), '#7fb8ff', 0.03, 0.007); c.scale.set(1.2, 0.8, 0.9);   // cockpit
        for (const sz of [1, -1]) for (let i = 0; i < 4; i++) {                  // passenger windows, each with a tiny Eddie looking out
          const w = new THREE.Group(); w.position.set(-0.026 + i * 0.0165, 0.003, sz * 0.0118); w.rotation.y = sz > 0 ? 0 : Math.PI;
          const glass = new THREE.Mesh(new THREE.CircleGeometry(0.0068, 16), new THREE.MeshBasicMaterial({ color: '#9fd3ff' })); w.add(glass);
          const head = new THREE.Mesh(new THREE.SphereGeometry(0.0052, 12, 10), new THREE.MeshBasicMaterial({ color: '#a8d5ae' })); head.position.set(0, -0.0006, 0.001); head.scale.set(0.9, 1.15, 0.5); w.add(head);
          for (const ex of [-1, 1]) { const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0009, 6, 5), new THREE.MeshBasicMaterial({ color: '#222' })); eye.position.set(ex * 0.0017, 0.0004, 0.0025); w.add(eye); }
          g.add(w);
        }
        g.scale.setScalar(2); g.visible = false; garden.add(g); return g;
      };
      gardenPlanes = [makePlane('#e2574c'), makePlane('#4a90d9')].map((obj) => ({ obj, t0: 0, dur: 1, dir: 1, y: 0.66, on: false }));
      // Doggy's dog house (he is tucked inside it while the garden is shown)
      add(new THREE.BoxGeometry(0.17, 0.11, 0.14), std('#e9c58f', 0.9), DOG_HOUSE_X, 0.055, 0.04);                                   // walls
      const dRoof = add(new THREE.ConeGeometry(0.135, 0.075, 4), std('#b5533c', 0.85), DOG_HOUSE_X, 0.1475, 0.04); dRoof.rotation.y = Math.PI / 4;
      add(new THREE.CircleGeometry(0.03, 20), std('#4a3426', 1), DOG_HOUSE_X, 0.045, 0.1112);                                          // round door
      add(new THREE.BoxGeometry(0.06, 0.045, 0.004), std('#4a3426', 1), DOG_HOUSE_X, 0.0225, 0.1112);
      add(new THREE.BoxGeometry(0.055, 0.016, 0.004), std('#fff8e7', 0.8), DOG_HOUSE_X, 0.095, 0.1125);                                // sign
      add(new THREE.CylinderGeometry(0.04, 0.03, 0.02, 24), std('#d9534f', 0.6), DOG_HOUSE_X + 0.12, 0.01, 0.15);                         // food bowl
      const water = add(new THREE.CircleGeometry(0.034, 24), new THREE.MeshBasicMaterial({ color: '#4fc3f7' }), DOG_HOUSE_X + 0.12, 0.0207, 0.15, -Math.PI / 2);   // water in the bowl (unlit so it stays bright)
      water.castShadow = false;
      garden.visible = false; scene.add(garden);
    }
    // ----- road to the supermarket (Eddie and Lucky drive there) -----
    {
      const add = mk(road);
      add(new THREE.CircleGeometry(0.95, 48), std('#7ed36b', 1), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
      add(new THREE.PlaneGeometry(1.8, 0.8), new THREE.MeshBasicMaterial({ color: '#a8dcff' }), 0, 0.4, -0.3);
      add(new THREE.CircleGeometry(0.05, 24), new THREE.MeshBasicMaterial({ color: '#fff3a0' }), -0.5, 0.58, -0.29);
      add(new THREE.BoxGeometry(1.9, 0.002, 0.2), std('#6b6f78', 0.95), 0, 0.002, 0.1).castShadow = false;                 // road
      for (let i = -9; i <= 9; i++) add(new THREE.BoxGeometry(0.07, 0.0022, 0.012), std('#fff6e5', 0.9), i * 0.11, 0.0032, 0.1).castShadow = false;   // lane dashes
      add(new THREE.BoxGeometry(0.62, 0.2, 0.2), std('#f4ead2', 0.9), 0.3, 0.1, -0.14);                                   // supermarket building
      add(new THREE.BoxGeometry(0.66, 0.025, 0.24), std('#c9453a', 0.8), 0.3, 0.2125, -0.14);
      add(new THREE.BoxGeometry(0.2, 0.1, 0.004), new THREE.MeshStandardMaterial({ color: '#9fd3ff', roughness: 0.2, transparent: true, opacity: 0.8 }), 0.3, 0.06, -0.037);
      add(new THREE.BoxGeometry(0.64, 0.02, 0.07), std('#c9453a', 0.8), 0.3, 0.125, 0);                                   // awning
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128; const cx = cv.getContext('2d');
      cx.fillStyle = '#2f7d4f'; cx.fillRect(0, 0, 512, 128); cx.fillStyle = '#fff'; cx.font = 'bold 66px sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('SUPERMARKET', 256, 68);
      const st = new THREE.CanvasTexture(cv); st.encoding = THREE.sRGBEncoding;
      add(new THREE.PlaneGeometry(0.4, 0.1), new THREE.MeshBasicMaterial({ map: st }), 0.3, 0.17, -0.036).castShadow = false;
      add(new THREE.CylinderGeometry(0.012, 0.016, 0.16, 8), std('#8b5a35', 0.9), -0.45, 0.08, -0.12);                      // tree
      add(new THREE.SphereGeometry(0.09, 16, 12), std('#58a550', 0.9), -0.45, 0.22, -0.12);
      const car = new THREE.Group(); car.position.set(-2, 0, 0.1); road.add(car); driveCar = car;                          // the car (open top)
      const cadd = mk(car);
      cadd(new THREE.BoxGeometry(0.36, 0.05, 0.15), std('#e2574c', 0.5), 0, 0.055, 0);
      cadd(new THREE.BoxGeometry(0.1, 0.035, 0.15), std('#e2574c', 0.5), 0.14, 0.09, 0);
      cadd(new THREE.BoxGeometry(0.005, 0.05, 0.14), new THREE.MeshStandardMaterial({ color: '#bfe4ff', transparent: true, opacity: 0.55 }), 0.085, 0.105, 0).rotation.z = -0.4;
      for (const hz of [-0.05, 0.05]) cadd(new THREE.SphereGeometry(0.011, 8, 8), new THREE.MeshBasicMaterial({ color: '#fff7b0' }), 0.185, 0.065, hz);
      for (const [wx, wz] of [[-0.11, -0.08], [0.11, -0.08], [-0.11, 0.08], [0.11, 0.08]]) {
        const wg = new THREE.Group(); wg.position.set(wx, 0.03, wz); car.add(wg);
        const tyre = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 16), std('#2b2b30', 0.9)); tyre.rotation.x = Math.PI / 2; tyre.castShadow = true; wg.add(tyre);
        wg.add(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.008, 0.022), std('#d8d8d8', 0.5)));
        driveWheels.push(wg);
      }
      road.visible = false; scene.add(road);
    }
    // ----- inside the supermarket -----
    {
      const add = mk(shop);
      add(new THREE.CircleGeometry(0.95, 48), new THREE.MeshStandardMaterial({ map: checker('#f4f1e8', '#d8e6ee', 8), roughness: 0.6 }), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
      add(new THREE.PlaneGeometry(1.8, 0.75), std('#f6f0de', 1), 0, 0.375, -0.28).castShadow = false;
      const cols = ['#e2574c', '#f2b84b', '#58a550', '#4a90d9', '#a368c9', '#f08a4b'];
      for (const sx of [-0.52, -0.18, 0.18, 0.52]) {
        add(new THREE.BoxGeometry(0.3, 0.3, 0.07), std('#d9d4c4', 0.9), sx, 0.15, -0.24);
        for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) add(new THREE.BoxGeometry(0.036, 0.05, 0.03), std(cols[(r * 2 + c + Math.round(Math.abs(sx) * 10)) % 6], 0.7), sx - 0.12 + c * 0.048, 0.04 + r * 0.07, -0.2);
      }
      const cv = document.createElement('canvas'); cv.width = 512; cv.height = 96; const cx = cv.getContext('2d');
      cx.fillStyle = '#2f7d4f'; cx.fillRect(0, 0, 512, 96); cx.fillStyle = '#fff'; cx.font = 'bold 56px sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('SUPERMARKET', 256, 50);
      const st = new THREE.CanvasTexture(cv); st.encoding = THREE.sRGBEncoding;
      add(new THREE.PlaneGeometry(0.6, 0.11), new THREE.MeshBasicMaterial({ map: st }), 0, 0.52, -0.27).castShadow = false;
      for (const [fx, fc] of [[-0.62, '#e2574c'], [-0.5, '#f2b84b'], [-0.38, '#58a550']]) {
        add(new THREE.BoxGeometry(0.1, 0.04, 0.08), std('#b98a57', 0.9), fx, 0.02, 0.12);
        for (let k = 0; k < 6; k++) add(new THREE.SphereGeometry(0.014, 10, 8), std(fc, 0.6), fx - 0.03 + (k % 3) * 0.03, 0.05, 0.1 + Math.floor(k / 3) * 0.035);
      }
      add(new THREE.BoxGeometry(0.2, 0.07, 0.09), std('#c9453a', 0.8), 0.55, 0.035, 0.1);
      add(new THREE.BoxGeometry(0.2, 0.004, 0.06), std('#333', 0.9), 0.55, 0.072, 0.1);
      const cart = new THREE.Group(); cart.position.set(0.17, 0, 0.1); shop.add(cart);
      const ca = mk(cart), wire = new THREE.MeshStandardMaterial({ color: '#c8ccd2', roughness: 0.4, metalness: 0.5 });
      ca(new THREE.BoxGeometry(0.1, 0.002, 0.07), wire, 0, 0.04, 0);
      for (const [bx, bz, w, d] of [[0, 0.035, 0.1, 0.002], [0, -0.035, 0.1, 0.002], [0.05, 0, 0.002, 0.07], [-0.05, 0, 0.002, 0.07]]) ca(new THREE.BoxGeometry(w, 0.045, d), wire, bx, 0.0625, bz);
      ca(new THREE.BoxGeometry(0.002, 0.002, 0.07), wire, -0.05, 0.1, 0); ca(new THREE.BoxGeometry(0.002, 0.05, 0.002), wire, -0.05, 0.075, 0.035);
      for (const [gx, gc] of [[-0.03, '#f2b84b'], [0, '#4a90d9'], [0.03, '#58a550']]) ca(new THREE.BoxGeometry(0.025, 0.04, 0.025), std(gc, 0.7), gx, 0.065, 0);
      for (const wx of [-0.04, 0.04]) for (const wz of [-0.025, 0.025]) ca(new THREE.SphereGeometry(0.008, 8, 8), std('#222', 0.9), wx, 0.01, wz);
      shop.visible = false; scene.add(shop);
    }
    // ----- playground (its own room): swing set, slide and sandbox -----
    {
      const padd = mk(pg);
      padd(new THREE.CircleGeometry(0.95, 48), std('#7ed36b', 1), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
      padd(new THREE.CircleGeometry(0.5, 40), std('#e8c9a0', 1), 0, 0.0016, -0.08, -Math.PI / 2).castShadow = false;               // play surface
      padd(new THREE.PlaneGeometry(1.8, 0.8), new THREE.MeshBasicMaterial({ color: '#a8dcff' }), 0, 0.4, -0.3);
      padd(new THREE.CircleGeometry(0.05, 24), new THREE.MeshBasicMaterial({ color: '#fff3a0' }), 0.5, 0.58, -0.29);
      for (const [cx, cy, cw] of [[-0.3, 0.52, 0.12], [0.1, 0.62, 0.15]]) padd(new THREE.CircleGeometry(cw, 20), new THREE.MeshBasicMaterial({ color: '#ffffff' }), cx, cy, -0.285).scale.set(1.8, 0.7, 1);
      for (let i = -9; i <= 9; i++) padd(new THREE.BoxGeometry(0.03, 0.14, 0.01), std('#fff6e5', 0.8), i * 0.06, 0.07, -0.21);       // picket fence
        const metal = std('#e2574c', 0.5), pole = std('#4a90d9', 0.5), yellow = std('#ffd54f', 0.6), wood = std('#c98f5a', 0.8);
        const sx0 = 0.27, sz0 = -0.15, H = 0.17;
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {                                  // A-frame legs
          const leg = padd(new THREE.CylinderGeometry(0.004, 0.004, H * 1.08, 8), pole, sx0 + sx * 0.055 + sx * 0.0, H / 2, sz0 + sz * 0.025, sz * 0.18);
        }
        padd(new THREE.CylinderGeometry(0.005, 0.005, 0.13, 10), metal, sx0, H, sz0, 0, 0, Math.PI / 2);   // top bar
        gardenSwing = new THREE.Group(); gardenSwing.position.set(sx0, H, sz0); pg.add(gardenSwing);
        for (const x of [-0.02, 0.02]) { const r = new THREE.Mesh(new THREE.CylinderGeometry(0.0013, 0.0013, 0.1, 6), std('#555555', 0.7)); r.position.set(x, -0.05, 0); gardenSwing.add(r); }
        const seat = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.007, 0.022), yellow); seat.position.set(0, -0.1, 0); seat.castShadow = true; gardenSwing.add(seat);
        // slide: ladder + platform + sloped slide
        const lx = -0.23, lz = -0.14;
        for (const sz of [-1, 1]) padd(new THREE.BoxGeometry(0.006, 0.12, 0.006), pole, lx - 0.03, 0.06, lz + sz * 0.02);          // platform posts
        padd(new THREE.BoxGeometry(0.06, 0.006, 0.05), yellow, lx - 0.03, 0.12, lz);                                               // platform
        for (let i = 0; i < 4; i++) padd(new THREE.BoxGeometry(0.006, 0.004, 0.04), wood, lx - 0.063, 0.02 + i * 0.03, lz + 0.0);   // ladder rungs
        const sl = padd(new THREE.BoxGeometry(0.075, 0.004, 0.036), metal, lx + 0.03, 0.065, lz); sl.rotation.z = -0.78;           // slide ramp
        padd(new THREE.BoxGeometry(0.075, 0.016, 0.003), metal, lx + 0.03, 0.07, lz - 0.019).rotation.z = -0.78;
        padd(new THREE.BoxGeometry(0.075, 0.016, 0.003), metal, lx + 0.03, 0.07, lz + 0.019).rotation.z = -0.78;
        // sandbox: a big wooden box in front on the left, with sand, a castle, a bucket and a spade
        const SBX = -0.27, SBZ = 0.1;
        padd(new THREE.BoxGeometry(0.17, 0.028, 0.012), wood, SBX, 0.014, SBZ + 0.0575);          // front board
        padd(new THREE.BoxGeometry(0.17, 0.028, 0.012), wood, SBX, 0.014, SBZ - 0.0575);          // back board
        padd(new THREE.BoxGeometry(0.012, 0.028, 0.127), wood, SBX - 0.0785, 0.014, SBZ);         // left board
        padd(new THREE.BoxGeometry(0.012, 0.028, 0.127), wood, SBX + 0.0785, 0.014, SBZ);         // right board
        padd(new THREE.BoxGeometry(0.145, 0.02, 0.105), std('#f1d9a0', 1), SBX, 0.012, SBZ);      // sand
        padd(new THREE.CylinderGeometry(0.018, 0.024, 0.02, 14), std('#ecd08f', 1), SBX - 0.03, 0.032, SBZ - 0.01);   // sand castle
        padd(new THREE.CylinderGeometry(0.011, 0.014, 0.016, 12), std('#ecd08f', 1), SBX - 0.03, 0.05, SBZ - 0.01);
        padd(new THREE.ConeGeometry(0.008, 0.016, 10), std('#e2574c', 0.6), SBX - 0.03, 0.066, SBZ - 0.01);            // little flag
        padd(new THREE.CylinderGeometry(0.014, 0.01, 0.02, 14), std('#4a90d9', 0.6), SBX + 0.035, 0.032, SBZ + 0.015);   // bucket
        const spade = padd(new THREE.BoxGeometry(0.008, 0.002, 0.04), std('#e2574c', 0.6), SBX + 0.02, 0.025, SBZ + 0.035); spade.rotation.y = 0.5;
      pg.visible = false; scene.add(pg);
    }
    // ----- library -----
    {
      const add = mk(library);
      add(new THREE.CircleGeometry(0.9, 48), std('#7b5133', 0.8), 0, 0.001, -0.1, -Math.PI / 2).castShadow = false;
      add(new THREE.CircleGeometry(0.22, 40), std('#b0463c', 1), 0, 0.0016, 0.1, -Math.PI / 2).scale.set(1.4, 1, 0.7);
      add(new THREE.PlaneGeometry(1.7, 0.75), std('#6b4a3a', 1), 0, 0.375, -0.22).castShadow = false;
      const bookCols = ['#c0392b', '#2e86c1', '#27ae60', '#f39c12', '#8e44ad', '#16a085', '#d35400'];
      for (const bx of [-0.45, -0.2, 0.25, 0.5]) {                                                                              // bookshelves
        add(new THREE.BoxGeometry(0.2, 0.42, 0.06), std('#a8743f', 0.8), bx, 0.21, -0.19);
        for (let r = 0; r < 4; r++) for (let i = 0; i < 6; i++) add(new THREE.BoxGeometry(0.022, 0.07, 0.045), std(bookCols[(r * 3 + i + Math.round(bx * 10)) % bookCols.length] , 0.7), bx - 0.075 + i * 0.03, 0.06 + r * 0.1, -0.16);
      }
      add(new THREE.BoxGeometry(0.15, 0.2, 0.012), std('#f1e9dd', 0.6), 0.02, 0.35, -0.213);                                   // window
      add(new THREE.PlaneGeometry(0.12, 0.17), new THREE.MeshBasicMaterial({ color: '#5a7fb0' }), 0.02, 0.35, -0.205);
      add(new THREE.SphereGeometry(0.075, 28, 20), std('#e8743b', 1), BEAN.x, 0.047, BEAN.z).scale.set(1.25, 0.62, 1.1);                // bean bag chair
      add(new THREE.SphereGeometry(0.05, 22, 16), std('#e8743b', 1), BEAN.x, 0.075, BEAN.z - 0.05).scale.set(1.3, 0.95, 0.7);               // its slouchy back
      add(new THREE.CylinderGeometry(0.004, 0.006, 0.12, 10), std('#2b2b2b', 0.5), 0.3, 0.06, 0.08);                            // floor lamp
      add(new THREE.CylinderGeometry(0.02, 0.03, 0.03, 16, 1, true), new THREE.MeshStandardMaterial({ color: '#ffe3a8', emissive: '#ffb860', emissiveIntensity: 0.8, side: THREE.DoubleSide }), 0.3, 0.135, 0.08);
      library.visible = false; scene.add(library);
      // the book Eddie reads on the bean bag (follows him; pages flip now and then)
      bookRig = new THREE.Group();
      const bm = std('#3a6ea5', 0.7), pm = std('#fffaf0', 0.9);
      for (const sd of [-1, 1]) {
        const cov = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.05, 0.004), bm); cov.position.set(sd * 0.0185, 0, -0.003); cov.rotation.y = sd * -0.3; bookRig.add(cov);
        const pg = new THREE.Mesh(new THREE.BoxGeometry(0.033, 0.046, 0.003), pm); pg.position.set(sd * 0.0175, 0, 0.0); pg.rotation.y = sd * -0.3; bookRig.add(pg);
      }
      bookFlap = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.045, 0.0015), pm); bookFlap.geometry.translate(0.015, 0, 0); bookFlap.position.set(0, 0, 0.003); bookRig.add(bookFlap);
      bookRig.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      bookRig.visible = false; scene.add(bookRig);
    }
  }

  // ---------- Ball ----------
  let ballMesh = new THREE.Mesh(
    new THREE.SphereGeometry(BALL_R, 24, 16),
    new THREE.MeshStandardMaterial({ color: '#ff8a65', roughness: 0.4 }));
  ballMesh.castShadow = true;
  ballMesh.visible = false;
  scene.add(ballMesh);
  let ball = null;                       // {x, y, vx, vy, score}

  // ---------- Optional assets ----------
  if (served && THREE.GLTFLoader) {
    const loader = new THREE.GLTFLoader();
    // .glb.json = {"glb": base64} for hosts that don't serve .glb files
    const gltf = {
      load(url, onLoad, _, onError) {
        if (!url.endsWith('.glb.json')) return loader.load(url, onLoad, undefined, onError);
        fetch(url).then((r) => r.json()).then(({ glb }) => {
          const bytes = Uint8Array.from(atob(glb), (c) => c.charCodeAt(0));
          loader.parse(bytes.buffer, '', onLoad, onError);
        }).catch(onError);
      },
    };
    const shadows = (obj) => obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    gltf.load(ASSETS.eddie, (g) => {
      eddie.remove(placeholder);
      shadows(g.scene);
      // Body is the scan minus its foot stubs; close the bottom with a rounded cap and add
      // long brown corduroy legs like the real plush.
      const Y0 = 0.003, L = 0.065, LR = 0.013;
      g.scene.position.y = Y0 + L - 0.025;
      const bodyMat = g.scene.getObjectByName('Bean_1').material;
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16),
        bodyMat || new THREE.MeshStandardMaterial({ color: '#8cdbad', roughness: 0.6 }));
      cap.scale.set(0.046, 0.032, 0.044);
      cap.position.set(0, 0.046, -0.0095);
      cap.castShadow = true;
      g.scene.add(cap);
      const legMat = new THREE.MeshStandardMaterial({ color: '#4a3528', roughness: 0.9 });
      for (const x of [-0.022, 0.022]) {
        const total = L + 0.01;
        const leg = new THREE.Mesh(new THREE.CapsuleGeometry(LR, total - 2 * LR, 6, 12), legMat);
        leg.position.set(x, Y0 + total / 2, -0.01);
        leg.castShadow = true;
        eddie.add(leg);
        const foot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), legMat);
        foot.scale.set(0.016, 0.009, 0.024);
        foot.position.set(x, Y0 + 0.009, 0.002);
        foot.castShadow = true;
        eddie.add(foot);
      }
      eddie.add(g.scene);
      modelFace = g.scene.getObjectByName('Face');
      // tint the model's materials when Eddie gets grubby
      g.scene.traverse((o) => {
        if (o.isMesh && o.material.color && !tinted.some((t) => t.mat === o.material)) {
          tinted.push({ mat: o.material, base: o.material.color.clone() });
        }
      });
      // No Face mesh: hide the model's static face and put the drawn,
      // mood-changing face on the front of the middle bean instead.
      const bean = g.scene.getObjectByName('Bean_1');
      if (!modelFace && bean) {
        g.scene.traverse((o) => { if (/^(Eye|Glint|Smile|Cheek)/.test(o.name)) o.visible = false; });
        // measure with Eddie standing still and upright, whatever he is doing when the model loads
        // (asleep in bed, bobbing, squashing), so the face always lands on his head
        const keep = { p: eddie.position.clone(), r: eddie.rotation.clone(), s: eddie.scale.clone() };
        eddie.position.set(0, 0, 0); eddie.rotation.set(0, 0, 0); eddie.scale.set(1, 1, 1);
        eddie.updateMatrixWorld(true);
        g.scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(bean);
        eddie.position.copy(keep.p); eddie.rotation.copy(keep.r); eddie.scale.copy(keep.s);
        const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
        face.position.set(c.x, c.y + 0.012, box.max.z + 0.003);
        face.scale.setScalar(size.x / 0.12);
        faceBase.x = face.position.x; faceBase.z = face.position.z; faceBase.s = face.scale.x;
        eddie.add(face);
      }
      if (g.animations.length) {
        mixer = new THREE.AnimationMixer(g.scene);
        for (const c of g.animations) clips[c.name] = mixer.clipAction(c);
      }
    }, undefined, () => {});
    gltf.load(ASSETS.room, (g) => { scene.remove(room); g.scene.traverse((o) => {   // GLTFLoader renames spaces to _ and dedupes names
        if (/^(Plant[ _]?pot|Leaf)/i.test(o.name)) o.position.add(new THREE.Vector3(0.72, 0, 0.23));   // plant moves behind Doggy's bed (was x -0.36, z -0.25; now x 0.36, z -0.02)
      });
      shadows(g.scene); roomGlb = g.scene; roomGlb.visible = !bedroom.visible; scene.add(g.scene); }, undefined, () => {});
    gltf.load(ASSETS.ball, (g) => {
      scene.remove(ballMesh);
      shadows(g.scene);
      // model is 0.12 m with its origin at the bottom; centre it and match BALL_R
      const k = (BALL_R * 2) / 0.12;
      g.scene.scale.setScalar(k);
      g.scene.position.y = -BALL_R;
      ballMesh = new THREE.Group();
      ballMesh.add(g.scene);
      ballMesh.visible = false;
      scene.add(ballMesh);
    }, undefined, () => {});
    const tl = new THREE.TextureLoader();
    for (const m of MOODS) {
      tl.load(ASSETS.face(m), (t) => {
        t.encoding = THREE.sRGBEncoding;
        t.flipY = false;                 // glTF UV convention
        faceTextures[m] = t;
      }, undefined, () => {});
    }
  }

  // ---------- Particles (sprites) ----------
  const GLYPH = { heart: ['♥', '#ff6f91'], bubble: ['○', '#7ec8e3'], crumb: ['■', '#c9a26b'], z: ['z', '#8a9cff'] };
  const fxTex = {};
  for (const [k, [ch, color]] of Object.entries(GLYPH)) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    x.fillStyle = color;
    x.font = 'bold 52px system-ui, sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(ch, 32, 34);
    fxTex[k] = new THREE.CanvasTexture(c);
    if (served) new THREE.TextureLoader().load(ASSETS.fx(k), (t) => { fxTex[k] = t; }, undefined, () => {});
  }
  let particles = [];
  function spawn(kind, x, y, z, vx, vy) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: fxTex[kind], transparent: true, depthWrite: false }));
    const size = kind === 'crumb' ? 0.014 : 0.035;
    s.scale.set(size, size, size);
    s.position.set(x, y, z);
    scene.add(s);
    particles.push({ kind, s, vx, vy, life: 0, max: kind === 'z' ? 2.4 : 1.2 });
  }
  function updateParticles(dt) {
    for (const p of particles) {
      p.life += dt;
      if (p.kind === 'crumb') p.vy -= 0.9 * dt;
      p.s.position.x += p.vx * dt + (p.kind === 'z' ? Math.sin(p.life * 3) * 0.0008 : 0);
      p.s.position.y += p.vy * dt;
      p.s.material.opacity = 1 - p.life / p.max;
      if (p.life >= p.max) { scene.remove(p.s); p.s.material.dispose(); }
    }
    particles = particles.filter((p) => p.life < p.max);
  }

  // ---------- HUD ----------
  const fx = { hitUntil: 0, eatUntil: 0, happyUntil: 0, bathUntil: 0, wiggle: 0 };
  function updateHud() {
    for (const k of STATS) {
      statEls[k].querySelector('.fill').style.width = S[k].toFixed(1) + '%';
      statEls[k].classList.toggle('low', S[k] < 25);
    }
    ageEl.textContent = `Day ${Math.floor((Date.now() - S.born) / 86400000) + 1}`;
    const busy = performance.now() < fx.bathUntil || !!ball;
    buttons.feed.disabled = buttons.bath.disabled = S.asleep || busy;
    buttons.play.disabled = S.asleep || performance.now() < fx.bathUntil;   // stays pressable during the game: it becomes Stop
    buttons.play.textContent = ball ? 'Stop' : 'Play';
    if (buttons.roompick) buttons.roompick.textContent = 'Room: ' + ({ auto: 'Auto', living: 'Living room', dine: 'Dining room', bath: 'Bathroom', play: 'Playroom', bed: 'Bedroom', kitchen: 'Kitchen', garden: 'Garden', playground: 'Playground', library: 'Library' }[S.roomPref] || 'Auto');
    if (buttons.gamepick) buttons.gamepick.textContent = 'Game: ' + ({ random: 'Random', minecraft: 'Minecraft', run: 'Eddie Run' }[S.gamePref] || 'Random');
    if (buttons.couchpick) buttons.couchpick.textContent = 'Couch: ' + ({ auto: 'Auto (switches)', tv: 'Watch TV', computer: 'Play computer' }[S.couchPref] || 'Auto (switches)');
    if (buttons.infinite) {
      buttons.infinite.textContent = S.infinite ? '∞ Infinite play: ON' : '∞ Infinite play: OFF';
      buttons.infinite.classList.toggle('on', !!S.infinite);
    }
    buttons.sleep.disabled = busy || dayPhase() === 'night';
    buttons.sleep.textContent = S.asleep ? 'Wake' : 'Sleep';
    document.body.classList.toggle('asleep', S.asleep);
    scoreEl.hidden = !ball;
    if (ball) scoreEl.textContent = ball.score;
  }

  // ---------- Actions ----------
  const SNACKS = ['a dumpling', 'a rice ball', 'some miso soup', 'a sesame cracker', 'a slice of tofu'];
  const SNACK_EMOJI = ['🥟', '🍙', '🍜', '🍘', '🍢'];
  // the snack Eddie is eating: floats in front of him, rises to his mouth and shrinks away
  let food = null;
  function showFood(emoji) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    x.font = '100px system-ui, "Apple Color Emoji", sans-serif';
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(emoji, 64, 70);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
    scene.add(sp);
    food = { sp, t: 0, dur: 1.6 };
  }
  function updateFood(dt) {
    if (!food) return;
    food.t += dt;
    const k = Math.min(1, food.t / food.dur);
    const go = Math.min(1, k / 0.35), eat = Math.max(0, (k - 0.35) / 0.65);   // carried over, then nibbled away
    const size = 0.075 * (1 - eat) + 0.005;
    food.sp.scale.set(size, size, size);
    const m = { x: 0.0, y: 0.09 + SEAT, z: 0.1 }, t0 = { x: 0, y: TABLE_TOP + 0.04, z: 0.17 };   // from the dining table plate to his mouth
    const e = go * go * (3 - 2 * go);
    food.sp.position.set(
      t0.x + (m.x - t0.x) * e,
      t0.y + (m.y - t0.y) * e + Math.sin(go * Math.PI) * 0.03 + eat * 0.045 + Math.sin(food.t * 18) * 0.004 * eat,
      t0.z + (m.z - t0.z) * e - eat * 0.02);
    if (k >= 1) { scene.remove(food.sp); food.sp.material.map.dispose(); food.sp.material.dispose(); food = null; }
  }
  function endBall() {
    const score = ball.score;
    ball = null;
    if (score > S.best) { S.best = score; say(`New best: ${score}!`, 3000); }
    else say(`Score: ${score}  (best ${S.best})`, 3000);
    if (score >= 3) fx.happyUntil = performance.now() + 1500;
  }
  function setCouch(pref) {
    S.couchPref = pref;
    if (pref === 'computer') compGame = nextGame();
    if (pref !== 'auto') { couchAct.mode = pref; couchAct.until = Infinity; }
    else couchAct.until = 0;
    say({ auto: 'I will pick for myself.', tv: 'TV time!', computer: `Gaming time: ${GAME_NAME[compGame]}!` }[pref], 2200);
    updateHud(); save();
  }
  const tapLog = [];                                               // recent taps on Eddie: double = computer, triple = TV
  const actions = {
    feed() {
      if (S.hunger >= 99.5) { fx.wiggle = 1; return say(pick(["I'm full!", 'No thanks, too full!', 'Burp... no more!'])); }
      S.hunger = clamp(S.hunger + 25);
      S.energy = clamp(S.energy + 1);
      S.hungry = false;
      fx.eatUntil = performance.now() + 1600;
      fx.happyUntil = fx.eatUntil + 2500;   // happy for a bit after eating
      for (let i = 0; i < 12; i++) spawn('crumb', rand(-0.03, 0.03), 0.1, 0.09, rand(-0.12, 0.12), rand(0.05, 0.25));
      const i = Math.floor(Math.random() * SNACKS.length);
      showFood(SNACK_EMOJI[i]);
      say(`Nom! Eddie ate ${SNACKS[i]}.`);
    },
    play() {
      if (ball) return endBall();               // Play doubles as Stop while they are playing
      if (S.energy < SLEEPY_BELOW || dayPhase() === 'tired') { fx.wiggle = 1; return say(pick(['Too sleepy to play...', '*yawn* maybe later...', 'I want a nap, not a game.'])); }
      S.hunger = clamp(S.hunger - 4); S.clean = clamp(S.clean - 5);   // playing is tiring work
      ball = { x: rand(-0.1, 0.1), y: 0.5, vx: rand(-0.08, 0.08), vy: 0, score: 0 };
      say('Eddie, Lucky and Doggy are playing ball! Tap to join in.', 2600);
    },
    drive() { playMovie('movie', 'movie-close'); },                // Eddie and Lucky go grocery shopping: plays the grocery-run animation once
    drive3d() {                                                   // (old 3D trip, not on a button any more)
      if (S.asleep || ball) return say("Not right now!", 1600);
      if (drive.on) return;
      Object.assign(drive, { on: true, t0: performance.now(), said: 0, carX: -0.95 });
      S.roomPref = 'auto'; visit.on = false; away.on = false;
    },
    roompick() {                                                  // choose the room: auto follows what Eddie is doing
      const order = ['auto', 'living', 'dine', 'bath', 'play', 'bed', 'kitchen', 'garden', 'playground', 'library'];
      S.roomPref = order[(order.indexOf(S.roomPref || 'auto') + 1) % order.length];
      say(S.roomPref === 'auto' ? 'The room follows what I do.' : 'Moved to a new room!', 2000);
      if (S.roomPref === 'playground') playMovie('movie-play', 'movie-play-close', 12000);   // they play on it (Claude Design animation)
    },
    gamepick() {                                                  // choose which game Eddie plays: random -> Minecraft -> Eddie Run
      const order = ['random', 'minecraft', 'run'];
      S.gamePref = order[(order.indexOf(S.gamePref || 'random') + 1) % order.length];
      if (S.gamePref !== 'random') compGame = S.gamePref;
      say(S.gamePref === 'random' ? 'Any game will do!' : `${GAME_NAME[S.gamePref]} it is!`, 2200);
    },
    couchpick() {                                                // choose what Eddie does on the couch
      const order = ['auto', 'tv', 'computer'];
      setCouch(order[(order.indexOf(S.couchPref || 'auto') + 1) % order.length]);
    },
    infinite() {
      S.infinite = !S.infinite;
      if (S.infinite) { for (const k of STATS) S[k] = 100; say('Infinite play! Nothing runs down now.', 2800); }
      else say('Infinite play is off.', 2200);
    },
    bath() { fx.bathUntil = performance.now() + 2500; say('Splish splash!'); },
    sleep() {
      if (dayPhase() === 'night') return say('Zzz... it is bedtime.');
      if (!S.asleep && S.energy >= SLEEPY_BELOW && dayPhase() !== 'tired') { fx.wiggle = 1; return say(pick(["I'm not sleepy!", 'Not tired yet!', 'Too wide awake to sleep.'])); }
      S.asleep = !S.asleep;
      if (!S.asleep) wakeHungry(); say(S.asleep ? 'Goodnight, Eddie.' : 'Good morning!');
    },
  };
  for (const [name, btn] of Object.entries(buttons)) {
    btn.addEventListener('click', () => {
      if (away.k > 0.02 && ['feed', 'play', 'bath', 'sleep'].includes(name)) return say("Eddie isn't in the room right now.", 2200);
      actions[name](); updateHud(); save();
    });
  }

  // tiny auto-playing runner game shown on the laptop screen
  // what Eddie mutters about the game on his computer ("just one more block" is the Minecraft classic, so it's listed twice)
  function compLines() {
    return compGame === 'minecraft'
      ? ['Just one more block...', 'Just one more block...', 'Mining diamonds!', 'Watch out for creepers!', 'Building a bean fort...']
      : ['Just one more run...', 'Level up!', 'Jump! Jump!', 'New high score!', 'Clicky clicky...'];
  }
  function drawScreen(t) { return compGame === 'minecraft' ? drawMine(t) : drawRun(t); }

  // blocky mining scene: Eddie breaks a block every couple of seconds
  function drawMine(t) {
    const c = screenCv.getContext('2d'), W = 256, H = 160, B = 16, gy = 112;
    c.fillStyle = '#78b7ff'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#fff6b0'; c.fillRect(200, 14, 22, 22);                       // square sun
    c.fillStyle = '#ffffff';
    for (let i = 0; i < 3; i++) { const x = ((i * 100 - t * 6) % 300 + 300) % 300 - 40; c.fillRect(x, 28 + i * 16, 48, 10); c.fillRect(x + 10, 20 + i * 16, 28, 8); }
    for (let x = 0; x < W; x += B) {                                           // terrain columns
      c.fillStyle = '#5fa83c'; c.fillRect(x, gy, B, B / 2);
      c.fillStyle = '#8b5a2b'; c.fillRect(x, gy + B / 2, B, H - gy);
      c.fillStyle = '#7a4c22'; c.fillRect(x + 3, gy + 6 + (x / B % 3) * 6, 5, 5);
      c.fillStyle = '#8a8a8a'; if ((x / B) % 4 === 1) c.fillRect(x + 4, gy + 30, 8, 8);
    }
    for (const tx of [150, 224]) {                                              // blocky trees
      c.fillStyle = '#6b4423'; c.fillRect(tx, gy - 3 * B, B, 3 * B);
      c.fillStyle = '#3f8f2f'; c.fillRect(tx - B, gy - 5 * B + 4, 3 * B, 2 * B); c.fillRect(tx, gy - 6 * B + 4, B, B);
    }
    const cyc = (t % 2.4) / 2.4, bx = 96, ex = 62;                             // block he is mining
    if (cyc < 0.85) { c.fillStyle = '#8a8a8a'; c.fillRect(bx, gy - B, B, B); c.fillStyle = '#6d6d6d'; c.fillRect(bx + 3, gy - B + 3, 5, 5);
      c.strokeStyle = '#2b2b2b'; c.lineWidth = 2; c.beginPath(); for (let i = 0; i < Math.floor(cyc / 0.85 * 5); i++) { c.moveTo(bx + 2 + i * 3, gy - B + 2); c.lineTo(bx + 6 + i * 2, gy - 3); } c.stroke(); }
    else { c.fillStyle = '#8a8a8a'; c.fillRect(bx + 4, gy - 10 - Math.sin((cyc - 0.85) / 0.15 * Math.PI) * 14, 7, 7); }   // dropped item
    const swing = Math.sin(t * 12) * 0.5;                                      // blocky miner (Eddie-coloured)
    c.fillStyle = '#4b3426'; c.fillRect(ex - 8, gy - 12, 7, 12); c.fillRect(ex + 1, gy - 12, 7, 12);
    c.fillStyle = '#8fd6a4'; c.fillRect(ex - 9, gy - 34, 18, 22);
    c.save(); c.translate(ex + 9, gy - 32); c.rotate(-0.9 + swing); c.fillStyle = '#8fd6a4'; c.fillRect(0, 0, 6, 18); c.fillStyle = '#c9a26b'; c.fillRect(-2, 16, 10, 5); c.restore();
    c.fillStyle = '#a8e0b8'; c.fillRect(ex - 9, gy - 52, 18, 18);
    c.fillStyle = '#000'; c.fillRect(ex - 5, gy - 45, 3, 3); c.fillRect(ex + 2, gy - 45, 3, 3);
    c.fillStyle = 'rgba(0,0,0,0.45)'; c.fillRect(W / 2 - 60, H - 20, 120, 18);   // hotbar
    c.strokeStyle = '#ddd'; c.lineWidth = 1; for (let i = 0; i < 6; i++) c.strokeRect(W / 2 - 59 + i * 20, H - 19, 19, 16);
    c.fillStyle = '#ffffff'; c.font = 'bold 12px monospace'; c.fillText('MINECRAFT', 8, 14);
    screenTex.needsUpdate = true;
  }

  function drawRun(t) {
    const c = screenCv.getContext('2d'), W = 256, H = 160, gy = 120;
    c.fillStyle = '#9fd8ff'; c.fillRect(0, 0, W, H);
    c.fillStyle = '#ffffff';
    for (let i = 0; i < 3; i++) { const x = ((i * 110 - t * 18) % 330 + 330) % 330 - 40; c.beginPath(); c.ellipse(x, 25 + i * 14, 24, 8, 0, 0, 7); c.fill(); }
    c.fillStyle = '#7bc65a'; c.fillRect(0, gy, W, H - gy);
    c.fillStyle = '#5aa13d'; for (let x = -((t * 90) % 24); x < W; x += 24) c.fillRect(x, gy, 12, 4);
    const period = 1.6, ph = (t % period) / period;               // a rock every 1.6s, he hops over it
    const rx = W + 20 - ph * (W + 60) + 0;
    c.fillStyle = '#8a7a6a'; c.beginPath(); c.arc(rx, gy - 8, 11, Math.PI, 0); c.fill(); c.fillRect(rx - 11, gy - 8, 22, 8);
    const jumpPh = Math.max(0, 1 - Math.abs((rx - 62) / 70));        // jump as the rock nears him
    const jy = Math.sin(Math.min(1, jumpPh) * Math.PI) * 38;
    const ex = 62, ey = gy - 14 - jy;
    c.fillStyle = '#8fd6a4'; c.beginPath(); c.ellipse(ex, ey, 11, 15, 0, 0, 7); c.fill();
    c.fillStyle = '#4b3426'; c.fillRect(ex - 7, ey + 12, 5, 8 + (jy > 1 ? 0 : Math.sin(t * 20) * 2)); c.fillRect(ex + 2, ey + 12, 5, 8 + (jy > 1 ? 0 : -Math.sin(t * 20) * 2));
    c.fillStyle = '#000'; c.beginPath(); c.arc(ex - 4, ey - 3, 2, 0, 7); c.arc(ex + 4, ey - 3, 2, 0, 7); c.fill();
    c.fillStyle = '#10321f'; c.font = 'bold 13px monospace'; c.fillText('EDDIE RUN', 8, 16);
    c.textAlign = 'right'; c.fillText('SCORE ' + String(Math.floor(t * 10)).padStart(5, '0'), W - 8, 16); c.textAlign = 'left';
    screenTex.needsUpdate = true;
  }

  // ---------- Pointer: petting + ball taps ----------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let pointer = null;                    // {px, py, world, petting, travel}

  function pointerInfo(e) {
    const r = canvas.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    ndc.set(px / r.width * 2 - 1, -(py / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = eddie.visible ? raycaster.intersectObject(eddie, true)[0] : undefined;
    // world point on the plane the ball moves in, for Eddie's gaze
    const t = (BALL_Z - raycaster.ray.origin.z) / raycaster.ray.direction.z;
    const world = raycaster.ray.origin.clone().addScaledVector(raycaster.ray.direction, t);
    return { px, py, rect: r, hit, world };
  }

  canvas.addEventListener('pointerdown', (e) => {
    const info = pointerInfo(e);
    canvas.setPointerCapture(e.pointerId);
    pointer = { px: info.px, py: info.py, world: info.world, petting: false, travel: 0 };
    // tapping the garden sky sends an airplane past (at most once every 5 seconds)
    if (garden.visible && !ball && !info.hit && info.py / info.rect.height < 0.45) {
      const tn = performance.now();
      if (tn - lastSkyTap >= 5000) { if (launchPlane()) { lastSkyTap = tn; say('Look, an airplane!', 1800); } }
      else say('The planes need a rest...', 1500);
      return;
    }
    // Easy mode: during Play a tap anywhere bounces the ball, as long as it
    // wasn't just tapped (stops tap-spamming for points).
    if (ball) {
      if (now() - (ball.lastTap || 0) < 350) return;
      ball.lastTap = now();
      ball.vy = 1.25;
      ball.vx = Math.max(-0.25, Math.min(0.25, (ball.x - info.world.x) * 1.5));
      ball.score++;
      S.fun = clamp(S.fun + 4);
      if (ball.score % 3 === 0) S.energy = clamp(S.energy - 2);   // 2 energy every 3 taps
      S.hunger = clamp(S.hunger - 1.5);
      spawn('heart', ball.x, ball.y, BALL_Z, rand(-0.05, 0.05), 0.1);
      return;
    }
    if (tv.visible && !ball && raycaster.intersectObject(tv, true).length) {
      tvPaused = !tvPaused;
      return say(tvPaused ? 'TV paused.' : 'TV playing!', 1800);
    }
    if (laptop.visible && raycaster.intersectObject(laptop, true).length) {
      const tl = performance.now();                              // quick triple tap on the laptop also switches to TV
      if (tapLog.length && tl - tapLog[tapLog.length - 1] > 450) tapLog.length = 0;
      tapLog.push(tl);
      if (tapLog.length >= 3) { tapLog.length = 0; showScreen = false; return setCouch('tv'); }
      showScreen = !showScreen;
      return say(showScreen ? 'Eddie turned the screen to show you!' : 'Eddie turned it back.', 2200);
    }
    if (garden.visible && !S.asleep && !visit.on && !away.on && luckyHouse.visible && raycaster.intersectObject(luckyHouse, true).length) {   // tap Lucky's house: Eddie goes in
      startVisit('lucky', true); return;
    }
    if (doggy.visible && !S.asleep) {
      const dh = raycaster.intersectObject(doggy, true)[0];
      if (dh) {
        pointer.dogPetting = true; pointer.dogHit = dh;
        dogPetUntil = performance.now() + 1200; dogHop = Math.max(dogHop, 0.25);
        S.fun = clamp(S.fun + 2);
        spawn('heart', dh.point.x, dh.point.y + 0.02, dh.point.z + 0.02, rand(-0.04, 0.04), 0.12);
        return sayAnimal('doggy', pick(['Woof!', 'Woof woof!', 'Arf!', '*tail wags*', 'Pant pant... happy!']), 2200);
      }
    }
    if (info.hit) {
      if (S.asleep) return say('Zzz...');
      pointer.petting = true;
      fx.wiggle = 1;
      S.fun = clamp(S.fun + 2);
      spawn('heart', info.hit.point.x, info.hit.point.y + 0.02, info.hit.point.z + 0.02, rand(-0.04, 0.04), 0.12);
      say(couchK > 0.9 && !watching() && compGame === 'minecraft' ? 'Just one more block...' : pick(couchK > 0.9 && !watching() ? compLines() : (TAP_LINES[mood(performance.now())] || TAP_LINES.idle)), 2200);   // on the computer he talks about his game
      const tn = performance.now();
      if (tapLog.length && tn - tapLog[tapLog.length - 1] > 450) tapLog.length = 0;
      tapLog.push(tn);
      if (tapLog.length === 2) setCouch('computer');           // double tap: play computer
      else if (tapLog.length >= 3) { tapLog.length = 0; setCouch('tv'); }   // triple tap: watch TV
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointer) return;
    const info = pointerInfo(e);
    if (pointer.dogPetting) {
      const dh = doggy.visible ? raycaster.intersectObject(doggy, true)[0] : null;
      if (dh) {
        pointer.travel += Math.hypot(info.px - pointer.px, info.py - pointer.py);
        dogPetUntil = performance.now() + 900;
        if (pointer.travel > 30) {
          pointer.travel = 0; S.fun = clamp(S.fun + 1.5); dogHop = Math.max(dogHop, 0.2);
          spawn('heart', dh.point.x, dh.point.y + 0.02, dh.point.z + 0.02, rand(-0.04, 0.04), 0.12);
        }
      }
    }
    if (pointer.petting && info.hit) {
      pointer.travel += Math.hypot(info.px - pointer.px, info.py - pointer.py);
      if (pointer.travel > 30) {
        pointer.travel = 0;
        S.fun = clamp(S.fun + 1.5);
        fx.wiggle = 1;
        fx.happyUntil = performance.now() + 900;
        spawn('heart', info.hit.point.x, info.hit.point.y + 0.02, info.hit.point.z + 0.02, rand(-0.04, 0.04), 0.12);
      }
    }
    Object.assign(pointer, { px: info.px, py: info.py, world: info.world });
  });
  const endPointer = () => { pointer = null; };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  // ---------- Simulation ----------
  const temper = { mood: 'idle', until: 0 };
  function mood(now) {
    if (S.asleep) return 'sleeping';
    if (now < fx.eatUntil) return 'eating';
    if (dayPhase() === 'tired' || S.energy < SLEEPY_BELOW) return 'sleepy';
    if (S.hungry) return 'hungry';
    if (now < fx.happyUntil || now < fx.bathUntil) return 'happy';
    if (ball) return 'excited';
    const low = Math.min(S.hunger, S.fun, S.clean);
    if (low < 25) return 'sad';
    if (low < 40) return 'grumpy';
    const avg = (S.hunger + S.fun + S.energy + S.clean) / 4;
    if (avg > 70) return 'happy';
    // fine but not great: Eddie drifts between moods on his own
    if (now > temper.until) {
      temper.mood = pick(['idle', 'silly', 'happy']);
      temper.until = now + rand(30000, 70000);
      if (temper.mood === 'silly') say('Hehe, bean dance!', 2500);
    }
    return temper.mood;
  }

  // What Eddie says when you tap him, by mood.
  const TAP_LINES = {
    idle:    ['Hm? Oh, hi!', "Just chilling. I'm feeling okay.", 'Boop!'],
    happy:   ["I'm so happy!", 'Yay, you tapped me! Feeling great!', 'Happy bean!'],
    sad:     ["I'm feeling sad...", 'Please take care of me...', 'Sniff...'],
    sleepy:  ["I'm sleepy...", '*yawn* so tired...', 'Five more minutes...'],
    eating:  ['Mmf! Nom nom!', "I'm eating! Mmm!"],
    excited: ["I'm so excited!", "Let's go, let's go!", 'Whee!'],
    grumpy:  ["I'm grumpy. Hmph.", "Don't poke me, I'm grumpy.", 'Not now.'],
    silly:   ["I'm feeling silly!", 'Bean dance! Hehe!', 'Boing boing!'],
    hungry:  ["I'm hungry! Feed me?", 'My tummy is rumbling...', 'Snack, please?'],
  };

  function chatter() {
    if (away.on) return;
    if (S.asleep) return;
    if (dayPhase() === 'tired') return say(pick(['*yawn* so sleepy...', 'Is it bedtime?', 'My pod is heavy...']));
    if (mood(performance.now()) === 'grumpy' && Math.random() < 0.5) return say(pick(['Hmph.', "I'm grumpy.", 'Not in the mood.']));
    if (couchK > 0.9 && watching() && Math.random() < 0.6) return say(pick(['Ha! This show is funny.', 'Ooh, plot twist!', 'Just one more episode...', 'Watching my favourite show.']));
    if (couchK > 0.9 && Math.random() < 0.5) return say(pick(compLines()));
    if (S.hungry) return say(pick(['My tummy is rumbling!', 'Snack time?', "I'm hungry..."]));
    if (S.hunger < 35) return say("I'm hungry...");
    if (S.energy < SLEEPY_BELOW) return say('*yawn*');
    if (S.clean < 35) return say('I feel grubby.');
    if (S.fun < 35) return say('Play with me?');
    say(pick(["Hi! I'm Eddie!", 'Beans together, beans forever.', 'Rub my pod!', 'Edamame-zing!', 'What a nice day.']));
  }

  // ---------- Eddie pops over to say hi to Doggy at random times ----------
  const visit = { on: false, t0: 0, said: 0, next: performance.now() + (/[?&]fast\b/.test(location.search) ? 3500 : rand(40000, 100000)), k: 0, lastK: 0, who: 'doggy' };   // ?fast = test mode: first visit after 3.5 s
  const DOG_HI = ['Woof!', 'Arf arf!', '*tail wags*', 'Woof woof!'];
  function startVisit(who, enter = false) {
    visit.on = true; visit.t0 = performance.now(); visit.said = 0; visit.who = who; visit.enter = enter;   // enter: he goes right inside Lucky's house
    if (enter) say(pick(['Can I come in, Lucky?', "I'm coming in, Lucky!"]), 2500);
    else if (who === 'lucky') say(pick(["I'm going to see Lucky!", "Off to Lucky's house!"]), 2500);
  }
  const VISIT_END = () => visit.who === 'lucky' ? (visit.enter ? 8.4 : 6.6) : 4;        // when he starts walking back
  // visits to Doggy / Lucky and walks out only make sense in the living room (the other rooms have no Doggy bed or Lucky's house)
  const movieTimers = {};
  function playMovie(id, closeId, ms = 16000) {                       // full-screen Claude Design animation, plays once then closes
    const m = document.getElementById(id); if (!m) return;
    m.hidden = false;
    const close = () => { m.hidden = true; clearTimeout(movieTimers[id]); };
    document.getElementById(closeId).onclick = close; m.onclick = (e) => { if (e.target === m) close(); };
    clearTimeout(movieTimers[id]); movieTimers[id] = setTimeout(close, ms);
  }
  const inLivingView = () => !S.roomPref || S.roomPref === 'auto' || S.roomPref === 'living';
  function visitStep(now) {
    const inView = inLivingView() || (visit.enter && visit.who === 'lucky' && S.roomPref === 'garden');   // the tapped-house visit works in the garden too
    if (!inView && (visit.on || visit.k > 0)) { visit.on = false; visit.k = 0; visit.lastK = 0; visit.next = now + rand(40000, 100000); }   // changed rooms mid-walk: no more talking to an empty spot
    const free = !S.asleep && !ball && now > fx.eatUntil && now > fx.bathUntil && dayPhase() === 'day' && !away.on && inView;
    if (!visit.on) {
      if (now > visit.next) {
        if (free && Math.abs(fx.wiggle) < 0.5) startVisit('doggy');
        else visit.next = now + 10000;
      }
    } else {
      const el = (now - visit.t0) / 1000;
      if (!free || el > VISIT_END() + 1.4) { visit.on = false; visit.next = now + rand(40000, 100000); }
      else if (visit.who === 'lucky') {
        if (visit.enter) {
          if (el > 3 && visit.said === 0) { visit.said = 1; sayAnimal('lucky', 'Squeak! Come in, Eddie!', 2000); luckyHop = Math.max(luckyHop, 1); }
          else if (el > 4.4 && visit.said === 1) { visit.said = 2; say(pick(['Eddie is inside Lucky\'s house!', 'Tea time with Lucky!', '*giggles from inside*']), 2200); }
          else if (el > VISIT_END() - 1.2 && visit.said === 2) { visit.said = 3; say(pick(['Thanks for having me, Lucky!', 'That was cozy!']), 2000); }
        }
        else if (el > 1.8 && visit.said === 0) { visit.said = 1; say(pick(['Hi, Lucky!', 'Knock knock! Hi Lucky!', 'Lucky! I came to see you!']), 2200); luckyHop = Math.max(luckyHop, 1); }
        else if (el > 3.6 && visit.said === 1) { visit.said = 2; sayAnimal('lucky', pick(['Squeak! Hi Eddie!', '*wiggles ears*', 'Yay, a visitor!']), 1800); luckyHop = Math.max(luckyHop, 1); }
        else if (el > VISIT_END() - 1 && visit.said === 2) { visit.said = 3; say(pick(['Bye, Lucky! See you soon!', 'See you later, Lucky!']), 2000); }
      }
      else if (el > 1.5 && visit.said === 0) { visit.said = 1; say(pick(['Hi, Doggy!', 'Hello, Doggy! Good boy!', 'Hey buddy!']), 2200); dogHop = Math.max(dogHop, 1); dogPetUntil = now + 2000; }
      else if (el > 2.8 && visit.said === 1) { visit.said = 2; sayAnimal('doggy', pick(DOG_HI), 1500); }
    }
    const el = (now - visit.t0) / 1000, ease = (x) => x * x * (3 - 2 * x);
    const target = !visit.on ? 0 : el < 1.4 ? ease(el / 1.4) : el < VISIT_END() ? 1 : 1 - ease(Math.min(1, (el - VISIT_END()) / 1.4));
    visit.lastK = visit.k;
    visit.k += (target - visit.k) * 0.5;
  }

  // ---------- Eddie leaves the room at random times and comes back later ----------
  const away = { on: false, t0: 0, dur: 0, next: performance.now() + (/[?&]fast\b/.test(location.search) ? 12000 : 60000), k: 0, lastK: 0, said: false, lucky: false };
  const AWAY_X = 0.95;                                            // far enough to be out of frame
  function startAway() {
    away.lucky = /[?&]lucky\b/.test(location.search) || Math.random() < 0.4;                       // sometimes he goes to see Lucky: he walks to Lucky's house (you see him go)
    if (away.lucky) { away.on = false; away.next = performance.now() + rand(60000, 150000); startVisit('lucky'); return; }
    away.on = true; away.t0 = performance.now(); away.dur = rand(8, 20); away.said = false;
    say(away.lucky ? "I'm going to see Lucky!" : pick(['Bye! Back soon!', "I'm going for a walk!", 'Be right back!']), 2500);
  }
  function awayFree() { const now = performance.now(); return !S.asleep && !ball && now > fx.eatUntil && now > fx.bathUntil && dayPhase() === 'day' && !visit.on && inLivingView(); }
  function awayStep(now) {
    if (!inLivingView() && (away.on || away.k > 0)) { away.on = false; away.k = 0; away.lastK = 0; away.next = now + 60000; }
    const free = !S.asleep && !ball && now > fx.eatUntil && now > fx.bathUntil && dayPhase() === 'day' && !visit.on && inLivingView();
    if (!away.on) {
      if (now > away.next) {
        if (free) startAway();
        else away.next = now + 10000;
      }
    } else {
      const el = (now - away.t0) / 1000;
      if (S.asleep || dayPhase() !== 'day' || !inLivingView()) { away.on = false; away.k = 0; away.next = now + 60000; }   // bedtime: he's home
      else if (el > away.dur + 4) { away.on = false; away.next = now + 60000; }
      else if (el > away.dur + 2 && !away.said) { away.said = true; say(away.lucky ? pick(['Lucky says hi!', 'I saw Lucky! I\'m back!', 'Lucky and I had fun!']) : pick(["I'm back!", 'That was a nice walk!', 'Hi, I missed you!']), 2200); }
    }
    const el = (now - away.t0) / 1000, ease = (x) => x * x * (3 - 2 * x);
    away.lastK = away.k;
    away.k = !away.on ? 0 : el < 2 ? ease(el / 2) : el < away.dur + 2 ? 1 : 1 - ease(Math.min(1, (el - away.dur - 2) / 2));
  }

  function step(dt, now) {
    visitStep(now);
    awayStep(now);
    const phase = dayPhase();
    if (phase !== lastPhase) {
      if (phase === 'night' && !S.asleep) { S.asleep = true; ball = null; say('Goodnight, Eddie.', 3000); }
      else if (phase !== 'night' && lastPhase === 'night' && S.asleep) { S.asleep = false; say('Good morning!', 3000); wakeHungry(); }
      lastPhase = phase;
      updateHud(); save();
    }
    decay(dt, false);
    if (!S.asleep && S.energy <= 0) { S.asleep = true; ball = null; say('Eddie ran out of energy and fell asleep...', 3500); updateHud(); save(); }
    tubK += ((now < fx.bathUntil ? 1 : 0) - tubK) * Math.min(1, dt * 9);
    tub.visible = tubK > 0.02;
    tub.scale.set(0.6 + 0.4 * tubK, Math.max(0.001, tubK), 0.6 + 0.4 * tubK);
    water.position.y = 0.058 + Math.sin(now / 150) * 0.002;
    if (now < fx.bathUntil) {
      S.clean = clamp(S.clean + 40 * dt);
      if (Math.random() < dt * 14) spawn('bubble', rand(-0.09, 0.09), rand(0.07, 0.12), rand(-0.05, 0.1), rand(-0.02, 0.02), rand(0.04, 0.09));
    }
    if (S.asleep && Math.random() < dt * 0.8) spawn('z', -0.09, 0.16, 0.05, -0.01, 0.05);
    fx.wiggle = Math.max(0, fx.wiggle - dt * 2.5);

    if (ball) {
      ball.vy -= 1.2 * dt;
      ball.x += ball.vx * dt;
      ball.y += ball.vy * dt;
      if (Math.abs(ball.x) > 0.4) { ball.x = Math.sign(ball.x) * 0.4; ball.vx *= -1; }
      if (ball.y > 0.62) { ball.y = 0.62; ball.vy = -Math.abs(ball.vy) * 0.5; }
      // Eddie and Lucky keep the ball going themselves, taking turns; after a
      // while they tire and let it drop. Taps still work on top of this.
      const nowMs = performance.now();
      if (ball.hits === undefined) { ball.hits = 0; ball.nextHit = nowMs + 300; }
      // after 15 hits the round ends as soon as the ball comes back down
      if (!S.infinite && ball.hits >= 15 && ball.vy < 0 && ball.y < 0.16) { ball.y = BALL_R; ball.vy = 0; }
      if ((S.infinite || ball.hits < 15) && ball.vy < 0 && ball.y < 0.16 && nowMs > ball.nextHit && nowMs - (ball.lastTap || 0) > 350) {
        const P = [{ n: 'eddie', x: 0.0 }, { n: 'lucky', x: -0.2 }, { n: 'doggy', x: 0.2 }];
        const who = ball.hits % 3, next = P[(who + 1) % 3];
        ball.vy = 1.25;
        ball.vx = Math.max(-0.3, Math.min(0.3, (next.x - ball.x) / 2.1));
        ball.hits++; ball.score++; ball.by = P[who].n;
        ball.nextHit = nowMs + 500;
        if (ball.by === 'eddie') fx.hitUntil = nowMs + 450;
        S.fun = clamp(S.fun + 4); if (ball.score % 3 === 0) S.energy = clamp(S.energy - 2); S.hunger = clamp(S.hunger - 1.5);
        spawn('heart', ball.x, ball.y, BALL_Z, rand(-0.05, 0.05), 0.1);
      }
      // bounce on the floor, losing a bit of height each time;
      // the round ends once the ball has almost stopped bouncing
      if (ball.y <= BALL_R && ball.vy < 0) {
        ball.y = BALL_R;
        ball.vy = -ball.vy * 0.7;
        ball.vx *= 0.8;
      }
      if (ball && ball.y <= BALL_R + 0.001 && ball.vy < 0.35) {
        endBall();
      }
    }
    if (!S.asleep && now > nextHungry) { nextHungry = now + rand(240000, 600000); getHungry(); }
    if (now > nextChatter) chatter();
    updateParticles(dt);
    updateFood(dt);
  }

  // ---------- Face drawing (placeholder expressions) ----------
  function drawFace(m, t) {
    const c = fctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, 256, 256);
    c.setTransform(2, 0, 0, 2, 128, 128);
    let lx = 0, ly = 0;
    const target = ball ? { x: ball.x, y: ball.y } : (pointer && pointer.world);
    if (target && m !== 'sleeping') {
      const dx = target.x, dy = target.y - 0.11, d = Math.hypot(dx, dy) || 1;
      lx = dx / d * 3; ly = -dy / d * 3;
    }
    if (!target && readK > 0.5) { lx = 0; ly = 3.6; }   // reading: eyes down on the book
    if (!target && couchK > 0.9 && watching()) { lx = -4.5; ly = -0.5; }   // eyes on the TV
    const ex = 23, ey = -8, my = 16;
    c.lineWidth = 4;
    c.lineCap = 'round';
    c.strokeStyle = c.fillStyle = '#2b2b2b';
    c.fillStyle = 'rgba(255,120,140,0.45)';
    for (const s of [-1, 1]) { c.beginPath(); c.ellipse(s * 40, 10, 11, 6, 0, 0, Math.PI * 2); c.fill(); }
    c.fillStyle = '#2b2b2b';
    const arc = (x, y, r, a0, a1) => { c.beginPath(); c.arc(x, y, r, a0, a1); c.stroke(); };
    const line = (x0, y0, x1, y1) => { c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke(); };

    if (m === 'sleeping') {
      for (const s of [-1, 1]) arc(s * ex, ey - 2, 8, Math.PI * 0.15, Math.PI * 0.85);   // closed, curved eyes
    } else if (m === 'sleepy') {
      for (const s of [-1, 1]) { line(s * ex - 8, ey, s * ex + 8, ey); c.beginPath(); c.arc(s * ex, ey, 6, 0, Math.PI); c.fill(); }
    } else if (t % 4 < 0.12) {
      for (const s of [-1, 1]) line(s * ex - 7, ey, s * ex + 7, ey);
    } else {
      for (const s of [-1, 1]) { c.beginPath(); c.fillStyle = '#000'; c.arc(s * ex + lx, ey + ly, 8, 0, Math.PI * 2); c.fill(); }
      c.fillStyle = '#fff';
      for (const s of [-1, 1]) { c.beginPath(); c.arc(s * ex + lx + 2.6, ey + ly - 2.6, 2.4, 0, Math.PI * 2); c.fill(); }
      c.fillStyle = '#2b2b2b';
    }

    if (m === 'eating') { c.beginPath(); c.ellipse(0, my + 2, 9, 4 + Math.abs(Math.sin(t * 14)) * 7, 0, 0, Math.PI * 2); c.fill(); }
    else if (m === 'happy') { c.beginPath(); c.arc(0, my - 2, 11, 0, Math.PI); c.closePath(); c.fill(); }
    else if (m === 'excited') { c.beginPath(); c.arc(0, my - 4, 14, 0, Math.PI); c.closePath(); c.fill(); }
    else if (m === 'hungry') { c.beginPath(); c.ellipse(0, my + 2, 8, 5 + Math.abs(Math.sin(t * 3)) * 3, 0, 0, Math.PI * 2); c.fill(); }
    else if (m === 'grumpy') line(-9, my + 4, 9, my + 4);
    else if (m === 'silly') {
      c.beginPath(); c.arc(0, my - 2, 11, 0, Math.PI); c.closePath(); c.fill();
    }
    else if (m === 'sad') arc(0, my + 10, 9, Math.PI * 1.2, Math.PI * 1.8);
    else if (m === 'sleepy') { c.beginPath(); c.arc(0, my + 2, 4, 0, Math.PI * 2); c.fill(); }
    else arc(0, my - 4, 9, Math.PI * 0.2, Math.PI * 0.8);
    faceTex.needsUpdate = true;
  }

  // ---------- Rendering ----------
  let lastMood = '';
  function render(m, t, dt) {
    const sleeping = m === 'sleeping';
    const bob = sleeping ? Math.sin(t * 1.2) * 0.003 : Math.sin(t * 3) * 0.004;
    const hop = (m === 'happy' && performance.now() < fx.happyUntil) ? Math.abs(Math.sin(t * 9)) * 0.03 : 0;
    const exc = (m === 'excited' ? Math.abs(Math.sin(t * 7)) * 0.01 : 0) + (performance.now() < fx.hitUntil ? Math.abs(Math.sin((fx.hitUntil - performance.now()) / 450 * Math.PI)) * 0.035 : 0);
    // Lucky hops in for the ball game, watches the ball, cheers on every tap
    luckyK += ((ball ? 1 : 0) - luckyK) * Math.min(1, dt * 4);
    const atHouse = !ball && visit.who === 'lucky' && visit.k > 0.05 && luckyK < 0.03;     // Lucky pops out of his house to greet Eddie
    lucky.visible = luckyK > 0.03 || atHouse;
    if (lucky.visible) {
      if (ball && ball.score !== luckyScore) { luckyScore = ball.score; if (ball.by === 'lucky') { luckyHop = 1; if (Math.random() < 0.5) sayAnimal('lucky', pick(['Squeak!', 'Yay!', 'Got it!', 'Boing!']), 1200); } }
      luckyHop = Math.max(0, luckyHop - dt * 2.2);
      const arrive = 1 - luckyK;
      lucky.position.x = -0.22 - arrive * 0.2;
      lucky.position.y = 0.003 + Math.abs(Math.sin(luckyHop * Math.PI)) * 0.045 + (ball ? Math.abs(Math.sin(t * 5)) * 0.004 * arrive * 8 : 0);
      lucky.scale.setScalar(0.4 + 0.6 * luckyK);
      if (atHouse) {
        const out = Math.min(1, visit.k * 1.5);
        lucky.position.set(LUCKY_HOUSE.x, 0.003 + Math.abs(Math.sin(luckyHop * Math.PI)) * 0.045, LUCKY_HOUSE.z + 0.06 + out * 0.07);
        lucky.scale.setScalar(0.4 + 0.6 * out);
        lucky.rotation.y = 0.9;                                  // looks at Eddie
      } else { lucky.position.z = 0.07; lucky.rotation.y = 0.35; }
      if (ball) {
        luckyRig.head.rotation.y = Math.max(-0.5, Math.min(0.5, (ball.x + 0.22) * 1.5));
        luckyRig.head.rotation.x = -Math.max(0, Math.min(0.35, (ball.y - 0.2) * 0.8));
      }
      for (const e of luckyRig.ears) e.rotation.z = e.userData.base + e.userData.sd * Math.sin(luckyHop * 12) * 0.35 * luckyHop;
      luckyRig.arms[0].rotation.z = -0.25 - luckyHop * 1.2;
      luckyRig.arms[1].rotation.z = 0.25 + luckyHop * 1.2;
    }
    dogK += ((ball ? 1 : 0) - dogK) * Math.min(1, dt * 4);
    doggy.visible = true;                                        // always around: napping on his bed, or out playing
    {
      if (ball && ball.score !== dogScore) { dogScore = ball.score; if (ball.by === 'doggy') { dogHop = 1; if (Math.random() < 0.5) sayAnimal('doggy', pick(['Woof!', 'Arf!', 'Woof woof!']), 1200); } }
      dogHop = Math.max(0, dogHop - dt * 2.2);
      const nap = 1 - dogK;
      doggy.position.x = 0.2 + nap * (DOG_BED.x - 0.2);
      doggy.position.z = 0.08 + nap * (DOG_BED.z - 0.08);
      doggy.position.y = 0.003 + nap * 0.016 + Math.abs(Math.sin(dogHop * Math.PI)) * 0.04 + nap * Math.sin(t * 1.6) * 0.0008;
      doggy.rotation.y = -0.4 - nap * 0.45;
      doggy.scale.setScalar(1);
      const tnow = performance.now();
      if (tnow > dogChew.next) { dogChew.until = tnow + 7000; dogChew.next = tnow + 7000 + rand(45000, 90000); }   // he only gnaws his bone now and then
      const chew = nap > 0.5 && !ball && tnow > dogPetUntil && tnow < dogChew.until;   // gnawing his bone
      dogRig.bone.visible = nap > 0.5 && tnow < dogChew.until + 600;   // bone only shows while he's chewing
      if (!ball) {
        dogRig.head.rotation.y *= 0.9;
        dogRig.head.rotation.x = 0.12 * nap + Math.sin(t * 1.6) * 0.02 * nap + (chew ? 0.22 + Math.sin(t * 10) * 0.05 : 0);
      }
      dogRig.bone.rotation.z = chew ? Math.sin(t * 10 + 1) * 0.12 : 0;
      dogRig.bone.position.y = 0.04 + (chew ? Math.abs(Math.sin(t * 10)) * 0.003 : 0);
      dogRig.tongue.visible = dogRig.tline.visible = !chew;
      dogRig.smile.visible = dogRig.mline.visible = !chew;      // mouth is tucked behind the bone while he gnaws
      if (ball) {
        dogRig.head.rotation.y = Math.max(-0.5, Math.min(0.5, (ball.x - 0.2) * 1.2)) + 0.4;
        dogRig.head.rotation.x = -Math.max(0, Math.min(0.3, (ball.y - 0.2) * 0.7));
      }
      // tongue pants all the time while playing and wags harder on his turn
      const pant = 0.35 + dogHop + (performance.now() < dogPetUntil ? 1.2 : 0);
      const wag = Math.sin(t * 11) * 0.0035 * pant;
      dogRig.tongue.position.x = wag; dogRig.tline.position.x = wag;
      dogRig.tongue.scale.y = 0.0085 * (1 + 0.22 * Math.sin(t * 14) * pant);
      dogRig.tongue.position.y = -0.0385 - (dogRig.tongue.scale.y - 0.0085);
      for (const e of dogRig.ears) e.rotation.z = e.userData.base + e.userData.sd * Math.sin(dogHop * 14) * 0.3 * dogHop;
    }
    lieK += ((S.asleep ? 1 : 0) - lieK) * Math.min(1, dt * 5);
    bed.visible = lieK > 0.02;
    bed.scale.set(1, Math.max(0.01, Math.min(1, lieK * 1.5)), 1);
    const lie = lieK * lieK * (3 - 2 * lieK);
    let inBedroom = lieK > 0.15;                       // swap the living room for the bedroom while he sleeps
    let bathing = !inBedroom && fx.bathUntil > 0 && performance.now() < fx.bathUntil + 600;   // bathroom while in the tub
    let dine = !inBedroom && !bathing && fx.eatUntil > 0 && performance.now() < fx.eatUntil + 600;   // dining room while eating (+ a beat so it doesn't flicker)
    let playing = !!ball && !inBedroom && !dine && !bathing;          // playroom during the ball game
    let extra = null;                                                     // kitchen / garden / library (picker only)
    if (S.roomPref && S.roomPref !== 'auto' && !S.asleep && lieK < 0.15 && !playing && !dine && !bathing) {   // the player picked a room in Settings (but Play / Feed / Bath always go to their own room)
      inBedroom = S.roomPref === 'bed'; bathing = S.roomPref === 'bath'; dine = S.roomPref === 'dine'; playing = S.roomPref === 'play';
      if (['kitchen', 'garden', 'library', 'playground'].includes(S.roomPref)) extra = S.roomPref;
    }
    let driveScene = null;
    if (drive.on) {                                                       // the supermarket trip takes over the whole scene
      const el = (performance.now() - drive.t0) / 1000;
      if (S.asleep || el > 19) { drive.on = false; say('Home sweet home!', 2200); }
      else {
        inBedroom = bathing = dine = playing = false;
        driveScene = el < 6.5 || el > 12.5 ? 'road' : 'shop'; extra = driveScene;
        drive.carX = el < 6.5 ? -0.95 + 0.85 * Math.min(1, el / 5) * (2 - Math.min(1, el / 5)) : el < 13.2 ? -0.1 : -0.1 + Math.pow((el - 13.2) / 5.8, 2) * 1.1;
        if (drive.said < 1 && el > 0.1) { drive.said = 1; say('Off to the supermarket! Beep beep!', 2400); }
        else if (drive.said < 2 && el > 6.7) { drive.said = 2; say("Shopping time! Let's get snacks.", 2600); }
        else if (drive.said < 3 && el > 9.6) { drive.said = 3; sayAnimal('lucky', pick(['I want carrots!', 'Carrots, please!']), 2200); }
        else if (drive.said < 4 && el > 12.7) { drive.said = 4; say('Got everything! Home we go.', 2400); }
      }
    }
    if (!extra && !inBedroom && !bathing && !dine && !playing && visit.who === 'lucky' && (visit.on || visit.k > 0.02)) extra = 'garden';   // going to see Lucky: out to the garden where his house is
    bedroom.visible = inBedroom;
    bedLight.intensity = inBedroom ? 0.5 * Math.max(lieK, 0.6) : 0;
    bathroom.visible = bathing;
    dining.visible = dine;
    pg.visible = extra === 'playground'; kitchen.visible = extra === 'kitchen'; garden.visible = extra === 'garden'; library.visible = extra === 'library'; road.visible = extra === 'road'; shop.visible = extra === 'shop';
    const roomNow = extra || (inBedroom ? 'bed' : bathing ? 'bath' : dine ? 'dine' : playing ? 'play' : 'living');
    if (roomNow !== lastRoom) {                                          // Eddie comments when the scene changes rooms
      lastRoom = roomNow;
      if (roomNow === 'garden' || roomNow === 'living') sayAnimal('doggy', pick(['Woof!', 'Woof woof!', 'Arf arf!']), 1800);   // Doggy barks when you arrive in the garden or living room
      if (speechEl.hidden) say({ bed: 'Off to the bedroom... zzz', bath: 'To the bathroom!', dine: 'To the dining room!', play: 'To the playroom!', living: 'Back in the living room.', kitchen: 'To the kitchen!', garden: 'Out in the garden!', library: 'To the library.', playground: 'To the playground!', road: '', shop: '' }[roomNow], 2200);
    }
    if (garden.visible && gardenPlanes.length) {                           // airplanes fly past at random times, only in the garden
      const nw = performance.now();
      if (nw > nextPlane) {
        launchPlane();
        nextPlane = nw + rand(6000, 25000);
      }
      for (const q of gardenPlanes) {
        if (!q.on) { q.obj.visible = false; continue; }
        const u = (nw - q.t0) / q.dur;
        if (u >= 1) { q.on = false; q.obj.visible = false; continue; }
        q.obj.visible = true;
        q.obj.position.set((u * 1.5 - 0.75) * q.dir, q.y + Math.sin(u * 12.566) * 0.012, -0.27);
        q.obj.rotation.y = q.dir > 0 ? 0 : Math.PI;                    // nose points the way it flies
        q.obj.rotation.z = Math.cos(u * 12.566) * 0.05 * q.dir;
      }
    }
    if (gardenSwing && pg.visible) gardenSwing.rotation.z = Math.sin(performance.now() / 1000 * 2.1) * 0.35;   // the swing sways gently
    // place the animals' bubbles next to whoever is talking (hidden when that animal isn't on screen)
    for (const [who, b] of Object.entries(bubbles)) {
      const a = who === 'lucky' ? lucky : doggy;
      if (b.el.hidden) continue;
      if (performance.now() > b.until || !a.visible) { b.el.hidden = true; continue; }
      const v = new THREE.Vector3(a.position.x + 0.07, a.position.y + 0.12, a.position.z).project(camera);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const bw = b.el.offsetWidth, bh = b.el.offsetHeight;
      const x = Math.max(4, Math.min(w - bw - 4, (v.x * 0.5 + 0.5) * w)), y = Math.max(4, (-v.y * 0.5 + 0.5) * h - bh - 8);
      b.el.style.transform = `translate(${x}px, ${y}px)`;
    }
    playroom.visible = playing;
    room.visible = !inBedroom && !dine && !bathing && !playing && !extra;
    dogBed.visible = room.visible; doggy.visible = room.visible || playing || extra === 'garden';               // dog + bed live in the living room; in the garden he rests by his dog house
    if (extra === 'garden') { doggy.position.set(DOG_HOUSE_X, 0.003, 0.07); doggy.rotation.y = 0; doggy.scale.setScalar(0.78); }   // tucked into his dog house, head peeking out of the door
    if (roomGlb) roomGlb.visible = room.visible;
    sitK += ((dine ? 1 : 0) - sitK) * Math.min(1, dt * 10);
    const idleNow = !extra && !inBedroom && !dine && !bathing && !ball && !S.asleep && !visit.on && !away.on;   // doing nothing: sit on the couch
    couchK += ((idleNow ? 1 : 0) - couchK) * Math.min(1, dt * 8);
    couch.visible = !extra && !inBedroom && !dine && !bathing && !playing && couchK > 0.02;
    if (sideTable) sideTable.visible = !dine && !couch.visible && !playing && !extra;   // no side table while he sits idle on the couch
    if (couchK > 0.9 && performance.now() > couchAct.until) {              // switch between laptop and TV
      const before = couchAct.mode;
      couchAct.mode = pick(['computer', 'tv']);                  // no choice made: random each time
      if (couchAct.mode === 'computer' && before !== 'computer') compGame = nextGame();
      couchAct.until = performance.now() + rand(20000, 40000);
      if (couchAct.mode !== before) say(watching() ? 'Ooh, my show is on!' : `Playing ${GAME_NAME[compGame]}!`, 2500);
    }
    luckyHouse.visible = extra === 'garden';   // Lucky's house is outside, in the garden
    tv.visible = !extra && !inBedroom && !dine && !bathing && !playing && !(couchK > 0.5 && !watching());   // TV is gone while he plays the computer
    const tvOn = tv.visible && couchK > 0.9 && watching();
    if (tvOn) {
      if (tvVideo.paused && !tvPaused) tvVideo.play().catch(() => {});
      if (!tvVideo.paused && tvPaused) tvVideo.pause();
      if (!tvScreenMat.map) { tvScreenMat.map = tvTex; tvScreenMat.needsUpdate = true; }
    } else {
      if (!tvVideo.paused) tvVideo.pause();
      if (tvScreenMat.map) { tvScreenMat.map = null; tvScreenMat.needsUpdate = true; }
    }
    if (!tvOn) tvScreenMat.color.set('#111418'); else if (tvVideo.readyState >= 2) tvScreenMat.color.set('#ffffff'); else tvScreenMat.color.set('#444a55');
    if (false) tvScreenMat.color.set(tvOn ? `hsl(${Math.floor(t * 40) % 360}, 70%, ${45 + Math.sin(t * 9) * 10}%)` : '#111418');
    tvPauseIcon.visible = tvOn && tvPaused;
    tvGlow.intensity = tvOn ? 0.5 + Math.sin(t * 11) * 0.2 : 0;
    laptop.visible = couch.visible && couchK > 0.9 && !watching();
    if (!laptop.visible) showScreen = false;
    laptopTurn += ((showScreen ? 1 : 0) - laptopTurn) * Math.min(1, dt * 7);
    laptop.rotation.y = Math.PI * laptopTurn;
    if (laptopTurn > 0.02) drawScreen(t);
    screenGlow.intensity = laptop.visible ? 0.5 + Math.sin(t * 13) * 0.2 + Math.sin(t * 5.3) * 0.15 : 0;
    eddie.position.y = bob + hop + exc + lie * (BED_TOP + 0.003 + 0.05) + sitK * SEAT + couchK * COUCH;
    eddie.position.x = lie * 0.1 + visit.k * (visit.who === 'lucky' ? 0.08 : 0.12) + away.k * AWAY_X;                      // walks over to Doggy's bed and back
    eddie.position.z = visit.k * 0.1;
    readK += (((extra === 'library') ? 1 : 0) - readK) * Math.min(1, dt * 6);   // sits on the bean bag in the library
    eddie.position.x += readK * BEAN.x; eddie.position.z += readK * (BEAN.z + 0.03); eddie.position.y += readK * 0.082;
    eddie.position.y += Math.abs(Math.sin(t * 14)) * 0.012 * Math.min(1, Math.abs(visit.k - visit.lastK) * 25 + Math.abs(away.k - away.lastK) * 40);
    eddie.visible = away.k < 0.995;                                      // out of the room   // little hops while walking
    // lying on his side the face turns with his head (like the plush); centre it on the body and
    // shrink it a little so it stays inside his rounded side
    if (modelFace === null && faceBase.s !== 1 || faceBase.s !== 1) { face.position.x = faceBase.x * (1 - lie); const ay = Math.abs(eddie.rotation.y); face.scale.setScalar(faceBase.s * (1 - 0.2 * lie - 0.25 * Math.min(ay, 0.45)));
      // small turns (watching TV): re-centre the face on his body; big turns (walking sideways): let it ride round the front and pull it in toward the body so it doesn't hover beside it
      face.position.x -= eddie.rotation.y * 0.075 * Math.max(0, Math.min(1, 1 - (ay - 0.4) / 0.2));
      face.position.z = faceBase.z * (1 - 0.3 * Math.max(0, Math.min(1, (ay - 0.4) / 0.4))); }   // cancel the sideways swing when he turns toward the TV
    eddie.rotation.z = lie * Math.PI / 2 + Math.sin(t * 22) * 0.012 * couchK + Math.sin(t * 28) * 0.07 * fx.wiggle + (m === 'silly' ? Math.sin(t * 6) * 0.12 : 0);
    const lookY = away.k > 0.02 ? (away.on && (performance.now() - away.t0) / 1000 < away.dur + 2 ? 0.34 : -0.34) : visit.k > 0.15 ? 0.34 * Math.min(1, visit.k * 2) : couchK > 0.9 && watching() ? -0.4 : 0;                 // turns toward the TV
    eddie.rotation.y = ball ? Math.max(-0.5, Math.min(0.5, ball.x * 1.5)) : eddie.rotation.y + (lookY - eddie.rotation.y) * Math.min(1, dt * 4);
    const sq = Math.sin(t * 3) * 0.015;
    // sitting pose on the couch: leans back, a little squashed, sunk into the cushion
    eddie.rotation.x = -0.28 * couchK - 0.14 * readK;
    const sitSq = 0.12 * couchK + 0.04 * readK;
    eddie.scale.set(1 + sq + sitSq * 0.5, 1 - sq - sitSq, 1 + sq + sitSq * 0.5);
    {                                                                    // goes inside Lucky's house: slides to the door and shrinks away, then comes back out
      const ve = visit.on && visit.enter && visit.who === 'lucky' ? (performance.now() - visit.t0) / 1000 : -1;
      enterK += (((ve > 1.6 && ve < VISIT_END() - 1.4) ? 1 : 0) - enterK) * Math.min(1, dt * 5);
      eddie.scale.multiplyScalar(Math.max(0.001, 1 - enterK));
      eddie.position.x += enterK * (LUCKY_HOUSE.x - (lie * 0.1 + visit.k * -0.16));
      eddie.visible = eddie.visible && enterK < 0.95;
    }
    eddie.position.y -= 0.012 * couchK;
    if (bookRig) {                                                       // book held in his lap while reading
      bookRig.visible = readK > 0.8;
      bookRig.position.set(eddie.position.x, eddie.position.y + 0.05, eddie.position.z + 0.062);
      bookRig.rotation.set(-0.95, 0, 0);
      const fp = (t % 4) / 4;                                           // a page turn every 4 s
      bookFlap.rotation.y = fp < 0.25 ? -Math.PI * 0.9 * (fp / 0.25) : 0;
    }
    if (extra === 'playground' && !driveScene) { lucky.visible = true; lucky.position.set(-0.27, 0.02 + Math.abs(Math.sin(t * 4)) * 0.008, 0.1); lucky.scale.setScalar(0.85); lucky.rotation.y = 0.35; }   // Lucky plays in the sandbox (sand surface y 0.022)
    if (driveScene) {                                                     // Eddie and Lucky ride in the car / shop together
      eddie.visible = true; lucky.visible = true; lucky.rotation.y = driveScene === 'road' ? 0 : 0.35;
      if (driveScene === 'road') {
        const cx = drive.carX; driveCar.position.x = cx; driveCar.position.y = Math.abs(Math.sin(t * 20)) * 0.002;
        for (const wg of driveWheels) wg.rotation.z = -cx / 0.03;
        eddie.position.set(cx + 0.06, 0.05 + Math.sin(t * 18) * 0.002, 0.1); eddie.rotation.y = 0; eddie.rotation.x = 0;
        lucky.position.set(cx - 0.1, 0.05 + Math.abs(Math.sin(t * 9)) * 0.004, 0.1); lucky.scale.setScalar(0.75);
      } else {
        eddie.position.set(-0.02, Math.abs(Math.sin(t * 3)) * 0.003, 0.06); eddie.rotation.y = 0; eddie.rotation.x = 0;
        lucky.position.set(-0.24, 0.003 + Math.abs(Math.sin(t * 5)) * 0.01, 0.07); lucky.scale.setScalar(1);
      }
      eddie.scale.set(1, 1, 1);
    }

    // expression: PNG face textures if provided, else the drawn face
    if (modelFace && faceTextures[m]) {
      pngFaceMat.map = faceTextures[m];
      modelFace.material = pngFaceMat;
      if (m !== lastMood) pngFaceMat.needsUpdate = true;
    } else {
      if (modelFace) modelFace.material = faceMat;
      drawFace(m, t);
    }
    if (mixer) {
      const next = clips[m] || clips.idle;
      if (next && next !== currentClip) {
        if (currentClip) currentClip.fadeOut(0.3);
        next.reset().fadeIn(0.3).play();
        currentClip = next;
      }
      mixer.update(dt);
    }
    lastMood = m;

    // dirt tint and day/night
    const dirt = Math.max(0, (40 - S.clean) / 40) * 0.6;
    podMat.color.lerpColors(GREEN, GRUBBY, dirt);
    for (const t of tinted) t.mat.color.lerpColors(t.base, GRUBBY, dirt);
    const night = S.asleep ? 1 : 0;
    scene.background.lerp(night ? NIGHT_BG : DAY_BG, Math.min(1, dt * 3));
    hemi.intensity += ((night ? 0.25 : 0.6) - hemi.intensity) * Math.min(1, dt * 3);
    sun.intensity += ((night ? 0.12 : 0.9) - sun.intensity) * Math.min(1, dt * 3);

    ballMesh.visible = !!ball;
    if (ball) { ballMesh.position.set(ball.x, ball.y, BALL_Z); ballMesh.rotation.z -= ball.vx * dt * 20; }

    renderer.render(scene, camera);
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  // ---------- Main loop ----------
  let lastSave = 0, lastHud = 0, lastFrame = performance.now();
  function frame(now) {
    const wall = Date.now();
    const away = (wall - S.last) / 1000;
    if (away > 5) decay(Math.min(away, OFFLINE_CAP), true);
    S.last = wall;
    const dt = Math.min((now - lastFrame) / 1000, 0.1);
    lastFrame = now;
    step(dt, now);
    render(mood(now), now / 1000, dt);
    if (now - lastHud > 200) { updateHud(); lastHud = now; }
    if (now - lastSave > 2000) { save(); lastSave = now; }
    requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  window.addEventListener('pagehide', save);
  updateHud();
  // Casting (Home Assistant / Chromecast): ?scene=play or ?scene=drive shows that animation full screen, looping, without any buttons
  {
    const scene = new URLSearchParams(location.search).get('scene');
    if (scene === 'play' || scene === 'drive') {
      document.body.classList.add('cast');
      const [id, closeId, ms] = scene === 'drive' ? ['movie', 'movie-close', 16000] : ['movie-play', 'movie-play-close', 12000];
      const run = () => playMovie(id, closeId, ms);
      run(); setInterval(run, ms + 800);
    }
  }
  requestAnimationFrame(frame);
})();
