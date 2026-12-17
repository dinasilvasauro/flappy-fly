/* Flappy Fly: vanilla canvas game, no dependencies, no build step. */
(() => {
  'use strict';

  // ---------------------------------------------------------------- setup
  const $ = (id) => document.getElementById(id);
  const version = new URL(document.currentScript.src).searchParams.get('v') || 'dev';
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  // The world is always H units tall. W follows the screen's shape.
  const H = 720;
  const GROUND = H - 74;
  let W = 360;
  let pxScale = 1; // device pixels per world unit

  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const damp = (a, b, rate, dt) => lerp(a, b, 1 - Math.exp(-rate * dt));

  const TUNE = {
    gravity: 1450,
    flap: -412,
    maxFall: 560,
    radius: 14,           // collision circle, a little smaller than the drawing
    spacing: 238,
    speed: 150, speedStep: 9, speedMax: 210,
    gap: 198, gapStep: 7, gapMin: 156,
    closeCall: 11,
    slowScale: 0.58, slowSeconds: 4.5,
  };
  const MEDALS = [[40, 'Platinum'], [30, 'Gold'], [20, 'Silver'], [10, 'Bronze']];

  // ---------------------------------------------------------------- storage
  const store = {
    get(key) { try { return localStorage.getItem('flappyfly.' + key); } catch { return null; } },
    set(key, v) { try { localStorage.setItem('flappyfly.' + key, v); } catch { /* private mode */ } },
    num(key) { return Math.max(0, parseInt(this.get(key), 10) || 0); },
  };

  // ---------------------------------------------------------------- audio
  const audio = {
    ac: null, out: null, noise: null, muted: store.get('muted') === '1',
    unlock() {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this.ac) {
        this.ac = new AC();
        this.out = this.ac.createGain();
        this.out.gain.value = this.muted ? 0 : 0.8;
        this.out.connect(this.ac.destination);
        const n = this.ac.sampleRate * 0.3;
        this.noise = this.ac.createBuffer(1, n, this.ac.sampleRate);
        const d = this.noise.getChannelData(0);
        for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      }
      if (this.ac.state !== 'running') this.ac.resume().catch(() => {});
    },
    setMuted(m) {
      this.muted = m;
      store.set('muted', m ? '1' : '0');
      if (this.out) this.out.gain.value = m ? 0 : 0.8;
    },
    // One voice. `buzz` is the rate in Hz of a tremolo that gives the wing-beat rasp.
    tone(type, freqs, dur, vol, { delay = 0, buzz = 0, cutoff = 6000 } = {}) {
      if (!this.ac || this.ac.state !== 'running') return;
      const ac = this.ac, t = ac.currentTime + delay;
      const osc = ac.createOscillator(), lp = ac.createBiquadFilter(), g = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqs[0], t);
      freqs.slice(1).forEach((f, i) =>
        osc.frequency.exponentialRampToValueAtTime(f, t + dur * (i + 1) / (freqs.length - 1)));
      lp.type = 'lowpass';
      lp.frequency.value = cutoff;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(lp).connect(g);
      if (buzz) {
        const trem = ac.createGain(), lfo = ac.createOscillator(), depth = ac.createGain();
        trem.gain.value = 0.6;
        depth.gain.value = 0.4;
        lfo.frequency.value = buzz;
        lfo.connect(depth).connect(trem.gain);
        g.connect(trem).connect(this.out);
        lfo.start(t);
        lfo.stop(t + dur + 0.02);
      } else {
        g.connect(this.out);
      }
      osc.start(t);
      osc.stop(t + dur + 0.02);
    },
    flap() { this.tone('sawtooth', [170, 250, 190], 0.11, 0.07, { buzz: 70, cutoff: 1100 }); },
    point() { // the happy buzz
      this.tone('sawtooth', [294, 392, 587], 0.24, 0.12, { buzz: 38, cutoff: 2200 });
      this.tone('triangle', [587, 784, 1175], 0.24, 0.08, { buzz: 38 });
    },
    honey() {
      this.tone('sine', [988, 988], 0.1, 0.14);
      this.tone('sine', [1319, 1319], 0.24, 0.14, { delay: 0.07 });
    },
    power() { [523, 659, 784, 1047].forEach((f, i) => this.tone('triangle', [f, f], 0.2, 0.12, { delay: i * 0.06 })); },
    shieldPop() { this.tone('sine', [900, 220], 0.28, 0.2); },
    hit() {
      this.tone('square', [240, 55], 0.4, 0.14, { cutoff: 900 });
      if (!this.ac || this.ac.state !== 'running') return;
      const src = this.ac.createBufferSource(), g = this.ac.createGain();
      src.buffer = this.noise;
      g.gain.value = 0.28;
      src.connect(g).connect(this.out);
      src.start();
    },
  };

  // ---------------------------------------------------------------- state
  let state = 'start';      // start | play | dying | over
  let paused = false;
  let time = 0;             // animation clock, affected by slow motion
  let stateTime = 0;        // real seconds in the current state
  let score = 0, honeyRun = 0;
  let best = store.num('best'), honeyTotal = store.num('honey');
  let obstacles = [], items = [], particles = [], floaters = [], trail = [];
  let untilPower = 5;
  let shield = false, safeTime = 0, slowTime = 0;
  let shake = 0, flash = 0;
  let scroll = 0, speed = 60;
  let skyScore = 0;
  let emitClock = 0, trailClock = 0;

  const fly = {
    x: 180, y: 320, vy: 0, rot: 0, scale: 1.9,
    stretch: 0, stretchV: 0,    // squash-and-stretch spring
    wing: 0, wingBoost: 0,
    spin: 0, grounded: false,
  };

  const level = () => Math.floor(score / 10);
  const playSpeed = () => Math.min(TUNE.speedMax, TUNE.speed + level() * TUNE.speedStep);
  const gapSize = () => Math.max(TUNE.gapMin, TUNE.gap - level() * TUNE.gapStep);

  function setState(next) {
    state = next;
    stateTime = 0;
    document.body.dataset.state = next;
  }

  function startRun() {
    score = honeyRun = 0;
    obstacles = []; items = []; particles = []; floaters = [];
    untilPower = 5;
    shield = false;
    safeTime = slowTime = shake = flash = 0;
    skyScore %= SKY_PERIOD;
    if (state === 'over') { fly.y = 320; fly.x = W * 0.3; trail = []; }
    fly.rot = fly.spin = fly.stretch = fly.stretchV = 0;
    fly.grounded = false;
    $('score').textContent = '0';
    setState('play');
    flap();
  }

  function flap() {
    fly.vy = TUNE.flap;
    fly.stretchV += 4.6;
    fly.wingBoost = 1;
    audio.flap();
    for (let i = 0; i < 4; i++) {
      addParticle({ x: fly.x - 12, y: fly.y + 8, vx: rand(-90, -30), vy: rand(40, 130), life: 0.35, size: rand(1.5, 3), color: '255,255,255', alpha: 0.5 });
    }
  }

  function action() {
    if (paused) { setPaused(false); flap(); return; }
    if (state === 'start') startRun();
    else if (state === 'play') flap();
    else if (state === 'over' && stateTime > 0.55) startRun();
  }

  function setPaused(p) {
    if (p && (state !== 'play' || paused)) return;
    paused = p;
    document.body.classList.toggle('paused', p);
  }

  // ---------------------------------------------------------------- effects
  function addParticle(p) {
    if (particles.length > 170) particles.shift();
    p.max = p.life;
    particles.push(p);
  }

  function sparkle(x, y, n, color, power = 130) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), v = rand(0.35, 1) * power;
      addParticle({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, gravity: 130, drag: 2.2,
        life: rand(0.4, 0.8), size: rand(3, 6.5), color, star: true, rot: rand(0, TAU),
      });
    }
  }

  const ring = (x, y, color, to = 60) => addParticle({ x, y, vx: 0, vy: 0, life: 0.45, size: to, color, ring: true });

  const floatText = (text, x, y, color, size = 26) =>
    floaters.push({ text, x: clamp(x, 44, W - 44), y, color, size, t: 0 });

  function addScore(n) {
    score += n;
    const el = $('score');
    el.textContent = score;
    el.animate?.(
      [{ transform: 'scale(1)' }, { transform: 'scale(1.38) rotate(-3deg)', offset: 0.3 }, { transform: 'scale(.94)', offset: 0.65 }, { transform: 'scale(1)' }],
      { duration: 320, easing: 'ease-out' });
  }

  // ---------------------------------------------------------------- world
  const TYPES = ['paper', 'swatter', 'pipe'];

  function spawnObstacle() {
    const last = obstacles[obstacles.length - 1];
    const x = last ? last.x + TUNE.spacing : W + 190;
    const gap = gapSize();
    const lo = gap / 2 + 84, hi = GROUND - gap / 2 - 62;
    const prevY = last ? last.gapY : 320;
    const gapY = clamp(prevY + rand(-165, 165), lo, hi);
    obstacles.push({ x, gapY, gap, type: TYPES[Math.floor(Math.random() * 3)], passed: false, done: false, hit: false, clear: 99 });

    if (Math.random() < 0.42) {
      items.push({ kind: 'honey', x, y: gapY + rand(-1, 1) * (gap / 2 - 48), seed: rand(0, TAU) });
    }
    if (last && --untilPower <= 0) {
      untilPower = Math.round(rand(6, 10));
      const kind = !shield && Math.random() < 0.55 ? 'shield' : 'slow';
      items.push({ kind, x: x - TUNE.spacing / 2, y: (prevY + gapY) / 2, seed: rand(0, TAU) });
    }
  }

  // Solid rectangles [x, y, w, h]. A swatter is a wide head on a thin handle.
  function solids(o) {
    const top = o.gapY - o.gap / 2, bot = o.gapY + o.gap / 2;
    if (o.type === 'swatter') {
      return [
        [o.x - 33, top - SWAT_HEAD, 66, SWAT_HEAD], [o.x - 7, -200, 14, top + 200],
        [o.x - 33, bot, 66, SWAT_HEAD], [o.x - 7, bot, 14, H],
      ];
    }
    return [[o.x - 32, -200, 64, top + 200], [o.x - 32, bot, 64, H]];
  }

  function clearance(o) {
    let d = Infinity;
    for (const [x, y, w, h] of solids(o)) {
      const dx = Math.max(x - fly.x, 0, fly.x - x - w);
      const dy = Math.max(y - fly.y, 0, fly.y - y - h);
      d = Math.min(d, Math.hypot(dx, dy));
    }
    return d - TUNE.radius;
  }

  // Returns true when the hit was fatal.
  function takeHit() {
    if (safeTime > 0) return false;
    if (shield) {
      shield = false;
      safeTime = 1.1;
      shake = 4;
      ring(fly.x, fly.y, '140,225,255', 80);
      sparkle(fly.x, fly.y, 16, '160,232,255', 210);
      floatText('Saved!', fly.x + 20, fly.y - 36, '#9be8ff');
      audio.shieldPop();
      return false;
    }
    die();
    return true;
  }

  function die() {
    slowTime = 0;
    fly.vy = -270;
    fly.spin = 7;
    fly.stretchV -= 7;
    shake = 10;
    flash = 1;
    sparkle(fly.x, fly.y, 14, '255,120,110', 220);
    audio.hit();
    try { navigator.vibrate?.(40); } catch { /* not allowed */ }
    setState('dying');
  }

  function collect(it) {
    if (it.kind === 'honey') {
      honeyRun++;
      honeyTotal++;
      store.set('honey', honeyTotal);
      $('honeyTotal').textContent = honeyTotal;
      addScore(1);
      sparkle(it.x, it.y, 9, '255,205,80');
      floatText('+1 honey', it.x + 24, it.y + 44, '#ffd35c', 21);
      audio.honey();
    } else {
      if (it.kind === 'shield') shield = true;
      else slowTime = TUNE.slowSeconds;
      const c = it.kind === 'shield' ? '140,225,255' : '190,170,255';
      ring(it.x, it.y, c);
      sparkle(it.x, it.y, 14, c, 180);
      floatText(it.kind === 'shield' ? 'Shield!' : 'Slow time!', it.x, it.y - 26, `rgb(${c})`);
      audio.power();
    }
  }

  function updatePlay(dt) {
    fly.vy = Math.min(TUNE.maxFall, fly.vy + TUNE.gravity * dt);
    fly.y += fly.vy * dt;
    fly.x = damp(fly.x, W * 0.3, 5, dt);
    safeTime = Math.max(0, safeTime - dt);

    if (fly.y < TUNE.radius) { fly.y = TUNE.radius; fly.vy = Math.max(0, fly.vy); }

    const ahead = obstacles[obstacles.length - 1];
    if (!ahead || ahead.x + TUNE.spacing < W + 190) spawnObstacle();

    for (const o of obstacles) {
      o.x -= speed * dt;
      const d = clearance(o);
      if (d < 0) {
        o.hit = true;
        if (safeTime > 0) safeTime = Math.max(safeTime, 0.12); // never expire inside an obstacle
        else if (takeHit()) return;
      }
      o.clear = Math.min(o.clear, d);
      if (!o.passed && o.x < fly.x) {
        o.passed = true;
        addScore(1);
        floatText('+1', fly.x + 30, fly.y - 46, '#ffffff', 30);
        sparkle(fly.x + 8, fly.y, 9, '255,240,170');
        audio.point();
      }
      if (!o.done && o.x + 33 < fly.x - TUNE.radius) {
        o.done = true;
        if (!o.hit && o.clear < TUNE.closeCall) floatText('Close!', fly.x + 14, fly.y + 46, '#ff9d7a', 25);
      }
    }
    obstacles = obstacles.filter((o) => o.x > -60);

    for (const it of items) {
      it.x -= speed * dt;
      const iy = it.y + Math.sin(time * 3 + it.seed) * 5;
      if (Math.hypot(it.x - fly.x, iy - fly.y) < TUNE.radius + (it.kind === 'honey' ? 15 : 20)) {
        it.taken = true;
        collect(it);
      }
    }
    items = items.filter((it) => !it.taken && it.x > -40);

    if (fly.y > GROUND - TUNE.radius) {
      fly.y = GROUND - TUNE.radius;
      if (takeHit()) return;
      fly.vy = TUNE.flap * 1.15; // shield (or its grace period) bounces off the grass
    }
  }

  function updateDying(dt) {
    if (fly.grounded) return;
    fly.vy = Math.min(700, fly.vy + TUNE.gravity * dt);
    fly.y += fly.vy * dt;
    fly.rot += fly.spin * dt;
    if (fly.y > GROUND - 9) {
      fly.y = GROUND - 9;
      fly.grounded = true;
      fly.rot = Math.PI * 0.94; // on its back, legs up
      fly.stretchV -= 6;
      for (let i = 0; i < 8; i++) {
        addParticle({ x: fly.x, y: GROUND, vx: rand(-90, 90), vy: rand(-110, -30), gravity: 300, life: 0.5, size: rand(2, 4), color: '190,220,150', alpha: 0.8 });
      }
    }
  }

  // Simulation. Split into small steps so fast motion never tunnels.
  function step(dt) {
    time += dt;
    const targetSpeed = state === 'play' ? playSpeed() : state === 'start' ? 60 : 0;
    speed = damp(speed, targetSpeed, state === 'dying' ? 9 : 4, dt);
    scroll += speed * dt;

    if (state === 'play') updatePlay(dt);
    else if (state === 'dying' || state === 'over') updateDying(dt);
    else {
      fly.x = W / 2;
      const y = 330 + Math.sin(time * 2.4) * 11 + Math.sin(time * 3.7) * 3;
      fly.vy = (y - fly.y) / Math.max(dt, 0.001);
      fly.y = y;
    }

    // Body language
    fly.scale = damp(fly.scale, state === 'start' ? 1.9 : 1, 6, dt);
    if (state === 'play') {
      const target = fly.vy < 0 ? lerp(0, -0.48, clamp(fly.vy / TUNE.flap, 0, 1)) : lerp(0, 1.15, clamp((fly.vy - 60) / 480, 0, 1));
      fly.rot = damp(fly.rot, target, target < fly.rot ? 17 : 6.5, dt);
    } else if (state === 'start') {
      fly.rot = damp(fly.rot, Math.cos(time * 2.4) * 0.07 - 0.06, 6, dt);
    }
    fly.stretchV += (-420 * fly.stretch - 17 * fly.stretchV) * dt;
    fly.stretch = clamp(fly.stretch + fly.stretchV * dt, -0.3, 0.3);
    fly.wingBoost = damp(fly.wingBoost, 0, 4.5, dt);
    const alive = state === 'play' || state === 'start';
    fly.wing += dt * (alive ? 95 + fly.wingBoost * 130 : fly.grounded ? 0 : 30);

    // Trail and drifting speed motes
    for (const p of trail) { p.x -= speed * dt; p.age += dt; }
    while (trail.length && trail[0].age > 0.5) trail.shift();
    trailClock += dt;
    if (alive && trailClock > 0.016) {
      trailClock = 0;
      trail.push({ x: fly.x - 10 * fly.scale, y: fly.y + 2, age: 0 });
    }
    emitClock += dt;
    if (alive && emitClock > 0.06) {
      emitClock = 0;
      addParticle({ x: fly.x - 18 * fly.scale, y: fly.y + rand(-9, 9) * fly.scale, vx: -speed * rand(0.9, 1.5), vy: rand(-12, 12), life: rand(0.3, 0.6), size: rand(1, 2.4), color: '235,245,255', alpha: 0.55 });
    }

    for (const p of particles) {
      p.life -= dt;
      const k = p.drag ? Math.exp(-p.drag * dt) : 1;
      p.vx *= k;
      p.vy = p.vy * k + (p.gravity || 0) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    particles = particles.filter((p) => p.life > 0);
    for (const f of floaters) f.t += dt;
    floaters = floaters.filter((f) => f.t < 0.95);
  }

  function showGameOver() {
    const isBest = score > best;
    if (isBest) { best = score; store.set('best', best); }
    const medal = MEDALS.find(([min]) => score >= min)?.[1];
    const el = $('medal');
    el.classList.toggle('earned', !!medal);
    el.dataset.medal = medal || '';
    $('medalName').textContent = medal || `Bronze at ${MEDALS[3][0]}`;
    $('overBest').textContent = $('startBest').textContent = best;
    $('newBest').classList.toggle('show', isBest);
    $('overHoney').textContent = '+' + honeyRun;
    $('overTotal').textContent = `of ${honeyTotal}`;
    $('share').textContent = 'Share score';
    $('overScore').textContent = 0;
    setState('over');
  }

  function update(real) {
    stateTime += real;
    let scale = 1;
    if (state === 'play' && slowTime > 0) {
      slowTime = Math.max(0, slowTime - real);
      scale = lerp(1, TUNE.slowScale, clamp(slowTime / 0.5, 0, 1)); // eases back to full speed
      $('slowBar').style.transform = `scaleX(${slowTime / TUNE.slowSeconds})`;
    }
    $('slow').classList.toggle('active', state === 'play' && slowTime > 0);
    if (state === 'dying') scale = lerp(0.14, 1, clamp((stateTime - 0.45) / 0.35, 0, 1));

    const total = real * scale;
    const n = Math.max(1, Math.ceil(total / (1 / 120)));
    for (let i = 0; i < n; i++) step(total / n);

    shake = damp(shake, 0, 7, real);
    flash = damp(flash, 0, 6, real);
    skyScore = damp(skyScore, score, 1.1, real);

    if (state === 'dying' && stateTime > 1.15) showGameOver();
    if (state === 'over') $('overScore').textContent = Math.round(score * clamp((stateTime - 0.15) / 0.5, 0, 1));
  }

  // ---------------------------------------------------------------- sky
  // Palettes keyed by score. The cycle loops, passing through dawn.
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const palette = (a) => a.map(rgb);
  //                       sky top    sky mid    horizon    far hill   mid hill   near hill  grass      grass dark cloud
  const DAY = palette(['#3f9bd1', '#7cc4de', '#cbe9dd', '#93c6cc', '#6db394', '#4b9668', '#6dbb4c', '#3a7d3a', '#f3fbff']);
  const SUNSET = palette(['#43397c', '#d0607f', '#ffc07c', '#b06f8c', '#83517a', '#573d64', '#7f8f45', '#46563a', '#ffd0b5']);
  const NIGHT = palette(['#0b1030', '#1d2757', '#42508f', '#303b72', '#222c5a', '#182148', '#2a5f52', '#163b3a', '#5a68a6']);
  const DAWN = palette(['#4a6bb0', '#c08fb8', '#ffd2a8', '#9a8fb4', '#6f8399', '#4b6b78', '#5f9c58', '#35653f', '#ffe1dc']);
  const SKY_PERIOD = 74;
  const SKY = [[0, DAY, 0], [6, DAY, 0], [16, SUNSET, 0.12], [20, SUNSET, 0.2], [30, NIGHT, 1], [52, NIGHT, 1], [62, DAWN, 0.1], [SKY_PERIOD, DAY, 0]];
  let col = [], night = 0;

  function mixSky() {
    const s = skyScore % SKY_PERIOD;
    let i = 0;
    while (i < SKY.length - 2 && s >= SKY[i + 1][0]) i++;
    const [s0, a, n0] = SKY[i], [s1, b, n1] = SKY[i + 1];
    const t = clamp((s - s0) / (s1 - s0), 0, 1);
    col = a.map((c, k) => c.map((v, j) => Math.round(lerp(v, b[k][j], t))).join(','));
    night = lerp(n0, n1, t);
  }

  const stars = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random() ** 1.4, r: rand(0.6, 1.7), p: rand(0, TAU) }));
  const clouds = Array.from({ length: 7 }, (_, i) => ({ x: i * 120 + rand(0, 60), y: rand(70, 330), s: rand(0.5, 1.15), v: rand(0.05, 0.12) }));
  const fireflies = Array.from({ length: 9 }, () => ({ x: Math.random(), y: rand(430, 630), p: rand(0, TAU) }));
  const wrap = (v, span) => ((v % span) + span) % span;

  function drawSky() {
    const g = ctx.createLinearGradient(0, 0, 0, GROUND);
    g.addColorStop(0, `rgb(${col[0]})`);
    g.addColorStop(0.55, `rgb(${col[1]})`);
    g.addColorStop(1, `rgb(${col[2]})`);
    ctx.fillStyle = g;
    ctx.fillRect(-20, -20, W + 40, H + 40);

    if (night > 0.02) {
      ctx.fillStyle = '#fff';
      for (const s of stars) {
        ctx.globalAlpha = night * (0.55 + 0.4 * Math.sin(time * 1.8 + s.p));
        ctx.beginPath();
        ctx.arc(wrap(s.x * (W + 20) - scroll * 0.01, W + 20) - 10, s.y * 430, s.r, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // The sun sinks with the score, then the moon takes over.
    const s = skyScore % SKY_PERIOD;
    const sunY = s < 40 ? 130 + (clamp(s / 26, 0, 1) ** 1.3) * 520 : lerp(650, 130, clamp((s - 54) / 20, 0, 1));
    if (sunY < 640) disc(W * 0.74, sunY, 34, '255,238,180', 4.2);
    const moon = clamp((s - 24) / 10, 0, 1) * clamp((60 - s) / 8, 0, 1);
    if (moon > 0) {
      const my = lerp(300, 150, moon);
      ctx.globalAlpha = moon;
      disc(W * 0.76, my, 26, '226,232,255', 3.4);
      ctx.fillStyle = 'rgba(150,162,210,.45)';
      for (const [dx, dy, r] of [[-8, -6, 6], [9, 5, 4.5], [-3, 11, 3.5]]) {
        ctx.beginPath(); ctx.arc(W * 0.76 + dx, my + dy, r, 0, TAU); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    for (const c of clouds) {
      const x = wrap(c.x - scroll * c.v - time * 2 * c.s, W + 260) - 130;
      ctx.globalAlpha = 0.3 + 0.35 * c.s * (1 - night * 0.6);
      ctx.fillStyle = `rgb(${col[8]})`;
      ctx.beginPath();
      for (const [dx, dy, r] of [[-38, 4, 17], [-16, -8, 25], [14, -4, 21], [38, 5, 14]]) {
        ctx.moveTo(x + (dx + r) * c.s, c.y + dy * c.s);
        ctx.arc(x + dx * c.s, c.y + dy * c.s, r * c.s, 0, TAU);
      }
      ctx.roundRect(x - 55 * c.s, c.y + 2 * c.s, 107 * c.s, 19 * c.s, 9 * c.s);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    hills(3, 0.12, 500, 34, 0.0105);
    hills(4, 0.24, 555, 28, 0.0148);
    hills(5, 0.42, 608, 17, 0.021);
  }

  function disc(x, y, r, c, glow) {
    const g = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * glow);
    g.addColorStop(0, `rgba(${c},.42)`);
    g.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r * glow, 0, TAU); ctx.fill();
    ctx.fillStyle = `rgb(${c})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }

  function hills(color, parallax, base, amp, freq) {
    const off = scroll * parallax + color * 400;
    ctx.fillStyle = `rgb(${col[color]})`;
    ctx.beginPath();
    ctx.moveTo(-20, H);
    for (let x = -20; x <= W + 30; x += 9) {
      const u = (x + off) * freq;
      ctx.lineTo(x, base - Math.sin(u) * amp - Math.sin(u * 2.3 + 1.7) * amp * 0.42);
    }
    ctx.lineTo(W + 30, H);
    ctx.fill();
  }

  function blades(color, parallax, base, gap, height, width) {
    const off = scroll * parallax;
    const first = Math.floor((off - 30) / gap);
    const last = Math.ceil((off + W + 30) / gap);
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = first; i <= last; i++) {
      const h = height * (0.65 + 0.35 * Math.sin(i * 12.9898) ** 2);
      const x = i * gap - off;
      const lean = Math.sin(i * 4.1) * 4 + Math.sin(time * 1.7 + i * 0.35) * 2.5;
      ctx.moveTo(x - width, base);
      ctx.quadraticCurveTo(x - width * 0.3, base - h * 0.6, x + lean, base - h);
      ctx.quadraticCurveTo(x + width * 0.9, base - h * 0.5, x + width, base);
    }
    ctx.fill();
  }

  function drawGround() {
    const g = ctx.createLinearGradient(0, GROUND, 0, H);
    g.addColorStop(0, `rgb(${col[6]})`);
    g.addColorStop(1, `rgb(${col[7]})`);
    blades(`rgb(${col[6]})`, 1, GROUND + 2, 8, 13, 3.6);
    ctx.fillStyle = g;
    ctx.fillRect(-20, GROUND, W + 40, H - GROUND + 20);

    // Daisies travel with the ground.
    const first = Math.floor((scroll - 30) / 97), last = Math.ceil((scroll + W + 30) / 97);
    for (let i = first; i <= last; i++) {
      const x = i * 97 - scroll + Math.sin(i * 7) * 24, y = GROUND + 19 + Math.sin(i * 3.3) * 7;
      ctx.fillStyle = `rgba(255,255,255,${0.9 - night * 0.45})`;
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = k / 5 * TAU + i;
        ctx.moveTo(x + Math.cos(a) * 3.4 + 2.5, y + Math.sin(a) * 3.4);
        ctx.arc(x + Math.cos(a) * 3.4, y + Math.sin(a) * 3.4, 2.5, 0, TAU);
      }
      ctx.fill();
      ctx.fillStyle = '#f2b632';
      ctx.beginPath(); ctx.arc(x, y, 2.2, 0, TAU); ctx.fill();
    }
    blades(`rgb(${col[7]})`, 1.35, H + 6, 15, 40, 7);
  }

  function drawFireflies() {
    if (night < 0.1) return;
    for (const f of fireflies) {
      const x = wrap(f.x * W - scroll * 0.6 + Math.sin(time + f.p) * 18, W + 30) - 15;
      const y = f.y + Math.sin(time * 1.3 + f.p * 2) * 16;
      const a = night * (0.5 + 0.5 * Math.sin(time * 2.6 + f.p));
      ctx.fillStyle = `rgba(225,255,130,${a * 0.2})`;
      ctx.beginPath(); ctx.arc(x, y, 7, 0, TAU); ctx.fill();
      ctx.fillStyle = `rgba(240,255,170,${a})`;
      ctx.beginPath(); ctx.arc(x, y, 1.9, 0, TAU); ctx.fill();
    }
  }

  // ---------------------------------------------------------------- obstacle sprites
  // Painted once per screen size. A sprite's gap-side end sits at y = PAD.
  const SPR_W = 84, SPR_H = 600, PAD = 4, SWAT_HEAD = 92;
  const OUTLINE = '#1d2040';
  let sprites = {};

  function buildSprites() {
    sprites = {};
    for (const type of TYPES) {
      for (const top of [false, true]) {
        const c = document.createElement('canvas');
        c.width = Math.ceil(SPR_W * pxScale);
        c.height = Math.ceil(SPR_H * pxScale);
        const g = c.getContext('2d');
        g.scale(c.width / SPR_W, c.height / SPR_H);
        g.save();
        if (top) { g.translate(0, SPR_H); g.scale(1, -1); }
        g.translate(SPR_W / 2, PAD);
        g.lineJoin = 'round';
        PAINT[type](g);
        g.restore();
        if (type === 'paper') paintMasthead(g, top);
        sprites[type + (top ? 'T' : 'B')] = c;
      }
    }
  }

  function across(g, half, stops) {
    const gr = g.createLinearGradient(-half, 0, half, 0);
    stops.forEach(([p, c]) => gr.addColorStop(p, c));
    return gr;
  }

  const PAINT = {
    paper(g) {
      g.lineWidth = 3;
      g.strokeStyle = OUTLINE;
      g.fillStyle = across(g, 31, [[0, '#b9ab92'], [0.22, '#f3e9d4'], [0.5, '#fff8e8'], [0.78, '#e2d5bb'], [1, '#a3947c']]);
      g.beginPath();
      g.moveTo(-30.5, SPR_H);
      g.lineTo(-30.5, 11);
      g.ellipse(0, 11, 30.5, 9.5, 0, Math.PI, 0);
      g.lineTo(30.5, SPR_H);
      g.fill();
      g.stroke();
      // Columns of print wrap around the roll.
      g.lineWidth = 2;
      g.strokeStyle = 'rgba(70,66,84,.34)';
      for (let y = 52; y < SPR_H; y += 8) {
        if (y % 160 > 128) continue;
        for (const [a, b] of [[-26, -16], [16, 26]]) {
          g.beginPath();
          g.moveTo(a, y + (a < 0 ? 0 : 2));
          g.lineTo(b, y + (a < 0 ? 2 : 0));
          g.stroke();
        }
      }
      // Rubber band
      g.lineWidth = 6;
      g.strokeStyle = '#d93a4c';
      g.beginPath(); g.ellipse(0, 27, 29, 7, 0, 0.06, Math.PI - 0.06); g.stroke();
      // Rolled end
      g.fillStyle = '#d8c9ab';
      g.strokeStyle = OUTLINE;
      g.lineWidth = 2.5;
      g.beginPath(); g.ellipse(0, 11, 30.5, 9.5, 0, 0, TAU); g.fill(); g.stroke();
      g.strokeStyle = '#7c6d57';
      g.lineWidth = 1.7;
      g.beginPath();
      for (let a = 0; a < TAU * 3.2; a += 0.15) {
        const r = 1 - a / (TAU * 3.7);
        g.lineTo(Math.cos(a) * 26 * r, 11 + Math.sin(a) * 7.5 * r);
      }
      g.stroke();
    },

    swatter(g) {
      // Handle
      g.fillStyle = across(g, 7, [[0, '#b9c3d6'], [0.4, '#ffffff'], [1, '#8794b0']]);
      g.strokeStyle = OUTLINE;
      g.lineWidth = 3;
      g.beginPath(); g.rect(-5.5, SWAT_HEAD - 4, 11, SPR_H); g.fill(); g.stroke();
      // Neck
      g.fillStyle = '#1f9e8f';
      g.beginPath(); g.moveTo(-17, SWAT_HEAD - 5); g.lineTo(17, SWAT_HEAD - 5); g.lineTo(7, SWAT_HEAD + 24); g.lineTo(-7, SWAT_HEAD + 24); g.closePath(); g.fill(); g.stroke();
      // Head
      g.fillStyle = across(g, 32, [[0, '#23a796'], [0.35, '#4fdcc4'], [1, '#1c8f83']]);
      g.beginPath(); g.roundRect(-31.5, 1.5, 63, SWAT_HEAD - 3, 13); g.fill(); g.stroke();
      // Mesh holes
      g.fillStyle = 'rgba(16,44,66,.72)';
      for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 4; c++) {
          g.beginPath(); g.roundRect(-23.5 + c * 12.4, 12 + r * 12, 8.6, 8, 2.4); g.fill();
        }
      }
      g.strokeStyle = 'rgba(255,255,255,.55)';
      g.lineWidth = 2.5;
      g.lineCap = 'round';
      g.beginPath(); g.moveTo(-26, 17); g.quadraticCurveTo(-26, 7, -16, 6.5); g.stroke();
    },

    pipe(g) {
      const steel = [[0, '#5d6c88'], [0.18, '#a9bad0'], [0.34, '#f2f8ff'], [0.52, '#b5c4d8'], [0.82, '#7182a0'], [1, '#4a5774']];
      const brass = [[0, '#9a6420'], [0.2, '#e0a544'], [0.36, '#ffe7a6'], [0.6, '#dc9f3c'], [1, '#8a5518']];
      g.strokeStyle = OUTLINE;
      g.lineWidth = 3;
      g.fillStyle = across(g, 26, steel);
      g.beginPath(); g.rect(-26, 24, 52, SPR_H); g.fill(); g.stroke();
      // Couplings
      for (const y of [1.5, 186, 370]) {
        const h = y < 2 ? 27 : 20;
        const half = y < 2 ? 31 : 30;
        g.fillStyle = across(g, half, brass);
        g.beginPath(); g.roundRect(-half, y, half * 2, h, 6); g.fill(); g.stroke();
        g.strokeStyle = 'rgba(90,52,8,.45)';
        g.lineWidth = 1.8;
        for (const x of [-18, -6, 7, 19]) {
          g.beginPath(); g.moveTo(x, y + 5); g.lineTo(x, y + h - 5); g.stroke();
        }
        g.strokeStyle = OUTLINE;
        g.lineWidth = 3;
      }
      g.fillStyle = 'rgba(29,32,64,.2)';
      g.fillRect(-24.5, 30, 49, 6);
    },
  };

  // Lettering is painted separately so the flipped top sprite still reads correctly.
  function paintMasthead(g, top) {
    g.fillStyle = '#34314a';
    g.font = '900 21px Georgia, "Times New Roman", serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const d of [142, 342, 530]) {
      g.save();
      g.translate(SPR_W / 2, top ? SPR_H - d : d);
      g.rotate(-Math.PI / 2);
      g.fillText('THE DAILY SWAT', 0, 1);
      g.restore();
    }
  }

  function drawObstacle(o) {
    const top = o.gapY - o.gap / 2, bot = o.gapY + o.gap / 2;
    const x = o.x - SPR_W / 2;
    ctx.drawImage(sprites[o.type + 'T'], x, top + PAD - SPR_H, SPR_W, SPR_H);
    ctx.drawImage(sprites[o.type + 'B'], x, bot - PAD, SPR_W, SPR_H);
  }

  // ---------------------------------------------------------------- items
  function starPath(x, y, r, inner, points, rot) {
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const a = rot + i * Math.PI / points, q = i % 2 ? r * inner : r;
      ctx.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    ctx.closePath();
  }

  function drawItem(it) {
    const y = it.y + Math.sin(time * 3 + it.seed) * 5;
    ctx.save();
    ctx.translate(it.x, y);
    ctx.lineJoin = 'round';
    const pulse = 1 + Math.sin(time * 5 + it.seed) * 0.05;
    if (it.kind === 'honey') {
      ctx.fillStyle = 'rgba(255,205,80,.22)';
      ctx.beginPath(); ctx.arc(0, 1, 19 * pulse, 0, TAU); ctx.fill();
      ctx.scale(1 / pulse, pulse);
      ctx.beginPath();
      ctx.moveTo(0, -15);
      ctx.bezierCurveTo(3, -7, 10, -3, 10, 4);
      ctx.arc(0, 4, 10, 0, Math.PI);
      ctx.bezierCurveTo(-10, -3, -3, -7, 0, -15);
      const g = ctx.createLinearGradient(-8, -12, 8, 14);
      g.addColorStop(0, '#ffe27a'); g.addColorStop(0.5, '#ffb91f'); g.addColorStop(1, '#e07f00');
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = '#7a4300';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.85)';
      ctx.beginPath(); ctx.ellipse(-4, 2, 2, 4, 0.35, 0, TAU); ctx.fill();
    } else if (it.kind === 'shield') {
      drawBubble(19 * pulse, 1);
      ctx.fillStyle = '#e9faff';
      ctx.strokeStyle = '#1c4f78';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.quadraticCurveTo(5, -7, 9, -7);
      ctx.quadraticCurveTo(9, 5, 0, 11);
      ctx.quadraticCurveTo(-9, 5, -9, -7);
      ctx.quadraticCurveTo(-5, -7, 0, -10);
      ctx.fill(); ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(190,170,255,.28)';
      ctx.beginPath(); ctx.arc(0, 0, 24 * pulse, 0, TAU); ctx.fill();
      starPath(0, 0, 18 * pulse, 0.52, 5, -Math.PI / 2 + Math.sin(time * 2) * 0.15);
      ctx.fillStyle = '#cdbcff';
      ctx.fill();
      ctx.strokeStyle = '#3c2a80';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.lineCap = 'round';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(0, 1); ctx.lineTo(4, 3); ctx.stroke(); // clock hands
    }
    ctx.restore();
  }

  function drawBubble(r, alpha) {
    const g = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.1, 0, 0, r);
    g.addColorStop(0, `rgba(210,245,255,${0.1 * alpha})`);
    g.addColorStop(0.7, `rgba(130,215,255,${0.17 * alpha})`);
    g.addColorStop(1, `rgba(110,205,255,${0.55 * alpha})`);
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
    ctx.strokeStyle = `rgba(215,247,255,${0.95 * alpha})`;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 0.11;
    ctx.beginPath(); ctx.arc(0, 0, r * 0.78, Math.PI * 1.08, Math.PI * 1.42); ctx.stroke();
  }

  // ---------------------------------------------------------------- the fly
  // Drawn facing right around (0, 0), roughly 54 units long at scale 1.
  function grad(radial, coords, stops) {
    const g = radial ? ctx.createRadialGradient(...coords) : ctx.createLinearGradient(...coords);
    stops.forEach(([p, c]) => g.addColorStop(p, c));
    return g;
  }

  const FLY = {
    abdomen: grad(true, [-15, -4, 1, -13, 2, 18], [[0, '#7f9dc4'], [0.35, '#3d5078'], [0.75, '#1c2440'], [1, '#0c1022']]),
    thorax: grad(true, [1, -7, 1, 1, 0, 15], [[0, '#93a8d6'], [0.35, '#465584'], [0.78, '#1f2545'], [1, '#0e1226']]),
    head: grad(true, [13, -7, 1, 15, 0, 13], [[0, '#7486b8'], [0.5, '#323c66'], [1, '#12162e']]),
    eye: grad(true, [-3, -4, 0.5, 0, 0, 11], [[0, '#ff9c86'], [0.3, '#f8394a'], [0.7, '#cf1230'], [1, '#6d0420']]),
    wing: grad(false, [0, 0, -38, 0], [[0, 'rgba(215,238,255,.95)'], [0.5, 'rgba(190,225,255,.75)'], [0.8, 'rgba(222,205,255,.8)'], [1, 'rgba(255,255,255,.9)']]),
  };
  const wingPath = new Path2D('M0 0C-8 -10 -25 -13 -35 -7C-41 -3 -38 5 -29 6C-18 8 -7 6 0 0Z');
  const wingVeins = new Path2D('M-2 -1C-13 -6 -24 -8 -35 -5M-3 0C-14 -1 -25 0 -35 2M-4 1C-13 3 -20 4 -27 5M-17 -6L-19 -1M-26 -7L-27 0');
  const eyeFacets = new Path2D();
  for (let r = -4; r <= 4; r++) {
    for (let c = -4; c <= 4; c++) {
      const x = c * 2.7 + (r & 1 ? 1.35 : 0), y = r * 2.35;
      if ((x / 7.2) ** 2 + (y / 9.2) ** 2 > 0.92) continue;
      for (let k = 0; k <= 6; k++) {
        const a = k * Math.PI / 3 + Math.PI / 6;
        eyeFacets[k ? 'lineTo' : 'moveTo'](x + Math.cos(a) * 1.4, y + Math.sin(a) * 1.4);
      }
    }
  }

  function drawWing(x, y, size, tone, phaseShift) {
    const boost = fly.wingBoost;
    const still = fly.grounded;
    const amp = still ? 0 : 0.62 + boost * 0.2;
    const mid = still ? 0.25 : 0.82;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.fillStyle = FLY.wing;
    // Motion blur: stack faint copies over the arc swept during one frame.
    const ghosts = still ? 0 : 7;
    for (let i = ghosts; i >= 0; i--) {
      const a = mid + Math.sin(fly.wing + phaseShift - i * (0.34 + boost * 0.16)) * amp;
      ctx.save();
      ctx.rotate(a);
      ctx.globalAlpha = tone * (i ? 0.17 * (1 - i / (ghosts + 2)) + 0.03 : still ? 0.7 : 0.4);
      ctx.fill(wingPath);
      if (!i) {
        ctx.globalAlpha = tone * 0.6;
        ctx.strokeStyle = '#7f9bd0';
        ctx.lineWidth = 0.8;
        ctx.stroke(wingVeins);
        ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.stroke(wingPath);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function drawEye(x, y, s) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    ctx.rotate(0.1);
    ctx.fillStyle = FLY.eye;
    ctx.beginPath(); ctx.ellipse(0, 0, 8.2, 10.2, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(92,0,26,.36)';
    ctx.lineWidth = 0.55;
    ctx.stroke(eyeFacets);
    ctx.strokeStyle = '#4a0318';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.ellipse(0, 0, 8.2, 10.2, 0, 0, TAU); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.beginPath(); ctx.ellipse(-2.8, -4.6, 2.5, 3.2, 0.5, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(2.8, 4.4, 1.2, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(255,170,150,.75)';
    ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.ellipse(0, 0, 6.4, 8.4, 0, 0.25, 1.25); ctx.stroke();
    ctx.restore();
  }

  function drawFly() {
    const hurt = state === 'dying' || state === 'over';
    ctx.save();
    ctx.translate(fly.x, fly.y);
    if (shield) {
      ctx.save();
      const wob = Math.sin(time * 5) * 0.03;
      ctx.scale(1 + wob, 1 - wob);
      drawBubble(34, 1);
      ctx.restore();
    }
    if (safeTime > 0) ctx.globalAlpha = 0.65 + 0.35 * Math.sin(time * 32);
    const base = ctx.globalAlpha;
    ctx.rotate(fly.rot);
    ctx.scale(fly.scale * (1 - fly.stretch * 0.75), fly.scale * (1 + fly.stretch));
    ctx.lineCap = ctx.lineJoin = 'round';

    // A soft moonlit halo keeps the dark body readable at night.
    ctx.fillStyle = grad(true, [0, 0, 8, 0, 0, 36], [[0, `rgba(185,215,255,${0.12 + night * 0.26})`], [1, 'rgba(185,215,255,0)']]);
    ctx.beginPath(); ctx.arc(0, 0, 36, 0, TAU); ctx.fill();

    drawWing(5, -9, 0.86, base * 0.75, 0.5); // far wing
    ctx.globalAlpha = base;

    // Six tucked legs: far three, then near three.
    const sway = clamp(fly.vy / 560, -1, 1) * 2.2 + (hurt ? Math.sin(time * 24) * (fly.grounded ? 0 : 2) : Math.sin(time * 9) * 0.5);
    for (const [color, dx, width] of [['#2c355c', 3, 1.5], ['#161b36', 0, 1.9]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const [x, reach] of [[7, 4], [1, 0], [-5, -4]]) {
        ctx.moveTo(x + dx, 8);
        ctx.quadraticCurveTo(x + dx + reach + 3, 13, x + dx + reach - 2 - sway * 0.4, 14.5 - sway * 0.3);
        ctx.lineTo(x + dx + reach - 6 - sway, 16 - sway * 0.5);
      }
      ctx.stroke();
    }

    // Abdomen with soft iridescent bands
    const rim = `rgba(172,205,255,${0.35 + night * 0.45})`;
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = rim;
    ctx.fillStyle = FLY.abdomen;
    ctx.beginPath(); ctx.ellipse(-13, 2, 15, 10.5, -0.12, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.lineWidth = 1.7;
    ctx.strokeStyle = 'rgba(112,214,206,.42)';
    for (const [x, h] of [[-9, 8.6], [-15, 8.4], [-21, 6.2]]) {
      ctx.beginPath(); ctx.ellipse(x, 2.4, 3, h, -0.1, Math.PI * 0.6, Math.PI * 1.4); ctx.stroke();
    }

    // Thorax
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = rim;
    ctx.fillStyle = FLY.thorax;
    ctx.beginPath(); ctx.ellipse(1, 0, 11.5, 11, 0, 0, TAU); ctx.fill(); ctx.stroke();
    // Gloss
    ctx.fillStyle = 'rgba(255,255,255,.5)';
    ctx.beginPath(); ctx.ellipse(-15, -4.4, 5.5, 1.7, -0.22, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-1, -6.6, 4.4, 1.8, -0.15, 0, TAU); ctx.fill();

    // Antennae
    ctx.strokeStyle = '#1b2142';
    ctx.lineWidth = 1.5;
    const tw = Math.sin(time * 7) * 0.8;
    ctx.beginPath();
    ctx.moveTo(18, -9); ctx.quadraticCurveTo(20, -15, 25 + tw, -16);
    ctx.moveTo(15, -9); ctx.quadraticCurveTo(15, -16, 19 + tw, -18);
    ctx.stroke();
    ctx.fillStyle = '#ff8b95';
    ctx.beginPath(); ctx.arc(25 + tw, -16, 1.6, 0, TAU); ctx.arc(19 + tw, -18, 1.6, 0, TAU); ctx.fill();

    // Head, eyes, blush, smile
    drawEye(23, -3.5, 0.74);
    ctx.fillStyle = FLY.head;
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.ellipse(16, 1, 9.6, 9.4, 0, 0, TAU); ctx.fill(); ctx.stroke();
    drawEye(14.5, -3, 1);
    ctx.fillStyle = 'rgba(255,130,150,.75)';
    ctx.beginPath(); ctx.ellipse(17.5, 7, 2.3, 1.3, 0, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#ffe3e3';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    if (hurt) ctx.ellipse(22.2, 6.2, 1.4, 1.8, 0, 0, TAU);
    else ctx.arc(21.8, 4.6, 2.5, 0.25, 2.4);
    ctx.stroke();

    drawWing(-1, -8, 1, base, 0); // near wing
    ctx.restore();
    ctx.globalAlpha = 1;

    if (hurt && fly.grounded) { // dizzy stars
      ctx.fillStyle = '#ffe07a';
      for (let i = 0; i < 3; i++) {
        const a = stateTime * 3.2 + i * TAU / 3;
        starPath(fly.x + Math.cos(a) * 21, fly.y - 24 + Math.sin(a) * 6, 4.2, 0.45, 5, a);
        ctx.fill();
      }
    }
  }

  function drawTrail() {
    ctx.lineCap = 'butt';
    for (let i = 1; i < trail.length; i++) {
      const a = trail[i - 1], b = trail[i];
      const k = 1 - b.age / 0.5;
      ctx.strokeStyle = `rgba(225,242,255,${k * k * 0.3})`;
      ctx.lineWidth = (1 + k * 11) * Math.min(fly.scale, 1.4);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }

  function drawParticles() {
    for (const p of particles) {
      const k = clamp(p.life / p.max, 0, 1);
      if (p.ring) {
        ctx.strokeStyle = `rgba(${p.color},${k})`;
        ctx.lineWidth = 1 + 5 * k;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1 - k * k * 0.8), 0, TAU); ctx.stroke();
        continue;
      }
      ctx.fillStyle = `rgba(${p.color},${k * (p.alpha ?? 1)})`;
      if (p.star) starPath(p.x, p.y, p.size * (0.4 + k * 0.6), 0.28, 4, p.rot + (1 - k) * 2);
      else { ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.4 + k * 0.6), 0, TAU); }
      ctx.fill();
    }
  }

  function drawFloaters() {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    for (const f of floaters) {
      const t = f.t / 0.95;
      const pop = t < 0.14 ? lerp(0.4, 1.2, t / 0.14) : lerp(1.2, 1, clamp((t - 0.14) / 0.14, 0, 1));
      ctx.save();
      ctx.globalAlpha = clamp((1 - t) * 2.6, 0, 1);
      ctx.translate(f.x, f.y - 46 * (1 - (1 - t) ** 2));
      ctx.scale(pop, pop);
      ctx.font = `900 ${f.size}px ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif`;
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#1a1f45';
      ctx.strokeText(f.text, 0, 0);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, 0, 0);
      ctx.restore();
    }
  }

  function render() {
    mixSky();
    ctx.setTransform(pxScale, 0, 0, pxScale, 0, 0);
    if (shake > 0.1 && !reducedMotion.matches) {
      ctx.translate(Math.sin(stateTime * 71) * shake, Math.cos(stateTime * 89) * shake);
    }
    drawSky();
    for (const o of obstacles) drawObstacle(o);
    for (const it of items) drawItem(it);
    if (!fly.grounded) drawTrail();
    if (!fly.grounded) drawFly();
    drawGround();
    if (fly.grounded) drawFly(); // lands in front of the grass
    drawFireflies();
    drawParticles();
    if (state === 'play' && slowTime > 0) {
      ctx.fillStyle = `rgba(110,90,220,${0.16 * clamp(slowTime / 0.5, 0, 1)})`;
      ctx.fillRect(-20, -20, W + 40, H + 40);
    }
    drawFloaters();
    if (flash > 0.01) {
      ctx.fillStyle = `rgba(255,30,50,${flash * (reducedMotion.matches ? 0.15 : 0.42)})`;
      ctx.fillRect(-20, -20, W + 40, H + 40);
    }
  }

  // ---------------------------------------------------------------- main loop
  let lastFrame = 0;
  function frame(now) {
    const dt = clamp((now - lastFrame) / 1000, 0, 0.05);
    lastFrame = now;
    if (!paused) update(dt);
    render();
    requestAnimationFrame(frame);
  }

  function resize() {
    const box = $('game').getBoundingClientRect();
    if (!box.width || !box.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // beyond 2x costs a lot of fill for no visible gain
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    const next = canvas.height / H;
    W = canvas.width / next;
    if (next !== pxScale || !sprites.pipeT) { pxScale = next; buildSprites(); }
    render();
  }

  // ---------------------------------------------------------------- input
  const button = (e) => e.target.closest?.('button');

  document.addEventListener('pointerdown', (e) => {
    audio.unlock();
    if (button(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    action();
  });

  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' && e.code !== 'ArrowUp') return;
    if (button(e)) return; // a focused button handles its own Space
    e.preventDefault();
    if (e.repeat) return;
    audio.unlock();
    action();
  });

  // Double-tap and pinch zoom are blocked for the whole document, menus included.
  // Cancelling touchend also cancels the browser's click, so buttons are clicked by hand.
  document.addEventListener('touchend', (e) => {
    audio.unlock(); // iOS only allows audio from touchend, not touchstart
    if (!e.cancelable) return;
    e.preventDefault();
    const b = button(e), t = e.changedTouches[0];
    if (b && b.contains(document.elementFromPoint(t.clientX, t.clientY))) b.click();
  }, { passive: false });
  document.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  for (const type of ['dblclick', 'gesturestart', 'gesturechange', 'contextmenu']) {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }

  $('restart').addEventListener('click', () => { if (state === 'over' && stateTime > 0.25) startRun(); });

  const syncMute = () => $('mute').setAttribute('aria-pressed', audio.muted);
  $('mute').addEventListener('click', () => {
    audio.setMuted(!audio.muted);
    syncMute();
    $('mute').blur(); // so Space goes back to flapping
  });

  $('share').addEventListener('click', async () => {
    const url = location.origin + location.pathname;
    const text = `I scored ${score} in Flappy Fly! My best is ${best}. Can you beat it?`;
    try {
      if (navigator.share) await navigator.share({ title: 'Flappy Fly', text, url });
      else {
        await navigator.clipboard.writeText(`${text} ${url}`);
        $('share').textContent = 'Copied to clipboard';
      }
    } catch (err) {
      if (err.name !== 'AbortError') $('share').textContent = 'Sharing is not available here';
    }
  });

  document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });
  window.addEventListener('blur', () => setPaused(true));
  new ResizeObserver(resize).observe($('game'));

  // ---------------------------------------------------------------- boot
  $('version').textContent = 'v' + version;
  $('startBest').textContent = best;
  $('honeyTotal').textContent = honeyTotal;
  syncMute();
  resize();
  requestAnimationFrame((now) => { lastFrame = now; frame(now); });
})();
