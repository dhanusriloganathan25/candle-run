(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Constants & Canvas Setup
  // ---------------------------------------------------------------------------
  const TILE_SIZE = 48;
  const COLS = 20;
  const ROWS = 12;
  const WORLD_W = COLS * TILE_SIZE; // 960
  const WORLD_H = ROWS * TILE_SIZE; // 576
  const BEST_SCORE_KEY = "candle_run_best_score";

  const canvas = document.getElementById("game-canvas");
  const ctx = canvas.getContext("2d");

  // Offscreen lighting canvas for crisp dynamic darkness mask
  const lightCanvas = document.createElement("canvas");
  lightCanvas.width = WORLD_W;
  lightCanvas.height = WORLD_H;
  const lightCtx = lightCanvas.getContext("2d");

  // Offscreen static maze cache (rebuilt once per floor instead of 240 tiles every frame)
  const worldCanvas = document.createElement("canvas");
  worldCanvas.width = WORLD_W;
  worldCanvas.height = WORLD_H;
  const worldCtx = worldCanvas.getContext("2d");

  // DOM References
  const ui = {
    floor: document.getElementById("hud-floor"),
    waxGroup: document.getElementById("hud-wax-group"),
    waxBar: document.getElementById("hud-wax-bar"),
    waxBarWrap: document.getElementById("wax-bar-wrap"),
    waxPct: document.getElementById("hud-wax-pct"),
    fuelWarning: document.getElementById("hud-fuel-warning"),
    fuelAlert: document.getElementById("fuel-alert"),
    timerGroup: document.getElementById("hud-timer-group"),
    timerBarWrap: document.getElementById("timer-bar-wrap"),
    timerBar: document.getElementById("hud-timer-bar"),
    timer: document.getElementById("hud-timer"),
    altars: document.getElementById("hud-altars"),
    score: document.getElementById("hud-score"),
    status: document.getElementById("status-message"),
    vignette: document.getElementById("screen-vignette"),
    muteBtn: document.getElementById("btn-mute"),
    pauseBtn: document.getElementById("btn-pause"),
    overlays: {
      menu: document.getElementById("overlay-menu"),
      pause: document.getElementById("overlay-pause"),
      levelclear: document.getElementById("overlay-levelclear"),
      victory: document.getElementById("overlay-victory"),
      gameover: document.getElementById("overlay-gameover"),
    },
    startBtn: document.getElementById("btn-start"),
    resumeBtn: document.getElementById("btn-resume"),
    restartPauseBtn: document.getElementById("btn-restart-pause"),
    nextFloorBtn: document.getElementById("btn-next-floor"),
    playAgainBtn: document.getElementById("btn-play-again"),
    retryBtn: document.getElementById("btn-retry"),
    levelClearTitle: document.getElementById("levelclear-title"),
    levelClearDesc: document.getElementById("levelclear-desc"),
    clearTime: document.getElementById("clear-time"),
    clearFuel: document.getElementById("clear-fuel"),
    clearScore: document.getElementById("clear-score"),
    clearBreakdown: document.getElementById("clear-breakdown"),
    victoryTime: document.getElementById("victory-time"),
    victoryFuel: document.getElementById("victory-fuel"),
    victoryScore: document.getElementById("victory-score"),
    victoryBreakdown: document.getElementById("victory-breakdown"),
    gameOverReason: document.getElementById("gameover-reason"),
    statFloor: document.getElementById("stat-floor"),
    statScore: document.getElementById("stat-score"),
    statBest: document.getElementById("stat-best"),
  };

  // ---------------------------------------------------------------------------
  // Procedural Web Audio (no external assets required)
  // ---------------------------------------------------------------------------
  const AudioSys = {
    ctx: null,
    masterGain: null,
    muted: false,
    droneGain: null,
    flameGain: null,
    heartbeatTimer: 0,
    footstepTimer: 0,
    collisionCooldown: 0,

    unlock() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
        this.startAmbientDrone();
        this.startCandleFlameLoop();
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
    },

    setMuted(flag) {
      this.muted = flag;
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(flag ? 0 : 1, this.ctx.currentTime, 0.08);
      }
      ui.muteBtn.textContent = flag ? "🔇" : "🔊";
      ui.muteBtn.setAttribute("aria-pressed", flag ? "true" : "false");
      ui.muteBtn.title = flag ? "Unmute Sound (M)" : "Mute Sound (M)";
    },

    toggleMute() {
      this.setMuted(!this.muted);
    },

    startAmbientDrone() {
      if (!this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.04, now);

      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(135, now);

      // Slow breathing LFO modulates the horror drone cutoff
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(0.14, now);
      lfoGain.gain.setValueAtTime(42, now);
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);

      const osc1 = this.ctx.createOscillator();
      osc1.type = "sawtooth";
      osc1.frequency.setValueAtTime(46, now);

      const osc2 = this.ctx.createOscillator();
      osc2.type = "triangle";
      osc2.frequency.setValueAtTime(49.1, now);

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);

      osc1.start();
      osc2.start();
      lfo.start();
      this.droneGain = gain;
    },

    startCandleFlameLoop() {
      if (!this.ctx || !this.masterGain) return;
      // Short procedural noise buffer for soft candle hiss/flicker warmth
      const len = Math.floor(this.ctx.sampleRate * 1.5);
      const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        const crackle = Math.random() > 0.996 ? (Math.random() * 2 - 1) * 0.9 : 0;
        data[i] = (Math.random() * 2 - 1) * 0.14 + crackle;
      }

      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const bandpass = this.ctx.createBiquadFilter();
      bandpass.type = "bandpass";
      bandpass.frequency.setValueAtTime(980, this.ctx.currentTime);
      bandpass.Q.setValueAtTime(1.1, this.ctx.currentTime);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.018, this.ctx.currentTime);

      source.connect(bandpass);
      bandpass.connect(gain);
      gain.connect(this.masterGain);
      source.start();
      this.flameGain = gain;
    },

    updateCandleFlame(waxRatio, active) {
      if (!this.flameGain || !this.ctx) return;
      const target = active && waxRatio > 0 ? 0.008 + waxRatio * 0.022 : 0;
      this.flameGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.12);
    },

    playTone(freqStart, freqEnd, duration, type = "sine", volume = 0.08) {
      if (this.muted || !this.ctx || !this.masterGain) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);

      gain.gain.setValueAtTime(volume, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    },

    playFootstep(sprinting) {
      if (this.muted || !this.ctx) return;
      const jitter = 0.88 + Math.random() * 0.24;
      this.playTone(
        (sprinting ? 115 : 88) * jitter,
        42,
        sprinting ? 0.07 : 0.085,
        "triangle",
        sprinting ? 0.065 : 0.042
      );
    },

    playWallBump() {
      if (this.muted || !this.ctx || this.collisionCooldown > 0) return;
      this.collisionCooldown = 0.28;
      this.playTone(105, 44, 0.09, "sine", 0.065);
    },

    playPickup() {
      this.playTone(520, 880, 0.16, "triangle", 0.08);
    },

    playIgnite() {
      this.playTone(190, 620, 0.28, "sawtooth", 0.07);
      this.playTone(390, 780, 0.35, "sine", 0.07);
    },

    playFlare() {
      this.playTone(280, 90, 0.4, "triangle", 0.11);
      this.playTone(620, 180, 0.28, "sine", 0.06);
    },

    playHeartbeat() {
      this.playTone(64, 34, 0.14, "sine", 0.1);
      setTimeout(() => this.playTone(56, 30, 0.18, "sine", 0.08), 140);
    },

    playGateOpen() {
      this.playTone(120, 260, 0.55, "sawtooth", 0.08);
    },

    playLevelComplete() {
      this.playTone(220, 220, 0.4, "triangle", 0.075);
      setTimeout(() => this.playTone(277.2, 277.2, 0.45, "triangle", 0.075), 110);
      setTimeout(() => this.playTone(329.6, 332, 0.7, "sine", 0.09), 220);
    },

    playGameOver() {
      this.playTone(196, 48, 0.85, "sawtooth", 0.12);
      setTimeout(() => this.playTone(130, 34, 0.9, "triangle", 0.09), 180);
    },
  };

  // ---------------------------------------------------------------------------
  // Handcrafted Catacomb Floor Layouts (20 x 12)
  // Legend:
  //   # = Stone wall
  //   . = Floor
  //   P = Player spawn
  //   S = Stalker spawn
  //   A = Altar brazier
  //   W = Wax shard
  //   E = Exit gate
  // ---------------------------------------------------------------------------
  const LEVELS = [
    // Level 1: Beginner-friendly dark maze with clear pathways, nearby wax, 2 altars, minimal hazard
    [
      "####################",
      "#P..W....#.........#",
      "#.##.###.#.#####.#.#",
      "#.#..#...#.#...#.#.#",
      "#.#.##.#.#.#.A.#.#.#",
      "#......#...#...#...#",
      "#.####.#####.###.#.#",
      "#...W#.....#.....#.#",
      "#.##.#.###.###.#.#.#",
      "#.#..#..A#..W..#..E#",
      "#.#S.#...#.....#...#",
      "####################",
    ],
    // Level 2: Complex narrow labyrinth with extra dead ends, 4 altars, and darker atmosphere
    [
      "####################",
      "#P.#...#..W.#.#...E#",
      "#..#.#.##.#.#.#.##.#",
      "##.#.#..#.#A#.#..#.#",
      "#W.#.##.#.#.#.##.#.#",
      "#..#..#...#W..#..#.#",
      "#.###.###.#.#.##.#.#",
      "#.#A..#...#.#..#...#",
      "#.#.#.#.#.#.##.###.#",
      "#...#...#.#..A..S.A#",
      "##.###.##.#####..#.#",
      "####################",
    ],
    [
      "####################",
      "#E#...W...#...W...P#",
      "#.#.###.#.#.#.###.##",
      "#...#A..#...#..A#..#",
      "###.#.#.#####.#.#.##",
      "#W..#.#...#...#.#.W#",
      "#.##..###.#.###..#.#",
      "#..A#.....#.....#A.#",
      "###.#.#.#####.#.#.##",
      "#...#..S..#..W..#..#",
      "#A..#...#...#...#..#",
      "####################",
    ],
  ];

  // Fixed countdown time limits (seconds) for timed floors
  const LEVEL_TIME_LIMITS = {
    2: 90,
  };

  // Controlled shifting stone slabs per floor (never permanently seal any route)
  const LEVEL_MOVING_WALLS = {
    2: [
      { fromCol: 4, fromRow: 1, toCol: 6, toRow: 1, wait: 3.6, warn: 0.8, slide: 1.0, phase: 0.0 },
      { fromCol: 9, fromRow: 3, toCol: 9, toRow: 5, wait: 4.0, warn: 0.8, slide: 1.0, phase: 1.6 },
      { fromCol: 5, fromRow: 9, toCol: 7, toRow: 9, wait: 3.8, warn: 0.8, slide: 1.0, phase: 2.8 },
      { fromCol: 13, fromRow: 1, toCol: 13, toRow: 3, wait: 4.2, warn: 0.8, slide: 1.0, phase: 0.9 },
    ],
  };

  // ---------------------------------------------------------------------------
  // Game State
  // ---------------------------------------------------------------------------
  const state = {
    mode: "menu", // menu | playing | paused | levelclear | gameover
    floor: 1,
    score: 0,
    bestScore: Number(localStorage.getItem(BEST_SCORE_KEY) || 0),
    time: 0,
    elapsedTime: 0,
    floorStartTime: 0,
    levelTimeRemaining: null,
    floorFade: 0,
    lowWaxWarned: false,
    shake: 0,
    flareWave: null,
    grid: [],
    floorDetails: [],
    altars: [],
    waxPickups: [],
    movingWalls: [],
    particles: [],
    noiseRings: [],
    spawnPoint: { x: TILE_SIZE * 1.5, y: TILE_SIZE * 1.5 },
    exitGate: { x: 0, y: 0, width: 36, height: 40, open: false, sealedHintTimer: 0 },
    player: {
      x: TILE_SIZE * 1.5,
      y: TILE_SIZE * 1.5,
      vx: 0,
      vy: 0,
      width: 28,
      height: 36,
      radius: 12,
      speed: 122,
      sprintSpeed: 185,
      facing: 1, // 1 = right, -1 = left
      walkCycle: 0,
      moving: false,
      wax: 100,
      maxWax: 100,
      flameLagX: 0,
      flameLagY: 0,
      sprinting: false,
      flareCooldown: 0,
      noiseTimer: 0,
    },
    stalker: {
      x: WORLD_W - TILE_SIZE * 2,
      y: WORLD_H - TILE_SIZE * 2,
      radius: 15,
      vx: 0,
      vy: 0,
      stunTimer: 0,
      chasing: false,
      targetX: WORLD_W / 2,
      targetY: WORLD_H / 2,
      wanderTimer: 0,
      eyePulse: 0,
      lastHeardX: null,
      lastHeardY: null,
      heardTimer: 0,
    },
    keys: new Set(),
    dustMotes: [],
    dangerLevel: 0,
    statusTimer: 0,
  };

  // Seed drifting ambient dust motes
  for (let i = 0; i < 42; i++) {
    state.dustMotes.push({
      x: Math.random() * WORLD_W,
      y: Math.random() * WORLD_H,
      vx: (Math.random() - 0.5) * 14,
      vy: (Math.random() - 0.5) * 10 - 3,
      size: 0.8 + Math.random() * 1.8,
      alpha: 0.15 + Math.random() * 0.35,
      phase: Math.random() * Math.PI * 2,
    });
  }

  // Lightweight fixed pool of drifting dark fog banks for eerie corridor depth
  const fogBanks = Array.from({ length: 6 }, (_, i) => ({
    x: (i / 6) * WORLD_W + Math.random() * 120,
    y: (i % 3) * (WORLD_H / 2.6) + 80,
    vx: 8 + (i % 3) * 4,
    vy: (i % 2 === 0 ? 1 : -1) * (2.5 + (i % 3)),
    radius: 130 + (i % 3) * 45,
    alpha: 0.08 + (i % 2) * 0.04,
  }));

  // ---------------------------------------------------------------------------
  // Utility Helpers
  // ---------------------------------------------------------------------------
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function dist(x1, y1, x2, y2) {
    return Math.hypot(x2 - x1, y2 - y1);
  }

  function isWallTile(col, row) {
    if (row < 0 || row >= ROWS || col < 0 || col >= COLS) return true;
    return state.grid[row][col] === "#";
  }

  function setStatus(msg, duration = 3.0) {
    ui.status.textContent = msg;
    state.statusTimer = duration;
  }

  function setOverlay(activeKey) {
    Object.entries(ui.overlays).forEach(([key, el]) => {
      el.classList.toggle("is-visible", key === activeKey);
    });
  }

  // Cached last HUD strings/flags to avoid redundant DOM writes each frame
  const hudCache = {
    floor: "",
    waxPct: "",
    waxWidth: "",
    waxState: "",
    altars: "",
    score: "",
    timerText: "",
    timerWidth: "",
    timerUrgent: null,
    hasTimer: null,
    critical: null,
  };

  function updateHUD() {
    const litCount = state.altars.filter((a) => a.lit).length;
    const exactPct = clamp((state.player.wax / state.player.maxWax) * 100, 0, 100);
    const displayPct = Math.round(exactPct);
    const isCritical = state.mode === "playing" && exactPct > 0 && exactPct <= 15;
    const isLow = exactPct > 15 && exactPct <= 25;
    const waxState = exactPct <= 15 ? "crit" : isLow ? "low" : "ok";

    const floorText = `${state.floor} / ${TOTAL_LEVELS}`;
    if (hudCache.floor !== floorText) {
      hudCache.floor = floorText;
      ui.floor.textContent = floorText;
    }

    const waxPctText = `${displayPct}%`;
    if (hudCache.waxPct !== waxPctText) {
      hudCache.waxPct = waxPctText;
      ui.waxPct.textContent = waxPctText;
      ui.waxBarWrap.setAttribute("aria-valuenow", String(displayPct));
    }

    const waxWidth = `${exactPct.toFixed(1)}%`;
    if (hudCache.waxWidth !== waxWidth) {
      hudCache.waxWidth = waxWidth;
      ui.waxBar.style.width = waxWidth;
    }

    if (hudCache.waxState !== waxState) {
      hudCache.waxState = waxState;
      ui.waxBar.classList.toggle("is-low", isLow);
      ui.waxBar.classList.toggle("is-critical", exactPct <= 15);
      ui.waxGroup.classList.toggle("is-low", isLow);
      ui.waxGroup.classList.toggle("is-critical", exactPct <= 15);
      ui.fuelWarning.textContent = exactPct <= 15 ? "CRITICAL" : isLow ? "LOW" : "";
    }

    if (hudCache.critical !== isCritical) {
      hudCache.critical = isCritical;
      ui.fuelAlert.classList.toggle("is-visible", isCritical);
      ui.vignette.classList.toggle("is-fuel-critical", isCritical);
    }

    const altarsText = `${litCount} / ${state.altars.length}`;
    if (hudCache.altars !== altarsText) {
      hudCache.altars = altarsText;
      ui.altars.textContent = altarsText;
    }

    const scoreText = String(state.score);
    if (hudCache.score !== scoreText) {
      hudCache.score = scoreText;
      ui.score.textContent = scoreText;
    }

    const hasTimer = typeof state.levelTimeRemaining === "number";
    if (hudCache.hasTimer !== hasTimer) {
      hudCache.hasTimer = hasTimer;
      ui.timerGroup.classList.toggle("is-hidden", !hasTimer);
    }
    if (hasTimer) {
      const limit = LEVEL_TIME_LIMITS[state.floor] || 90;
      const rem = Math.max(0, state.levelTimeRemaining);
      const timerSec = Math.ceil(rem);
      const timerText = formatTime(timerSec);
      const timerWidth = `${clamp((rem / limit) * 100, 0, 100).toFixed(1)}%`;
      const isUrgent = rem <= 15;

      if (hudCache.timerText !== timerText) {
        hudCache.timerText = timerText;
        ui.timer.textContent = timerText;
        ui.timerBarWrap.setAttribute("aria-valuemax", String(limit));
        ui.timerBarWrap.setAttribute("aria-valuenow", String(timerSec));
      }
      if (hudCache.timerWidth !== timerWidth) {
        hudCache.timerWidth = timerWidth;
        ui.timerBar.style.width = timerWidth;
      }
      if (hudCache.timerUrgent !== isUrgent) {
        hudCache.timerUrgent = isUrgent;
        ui.timerGroup.classList.toggle("is-urgent", isUrgent);
      }
    } else if (hudCache.timerUrgent) {
      hudCache.timerUrgent = false;
      ui.timerGroup.classList.remove("is-urgent");
    }
  }

  // ---------------------------------------------------------------------------
  // Level Loader
  // ---------------------------------------------------------------------------
  function loadFloor(floorNum) {
    const template = LEVELS[(floorNum - 1) % LEVELS.length];
    state.grid = [];
    state.floorDetails = [];
    state.altars = [];
    state.waxPickups = [];
    state.movingWalls = [];
    state.particles = [];
    state.noiseRings = [];
    state.flareWave = null;
    state.dangerLevel = 0;

    for (let r = 0; r < ROWS; r++) {
      const rowArr = [];
      const detailRow = [];
      for (let c = 0; c < COLS; c++) {
        const ch = template[r][c];
        const cx = c * TILE_SIZE + TILE_SIZE / 2;
        const cy = r * TILE_SIZE + TILE_SIZE / 2;

        rowArr.push(ch === "#" ? "#" : ".");
        // Deterministic subtle floor texture variation
        const seed = (r * 37 + c * 17 + floorNum * 13) % 100;
        detailRow.push({
          shade: (seed % 11) - 5,
          crack: seed < 18,
          moss: seed > 84,
        });

        if (ch === "P") {
          state.spawnPoint = { x: cx, y: cy };
          state.player.x = cx;
          state.player.y = cy;
          state.player.vx = 0;
          state.player.vy = 0;
          state.player.facing = 1;
          state.player.walkCycle = 0;
          state.player.moving = false;
          state.player.flareCooldown = 0;
          state.player.flameLagX = 0;
          state.player.flameLagY = 0;
        } else if (ch === "S") {
          state.stalker.x = cx;
          state.stalker.y = cy;
          state.stalker.vx = 0;
          state.stalker.vy = 0;
          state.stalker.stunTimer = floorNum === 1 ? 3.2 : 1.2;
          state.stalker.chasing = false;
          state.stalker.lastHeardX = null;
          state.stalker.lastHeardY = null;
          state.stalker.heardTimer = 0;
          state.stalker.targetX = cx;
          state.stalker.targetY = cy;
        } else if (ch === "A") {
          state.altars.push({ x: cx, y: cy, lit: false, pulse: Math.random() * Math.PI * 2 });
        } else if (ch === "W") {
          state.waxPickups.push({ x: cx, y: cy, taken: false, bob: Math.random() * Math.PI * 2 });
        } else if (ch === "E") {
          state.exitGate = { x: cx, y: cy, width: 36, height: 40, open: false, sealedHintTimer: 0 };
        }
      }
      state.grid.push(rowArr);
      state.floorDetails.push(detailRow);
    }

    // Spawn movable shifting walls for floors that define them (e.g., Level 2)
    const wallDefs = LEVEL_MOVING_WALLS[floorNum] || [];
    for (const def of wallDefs) {
      const fromX = def.fromCol * TILE_SIZE;
      const fromY = def.fromRow * TILE_SIZE;
      const toX = def.toCol * TILE_SIZE;
      const toY = def.toRow * TILE_SIZE;
      state.movingWalls.push({
        fromX,
        fromY,
        toX,
        toY,
        x: fromX,
        y: fromY,
        wait: def.wait,
        warn: def.warn,
        slide: def.slide,
        timer: def.phase,
        warning: false,
        moving: false,
        trembleX: 0,
        trembleY: 0,
      });
    }

    // Pre-render the static stone maze onto an offscreen canvas for smooth 60fps performance
    bakeWorldCanvas();

    // Smooth atmospheric fade-in when entering a floor
    state.floorFade = 0.85;

    // Reset per-floor completion timer, low-fuel warning flag, and fixed countdown limit (Level 2 = 90s)
    state.floorStartTime = state.elapsedTime;
    state.lowWaxWarned = false;
    state.levelTimeRemaining = Object.prototype.hasOwnProperty.call(LEVEL_TIME_LIMITS, floorNum)
      ? LEVEL_TIME_LIMITS[floorNum]
      : null;
    state.player.wax = floorNum === 1 ? 100 : Math.min(100, Math.max(70, state.player.wax + 35));
    if (floorNum === 1) {
      setStatus(
        `Floor 1: Move with WASD/Arrows, grab wax for fuel, light all ${state.altars.length} altars, then reach the exit door.`,
        8.0
      );
    } else if (floorNum === 2) {
      setStatus(
        `Floor 2: Beware the shifting stone walls! Light all ${state.altars.length} altars to open the exit door.`,
        6.5
      );
    } else {
      setStatus(`Floor ${floorNum}: Ignite all ${state.altars.length} altars to open the exit gate.`, 4.5);
    }
    updateHUD();
  }

  function startNewGame() {
    AudioSys.unlock();
    // Full clean reset: position, fuel, timers, score, level progress, effects & audio timers
    state.floor = 1;
    state.score = 0;
    state.elapsedTime = 0;
    state.floorStartTime = 0;
    state.levelTimeRemaining = null;
    state.lowWaxWarned = false;
    state.shake = 0;
    state.dangerLevel = 0;
    state.keys.clear();

    state.player.wax = state.player.maxWax;
    state.player.sprinting = false;
    state.player.noiseTimer = 0;
    state.player.flareCooldown = 0;

    AudioSys.heartbeatTimer = 0;
    AudioSys.footstepTimer = 0;
    AudioSys.collisionCooldown = 0;

    ui.vignette.classList.remove("is-danger", "is-fuel-critical");
    ui.fuelAlert.classList.remove("is-visible");

    ui.pauseBtn.textContent = "❚❚";
    ui.pauseBtn.setAttribute("aria-pressed", "false");
    ui.pauseBtn.title = "Pause Game (Esc / P)";

    loadFloor(1);
    state.mode = "playing";
    lastTime = 0; // avoid dt jump on the first frame after restart
    setOverlay(null);
    updateHUD();
    ensureLoopRunning();
  }

  function togglePause() {
    if (state.mode === "playing") {
      state.mode = "paused";
      state.keys.clear();
      state.player.vx = 0;
      state.player.vy = 0;
      state.player.sprinting = false;
      state.player.moving = false;
      ui.pauseBtn.textContent = "▶";
      ui.pauseBtn.setAttribute("aria-pressed", "true");
      ui.pauseBtn.title = "Resume Game (Esc / P)";
      setOverlay("pause");
    } else if (state.mode === "paused") {
      state.mode = "playing";
      lastTime = 0; // prevent delta-time jump on resume
      ui.pauseBtn.textContent = "❚❚";
      ui.pauseBtn.setAttribute("aria-pressed", "false");
      ui.pauseBtn.title = "Pause Game (Esc / P)";
      setOverlay(null);
    }
  }

  const TOTAL_LEVELS = 2;

  function triggerGameOver(reason) {
    if (state.mode === "gameover" || state.mode === "victory") return;
    state.mode = "gameover";
    state.keys.clear();
    state.shake = 14;
    ui.fuelAlert.classList.remove("is-visible");
    ui.vignette.classList.remove("is-fuel-critical");
    AudioSys.playGameOver();

    if (state.score > state.bestScore) {
      state.bestScore = state.score;
      localStorage.setItem(BEST_SCORE_KEY, String(state.bestScore));
    }

    ui.gameOverReason.textContent = reason;
    ui.statFloor.textContent = String(state.floor);
    ui.statScore.textContent = String(state.score);
    ui.statBest.textContent = String(state.bestScore);
    ui.vignette.classList.add("is-danger");
    setOverlay("gameover");
  }

  // ---------------------------------------------------------------------------
  // Collision & Line of Sight
  // ---------------------------------------------------------------------------
  function resolveCircleVsRect(entity, rx, ry, rw, rh) {
    const r = entity.radius;
    const closestX = clamp(entity.x, rx, rx + rw);
    const closestY = clamp(entity.y, ry, ry + rh);
    let dx = entity.x - closestX;
    let dy = entity.y - closestY;
    const dSq = dx * dx + dy * dy;

    if (dSq >= r * r) return false;

    let nx = 0;
    let ny = 0;
    let overlap = 0;

    if (dSq > 0.000001) {
      const d = Math.sqrt(dSq);
      nx = dx / d;
      ny = dy / d;
      overlap = r - d;
    } else {
      // Center is strictly inside the rect: push out along the shallowest axis
      const distLeft = entity.x - rx;
      const distRight = rx + rw - entity.x;
      const distTop = entity.y - ry;
      const distBottom = ry + rh - entity.y;
      const minDist = Math.min(distLeft, distRight, distTop, distBottom);

      if (minDist === distLeft) {
        nx = -1;
        overlap = distLeft + r;
      } else if (minDist === distRight) {
        nx = 1;
        overlap = distRight + r;
      } else if (minDist === distTop) {
        ny = -1;
        overlap = distTop + r;
      } else {
        ny = 1;
        overlap = distBottom + r;
      }
    }

    entity.x += nx * overlap;
    entity.y += ny * overlap;

    // Remove only the velocity component pointing into the wall so sliding stays smooth
    if (typeof entity.vx === "number" && typeof entity.vy === "number") {
      const vn = entity.vx * nx + entity.vy * ny;
      if (vn < 0) {
        entity.vx -= vn * nx;
        entity.vy -= vn * ny;
      }
    }
    return true;
  }

  function resolveCircleVsCircle(entity, ox, oy, oRadius) {
    const minSep = entity.radius + oRadius;
    const dx = entity.x - ox;
    const dy = entity.y - oy;
    const dSq = dx * dx + dy * dy;
    if (dSq >= minSep * minSep) return false;

    const d = Math.sqrt(dSq);
    const nx = d > 0.0001 ? dx / d : 1;
    const ny = d > 0.0001 ? dy / d : 0;
    const overlap = minSep - d;

    entity.x += nx * overlap;
    entity.y += ny * overlap;

    if (typeof entity.vx === "number" && typeof entity.vy === "number") {
      const vn = entity.vx * nx + entity.vy * ny;
      if (vn < 0) {
        entity.vx -= vn * nx;
        entity.vy -= vn * ny;
      }
    }
    return true;
  }

  function resolveWallCollision(entity) {
    const r = entity.radius;

    // Multiple passes ensure clean corner separation when touching two walls at once
    for (let pass = 0; pass < 2; pass++) {
      // Clamp inside outer maze/canvas boundaries
      if (entity.x < r) {
        entity.x = r;
        if (entity.vx < 0) entity.vx = 0;
      } else if (entity.x > WORLD_W - r) {
        entity.x = WORLD_W - r;
        if (entity.vx > 0) entity.vx = 0;
      }
      if (entity.y < r) {
        entity.y = r;
        if (entity.vy < 0) entity.vy = 0;
      } else if (entity.y > WORLD_H - r) {
        entity.y = WORLD_H - r;
        if (entity.vy > 0) entity.vy = 0;
      }

      const minCol = Math.floor((entity.x - r) / TILE_SIZE) - 1;
      const maxCol = Math.floor((entity.x + r) / TILE_SIZE) + 1;
      const minRow = Math.floor((entity.y - r) / TILE_SIZE) - 1;
      const maxRow = Math.floor((entity.y + r) / TILE_SIZE) + 1;

      for (let row = minRow; row <= maxRow; row++) {
        for (let col = minCol; col <= maxCol; col++) {
          if (!isWallTile(col, row)) continue;
          const hit = resolveCircleVsRect(entity, col * TILE_SIZE, row * TILE_SIZE, TILE_SIZE, TILE_SIZE);
          if (hit && entity === state.player && (Math.abs(entity.vx) > 25 || Math.abs(entity.vy) > 25)) {
            AudioSys.playWallBump();
          }
        }
      }

      // Dynamic shifting maze walls (smoothly push player/stalker out so no one gets trapped)
      for (const mw of state.movingWalls) {
        const hit = resolveCircleVsRect(entity, mw.x, mw.y, TILE_SIZE, TILE_SIZE);
        if (hit && entity === state.player && mw.moving) {
          AudioSys.playWallBump();
        }
      }

      // Treat stone altar braziers as solid circular obstacles (lightable within reach)
      for (const altar of state.altars) {
        resolveCircleVsCircle(entity, altar.x, altar.y, 11);
      }
    }
  }

  // Sub-stepped movement prevents tunneling through narrow walls in any direction
  function moveWithCollision(entity, dx, dy) {
    const maxMove = Math.max(Math.abs(dx), Math.abs(dy));
    const steps = Math.max(1, Math.ceil(maxMove / 4));
    const stepX = dx / steps;
    const stepY = dy / steps;

    for (let i = 0; i < steps; i++) {
      entity.x += stepX;
      entity.y += stepY;
      resolveWallCollision(entity);
    }
  }

  function hasLineOfSight(x1, y1, x2, y2) {
    const steps = Math.ceil(dist(x1, y1, x2, y2) / 14);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const sx = x1 + (x2 - x1) * t;
      const sy = y1 + (y2 - y1) * t;
      if (isWallTile(Math.floor(sx / TILE_SIZE), Math.floor(sy / TILE_SIZE))) {
        return false;
      }
      for (const mw of state.movingWalls) {
        if (sx >= mw.x && sx <= mw.x + TILE_SIZE && sy >= mw.y && sy <= mw.y + TILE_SIZE) {
          return false;
        }
      }
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Particles & Effects
  // ---------------------------------------------------------------------------
  const MAX_PARTICLES = 140;

  function spawnEmber(x, y, color = "#ffbe55", speed = 28, life = 0.55, size = 2.2) {
    if (state.particles.length >= MAX_PARTICLES) return;
    const angle = Math.random() * Math.PI * 2;
    state.particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed * (0.4 + Math.random() * 0.6),
      vy: Math.sin(angle) * speed * (0.4 + Math.random() * 0.6) - 18,
      life,
      maxLife: life,
      size,
      color,
    });
  }

  function triggerFlare() {
    if (AudioSys.collisionCooldown > 0) {
      AudioSys.collisionCooldown = Math.max(0, AudioSys.collisionCooldown - dt);
    }
    AudioSys.updateCandleFlame(clamp(state.player.wax / state.player.maxWax, 0, 1), state.mode === "playing");

    if (state.mode !== "playing") return;
    if (state.player.flareCooldown > 0 || state.player.wax <= 8) return;

    state.player.wax = Math.max(0, state.player.wax - 8);
    state.player.flareCooldown = 1.6;
    state.shake = Math.max(state.shake, 7);
    state.flareWave = {
      x: state.player.x,
      y: state.player.y,
      radius: 16,
      maxRadius: 270,
      alpha: 1,
    };
    AudioSys.playFlare();

    for (let i = 0; i < 26; i++) {
      spawnEmber(state.player.x, state.player.y, i % 2 ? "#ffd980" : "#ff7e29", 95, 0.7, 2.8);
    }

    // Repel / stun The Hollow if caught in flare radius
    const dToStalker = dist(state.player.x, state.player.y, state.stalker.x, state.stalker.y);
    if (dToStalker < 250) {
      state.stalker.stunTimer = 2.2;
      const angle = Math.atan2(state.stalker.y - state.player.y, state.stalker.x - state.player.x);
      state.stalker.vx = Math.cos(angle) * 180;
      state.stalker.vy = Math.sin(angle) * 180;
      state.score += 25;
      setStatus("Your flare pushed the shadow back!", 2.4);
    }
  }

  // ---------------------------------------------------------------------------
  // Input Listeners
  // ---------------------------------------------------------------------------
  window.addEventListener("keydown", (e) => {
    const code = e.code;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(code)) {
      e.preventDefault();
    }
    state.keys.add(code);

    if (code === "KeyP" || code === "Escape") {
      if (state.mode === "playing" || state.mode === "paused") {
        togglePause();
      }
    } else if (code === "KeyM") {
      AudioSys.toggleMute();
    } else if (code === "Space" && state.mode === "playing") {
      triggerFlare();
    } else if (code === "Enter") {
      if (state.mode === "menu" || state.mode === "gameover" || state.mode === "victory") startNewGame();
      else if (state.mode === "levelclear") advanceFloor();
    }
  });

  window.addEventListener("keyup", (e) => {
    state.keys.delete(e.code);
  });

  // Prevent stuck movement keys if the window loses focus
  window.addEventListener("blur", () => {
    state.keys.clear();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) state.keys.clear();
  });

  ui.startBtn.addEventListener("click", startNewGame);
  ui.retryBtn.addEventListener("click", startNewGame);
  ui.playAgainBtn.addEventListener("click", startNewGame);
  ui.pauseBtn.addEventListener("click", togglePause);
  ui.resumeBtn.addEventListener("click", togglePause);
  ui.restartPauseBtn.addEventListener("click", startNewGame);
  ui.muteBtn.addEventListener("click", () => AudioSys.toggleMute());

  function advanceFloor() {
    if (state.mode !== "levelclear") return;
    state.floor += 1;
    state.keys.clear();
    loadFloor(state.floor);
    state.mode = "playing";
    lastTime = 0; // avoid delta-time spike entering next level
    setOverlay(null);
    updateHUD();
  }

  ui.nextFloorBtn.addEventListener("click", advanceFloor);

  // ---------------------------------------------------------------------------
  // Simulation Update
  // ---------------------------------------------------------------------------
  function updatePlayer(dt) {
    const p = state.player;
    let ix = 0;
    let iy = 0;
    if (state.keys.has("KeyW") || state.keys.has("ArrowUp")) iy -= 1;
    if (state.keys.has("KeyS") || state.keys.has("ArrowDown")) iy += 1;
    if (state.keys.has("KeyA") || state.keys.has("ArrowLeft")) ix -= 1;
    if (state.keys.has("KeyD") || state.keys.has("ArrowRight")) ix += 1;

    const moving = ix !== 0 || iy !== 0;
    p.moving = moving;
    if (moving) {
      const len = Math.hypot(ix, iy);
      ix /= len;
      iy /= len;
      if (ix > 0.05) p.facing = 1;
      else if (ix < -0.05) p.facing = -1;
    }

    p.sprinting = moving && (state.keys.has("ShiftLeft") || state.keys.has("ShiftRight"));
    const speed = p.sprinting ? p.sprintSpeed : p.speed;

    const targetVx = ix * speed;
    const targetVy = iy * speed;
    const accel = moving ? 12 : 14;
    p.vx += (targetVx - p.vx) * Math.min(1, accel * dt);
    p.vy += (targetVy - p.vy) * Math.min(1, accel * dt);
    if (!moving && Math.abs(p.vx) < 0.5) p.vx = 0;
    if (!moving && Math.abs(p.vy) < 0.5) p.vy = 0;

    moveWithCollision(p, p.vx * dt, p.vy * dt);

    if (moving) {
      p.walkCycle += dt * (p.sprinting ? 14 : 9);
      AudioSys.footstepTimer -= dt;
      if (AudioSys.footstepTimer <= 0) {
        AudioSys.playFootstep(p.sprinting);
        AudioSys.footstepTimer = p.sprinting ? 0.24 : 0.38;
      }
    } else {
      p.walkCycle = 0;
      AudioSys.footstepTimer = 0.08;
    }

    // Flame trails opposite to velocity
    p.flameLagX += (-p.vx * 0.03 - p.flameLagX) * Math.min(1, 10 * dt);
    p.flameLagY += (-p.vy * 0.03 - p.flameLagY) * Math.min(1, 10 * dt);

    if (p.flareCooldown > 0) p.flareCooldown -= dt;

    // Candle fuel drain based on elapsed gameplay time (gentle on Level 1, faster when sprinting or deeper)
    const drainBase = state.floor === 1 ? 1.15 : 1.65 + (state.floor - 2) * 0.25;
    const drainRate = p.sprinting ? drainBase * 1.9 : drainBase;
    p.wax = clamp(p.wax - drainRate * dt, 0, p.maxWax);

    if (!state.lowWaxWarned && p.wax <= 25 && p.wax > 0) {
      state.lowWaxWarned = true;
      setStatus("Warning: Your candle fuel is running dangerously low!", 3.2);
    } else if (state.lowWaxWarned && p.wax > 35) {
      state.lowWaxWarned = false;
    }

    // Noise ring when sprinting alerts The Hollow
    if (p.sprinting) {
      p.noiseTimer -= dt;
      if (p.noiseTimer <= 0) {
        p.noiseTimer = 0.42;
        state.noiseRings.push({ x: p.x, y: p.y, radius: 10, maxRadius: 150, alpha: 0.45 });
        state.stalker.lastHeardX = p.x;
        state.stalker.lastHeardY = p.y;
        state.stalker.heardTimer = 3.2;
      }
    }

    // Candle embers spawn right from the attached flame tip
    const candleAnchor = getCandleAnchor();
    if (Math.random() < (p.sprinting ? 0.55 : 0.24)) {
      spawnEmber(candleAnchor.flameX, candleAnchor.flameY - 2, p.wax < 25 ? "#ff6833" : "#ffc55a", 16, 0.45, 1.8);
    }

    if (p.wax <= 0) {
      p.wax = 0;
      updateHUD();
      triggerGameOver("YOUR CANDLE FUEL RAN OUT");
    }
  }

  function pickRandomFloorSpot() {
    for (let i = 0; i < 40; i++) {
      const c = 1 + Math.floor(Math.random() * (COLS - 2));
      const r = 1 + Math.floor(Math.random() * (ROWS - 2));
      if (!isWallTile(c, r)) {
        return { x: c * TILE_SIZE + TILE_SIZE / 2, y: r * TILE_SIZE + TILE_SIZE / 2 };
      }
    }
    return { x: WORLD_W / 2, y: WORLD_H / 2 };
  }

  function updateStalker(dt) {
    const s = state.stalker;
    const p = state.player;
    s.eyePulse += dt * 4.2;

    if (s.stunTimer > 0) {
      s.stunTimer -= dt;
      moveWithCollision(s, s.vx * dt, s.vy * dt);
      s.vx *= Math.pow(0.08, dt);
      s.vy *= Math.pow(0.08, dt);
      s.chasing = false;
      return;
    }

    const dToPlayer = dist(s.x, s.y, p.x, p.y);
    const seesPlayer = dToPlayer < 230 && hasLineOfSight(s.x, s.y, p.x, p.y);

    if (seesPlayer) {
      s.chasing = true;
      s.targetX = p.x;
      s.targetY = p.y;
    } else if (s.heardTimer > 0 && s.lastHeardX !== null) {
      s.heardTimer -= dt;
      s.chasing = true;
      s.targetX = s.lastHeardX;
      s.targetY = s.lastHeardY;
    } else {
      s.chasing = false;
      s.wanderTimer -= dt;
      if (s.wanderTimer <= 0 || dist(s.x, s.y, s.targetX, s.targetY) < 28) {
        const spot = pickRandomFloorSpot();
        s.targetX = spot.x;
        s.targetY = spot.y;
        s.wanderTimer = 3.5 + Math.random() * 2.5;
      }
    }

    const angle = Math.atan2(s.targetY - s.y, s.targetX - s.x);
    const baseSpeed = state.floor === 1 ? 40 : 58 + (state.floor - 2) * 10;
    const speed = s.chasing ? baseSpeed + 28 : baseSpeed;

    s.vx = Math.cos(angle) * speed;
    s.vy = Math.sin(angle) * speed;
    moveWithCollision(s, s.vx * dt, s.vy * dt);

    // Subtle repulsion from lit altar braziers
    for (const altar of state.altars) {
      if (!altar.lit) continue;
      const d = dist(s.x, s.y, altar.x, altar.y);
      if (d < 54 && d > 0.1) {
        const push = (54 - d) * 3.5 * dt;
        s.x += ((s.x - altar.x) / d) * push;
        s.y += ((s.y - altar.y) / d) * push;
      }
    }

    // Danger feedback & heartbeat
    state.dangerLevel = clamp(1 - (dToPlayer - 40) / 210, 0, 1);
    ui.vignette.classList.toggle("is-danger", state.dangerLevel > 0.45);

    if (state.dangerLevel > 0.25) {
      AudioSys.heartbeatTimer -= dt;
      if (AudioSys.heartbeatTimer <= 0) {
        AudioSys.playHeartbeat();
        AudioSys.heartbeatTimer = clamp(1.15 - state.dangerLevel * 0.72, 0.36, 1.15);
      }
    }

    if (dToPlayer < s.radius + p.radius - 3) {
      triggerGameOver("THE HOLLOW CAUGHT YOU");
    }
  }

  function updateInteractions() {
    const p = state.player;

    // Wax pickups
    for (const w of state.waxPickups) {
      if (w.taken) continue;
      if (dist(p.x, p.y, w.x, w.y) < 26) {
        w.taken = true;
        p.wax = Math.min(p.maxWax, p.wax + 30);
        state.score += 50;
        AudioSys.playPickup();
        setStatus("Wax shard collected (+30% flame).", 2.2);
        for (let i = 0; i < 12; i++) spawnEmber(w.x, w.y, "#ffe08a", 45, 0.5, 2.2);
      }
    }

    // Altars
    let litCount = 0;
    for (const altar of state.altars) {
      if (altar.lit) {
        litCount++;
        if (Math.random() < 0.18) {
          spawnEmber(altar.x + (Math.random() - 0.5) * 10, altar.y - 6, "#ffae42", 22, 0.55, 2.0);
        }
        continue;
      }
      if (dist(p.x, p.y, altar.x, altar.y) < 34) {
        altar.lit = true;
        litCount++;
        p.wax = Math.min(p.maxWax, p.wax + 12);
        state.score += 150;
        state.shake = Math.max(state.shake, 5);
        AudioSys.playIgnite();
        for (let i = 0; i < 22; i++) spawnEmber(altar.x, altar.y, "#ffbe55", 65, 0.65, 2.6);
        setStatus(`Altar lit! (${litCount}/${state.altars.length})`, 2.5);
      }
    }

    // Unlock exit gate when all altars are lit
    if (!state.exitGate.open && litCount === state.altars.length && state.altars.length > 0) {
      state.exitGate.open = true;
      state.score += 200;
      AudioSys.playGateOpen();
      setStatus("All altars ignited! The iron exit gate is OPEN!", 4.5);
    }

    // Exact circle-vs-rect collision check between player and exit door
    const g = state.exitGate;
    const gx = g.x - g.width / 2;
    const gy = g.y - g.height / 2;
    const nearestX = clamp(p.x, gx, gx + g.width);
    const nearestY = clamp(p.y, gy, gy + g.height);
    const dxExit = p.x - nearestX;
    const dyExit = p.y - nearestY;
    const touchingExit = dxExit * dxExit + dyExit * dyExit <= p.radius * p.radius;

    if (touchingExit) {
      if (g.open) {
        completeLevel();
      } else if (state.time > g.sealedHintTimer) {
        g.sealedHintTimer = state.time + 2.5;
        const remaining = state.altars.length - litCount;
        setStatus(`Exit door is sealed! Ignite ${remaining} more altar${remaining === 1 ? "" : "s"}.`, 2.6);
      }
    }
  }

  function formatTime(totalSeconds) {
    const secs = Math.max(0, Math.floor(totalSeconds));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  function completeLevel() {
    if (AudioSys.collisionCooldown > 0) {
      AudioSys.collisionCooldown = Math.max(0, AudioSys.collisionCooldown - dt);
    }
    AudioSys.updateCandleFlame(clamp(state.player.wax / state.player.maxWax, 0, 1), state.mode === "playing");

    if (state.mode !== "playing") return;
    const p = state.player;
    const levelSeconds = Math.max(0, state.elapsedTime - state.floorStartTime);
    const fuelLeftPct = Math.round(clamp((p.wax / p.maxWax) * 100, 0, 100));

    // Calculate level completion + remaining candle fuel + time bonus
    const clearBonus = 300 + (state.floor - 1) * 200;
    const fuelBonus = fuelLeftPct * 3;
    const timeBonus =
      typeof state.levelTimeRemaining === "number"
        ? Math.max(0, Math.floor(state.levelTimeRemaining)) * 5
        : Math.max(0, 120 - Math.floor(levelSeconds)) * 2;

    state.score += clearBonus + fuelBonus + timeBonus;
    if (state.score > state.bestScore) {
      state.bestScore = state.score;
      localStorage.setItem(BEST_SCORE_KEY, String(state.bestScore));
    }

    state.keys.clear();
    ui.fuelAlert.classList.remove("is-visible");
    ui.vignette.classList.remove("is-fuel-critical", "is-danger");
    AudioSys.playLevelComplete();
    // Show full Victory screen after completing Level 2 (final level)
    if (state.floor >= TOTAL_LEVELS) {
      state.mode = "victory";
      ui.victoryTime.textContent = formatTime(state.elapsedTime);
      ui.victoryFuel.textContent = `${fuelLeftPct}%`;
      ui.victoryScore.textContent = String(state.score);
      ui.victoryBreakdown.textContent = `+${clearBonus} clear · +${fuelBonus} fuel · +${timeBonus} time · Best: ${state.bestScore}`;
      updateHUD();
      setOverlay("victory");
      return;
    }

    state.mode = "levelclear";
    const nextLevel = state.floor + 1;
    ui.levelClearTitle.textContent = `LEVEL ${state.floor} COMPLETE`;
    ui.levelClearDesc.textContent =
      state.floor === 1
        ? "You escaped the first dark corridor. Darker halls await ahead."
        : "The catacomb grows colder and darker below...";
    ui.clearTime.textContent = formatTime(levelSeconds);
    ui.clearFuel.textContent = `${fuelLeftPct}%`;
    ui.clearScore.textContent = String(state.score);
    ui.clearBreakdown.textContent = `+${clearBonus} clear · +${fuelBonus} fuel · +${timeBonus} time`;
    ui.nextFloorBtn.textContent = `CONTINUE TO LEVEL ${nextLevel}`;

    updateHUD();
    setOverlay("levelclear");
  }

  function updateEffects(dt) {
    // Dust motes always drift (including on menu screen)
    for (const m of state.dustMotes) {
      m.x += (m.vx + Math.sin(state.time * 0.8 + m.phase) * 4) * dt;
      m.y += m.vy * dt;
      if (m.x < 0) m.x += WORLD_W;
      if (m.x > WORLD_W) m.x -= WORLD_W;
      if (m.y < 0) m.y += WORLD_H;
      if (m.y > WORLD_H) m.y -= WORLD_H;
    }

    // Slow drifting dark fog banks across the catacomb
    for (const f of fogBanks) {
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      if (f.x - f.radius > WORLD_W) f.x = -f.radius;
      if (f.y < -f.radius * 0.5) f.y = WORLD_H + f.radius * 0.5;
      if (f.y > WORLD_H + f.radius * 0.5) f.y = -f.radius * 0.5;
    }

    // Particles
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const pt = state.particles[i];
      pt.life -= dt;
      if (pt.life <= 0) {
        state.particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.vx *= Math.pow(0.25, dt);
      pt.vy *= Math.pow(0.25, dt);
    }

    // Noise rings
    for (let i = state.noiseRings.length - 1; i >= 0; i--) {
      const nr = state.noiseRings[i];
      nr.radius += 210 * dt;
      nr.alpha -= 0.72 * dt;
      if (nr.alpha <= 0 || nr.radius >= nr.maxRadius) {
        state.noiseRings.splice(i, 1);
      }
    }

    // Flare shockwave
    if (state.flareWave) {
      state.flareWave.radius += 560 * dt;
      state.flareWave.alpha -= 1.65 * dt;
      if (state.flareWave.alpha <= 0 || state.flareWave.radius >= state.flareWave.maxRadius) {
        state.flareWave = null;
      }
    }

    if (state.shake > 0) {
      state.shake = Math.max(0, state.shake - dt * 28);
    }

    if (state.floorFade > 0) {
      state.floorFade = Math.max(0, state.floorFade - dt * 1.45);
    }

    if (state.statusTimer > 0) {
      state.statusTimer -= dt;
      if (state.statusTimer <= 0 && state.mode === "playing") {
        ui.status.textContent = state.exitGate.open
          ? "Escape through the glowing exit gate!"
          : "Ignite every altar to unseal the exit gate.";
      }
    }
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function updateMovingWalls(dt) {
    if (state.movingWalls.length === 0) return;

    for (const mw of state.movingWalls) {
      const halfCycle = mw.wait + mw.warn + mw.slide;
      const fullCycle = halfCycle * 2;
      mw.timer = (mw.timer + dt) % fullCycle;

      const forward = mw.timer < halfCycle;
      const localT = forward ? mw.timer : mw.timer - halfCycle;
      mw.warning = false;
      mw.moving = false;
      mw.trembleX = 0;
      mw.trembleY = 0;

      if (localT < mw.wait) {
        mw.x = forward ? mw.fromX : mw.toX;
        mw.y = forward ? mw.fromY : mw.toY;
      } else if (localT < mw.wait + mw.warn) {
        mw.warning = true;
        mw.x = forward ? mw.fromX : mw.toX;
        mw.y = forward ? mw.fromY : mw.toY;
        mw.trembleX = Math.sin(state.time * 55) * 1.6;
        mw.trembleY = Math.cos(state.time * 47) * 0.9;
      } else {
        mw.moving = true;
        const p = clamp((localT - mw.wait - mw.warn) / mw.slide, 0, 1);
        const eased = easeInOutCubic(p);
        const sx = forward ? mw.fromX : mw.toX;
        const sy = forward ? mw.fromY : mw.toY;
        const ex = forward ? mw.toX : mw.fromX;
        const ey = forward ? mw.toY : mw.fromY;
        mw.x = sx + (ex - sx) * eased;
        mw.y = sy + (ey - sy) * eased;
      }
    }

    // Re-resolve dynamic collisions immediately so shifting slabs push entities cleanly
    resolveWallCollision(state.player);
    resolveWallCollision(state.stalker);
  }

  function update(dt) {
    state.time += dt;
    updateEffects(dt);

    if (state.mode === "menu") {
      // Gentle living ember effect on start screen aligned to the candle flame
      if (Math.random() < 0.14) {
        const anchor = getCandleAnchor();
        spawnEmber(anchor.flameX, anchor.flameY - 2, "#ffc15e", 14, 0.55, 1.8);
      }
      return;
    }

    if (AudioSys.collisionCooldown > 0) {
      AudioSys.collisionCooldown = Math.max(0, AudioSys.collisionCooldown - dt);
    }
    AudioSys.updateCandleFlame(clamp(state.player.wax / state.player.maxWax, 0, 1), state.mode === "playing");

    if (state.mode !== "playing") return;

    state.elapsedTime += dt;

    // Continuous countdown timer for timed levels (Level 2)
    if (typeof state.levelTimeRemaining === "number") {
      state.levelTimeRemaining = Math.max(0, state.levelTimeRemaining - dt);
      if (state.levelTimeRemaining <= 0) {
        updateHUD();
        triggerGameOver("TIME RAN OUT");
        return;
      }
    }

    updateMovingWalls(dt);
    updatePlayer(dt);
    updateStalker(dt);
    updateInteractions();
    updateHUD();
  }

  // ---------------------------------------------------------------------------
  // Rendering System
  // ---------------------------------------------------------------------------
  function bakeWorldCanvas() {
    worldCtx.clearRect(0, 0, WORLD_W, WORLD_H);
    const deeper = state.floor >= 2;

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const x = c * TILE_SIZE;
        const y = r * TILE_SIZE;
        const d = state.floorDetails[r][c];

        if (state.grid[r][c] === "#") {
          // Deep stone wall base (cooler & darker on deeper levels)
          worldCtx.fillStyle = deeper ? "#110f1a" : "#16121d";
          worldCtx.fillRect(x, y, TILE_SIZE, TILE_SIZE);

          // Upper stone face (staggered brick look)
          worldCtx.fillStyle = deeper ? "#1a1727" : "#231e2c";
          worldCtx.fillRect(x + 2, y + 2, TILE_SIZE - 4, TILE_SIZE - 8);

          // Staggered masonry block highlights
          const brickShift = (r % 2) * 12;
          worldCtx.fillStyle = "rgba(255, 220, 175, 0.05)";
          worldCtx.fillRect(x + 3, y + 3, TILE_SIZE - 6, 3);
          worldCtx.strokeStyle = "rgba(0, 0, 0, 0.45)";
          worldCtx.lineWidth = 1;
          worldCtx.beginPath();
          worldCtx.moveTo(x + 2, y + 18);
          worldCtx.lineTo(x + TILE_SIZE - 2, y + 18);
          worldCtx.moveTo(x + 2, y + 31);
          worldCtx.lineTo(x + TILE_SIZE - 2, y + 31);
          worldCtx.moveTo(x + 14 + (brickShift % 16), y + 2);
          worldCtx.lineTo(x + 14 + (brickShift % 16), y + 18);
          worldCtx.moveTo(x + 28 - (brickShift % 10), y + 18);
          worldCtx.lineTo(x + 28 - (brickShift % 10), y + 31);
          worldCtx.stroke();

          // Dark overhanging front face / shadow lip
          worldCtx.fillStyle = "#0e0b13";
          worldCtx.fillRect(x, y + TILE_SIZE - 8, TILE_SIZE, 8);
          worldCtx.fillStyle = "rgba(255, 195, 130, 0.04)";
          worldCtx.fillRect(x + 2, y + TILE_SIZE - 9, TILE_SIZE - 4, 1);

          // Subtle moss / crack weathering on some wall tiles
          if (d.moss) {
            worldCtx.fillStyle = "rgba(38, 58, 42, 0.35)";
            worldCtx.fillRect(x + 6, y + TILE_SIZE - 12, 10, 4);
            worldCtx.fillRect(x + 10, y + TILE_SIZE - 14, 6, 3);
          } else if (d.crack) {
            worldCtx.strokeStyle = "rgba(0, 0, 0, 0.55)";
            worldCtx.beginPath();
            worldCtx.moveTo(x + 10, y + 6);
            worldCtx.lineTo(x + 16, y + 16);
            worldCtx.lineTo(x + 13, y + 26);
            worldCtx.stroke();
          }
        } else {
          // Dark damp stone floor tile
          const base = 20 + d.shade;
          worldCtx.fillStyle = `rgb(${base + 3}, ${base}, ${base + 7})`;
          worldCtx.fillRect(x, y, TILE_SIZE, TILE_SIZE);

          worldCtx.strokeStyle = "rgba(0, 0, 0, 0.32)";
          worldCtx.lineWidth = 1;
          worldCtx.strokeRect(x + 0.5, y + 0.5, TILE_SIZE - 1, TILE_SIZE - 1);

          if (d.crack) {
            worldCtx.strokeStyle = "rgba(0, 0, 0, 0.45)";
            worldCtx.beginPath();
            worldCtx.moveTo(x + 12, y + 10);
            worldCtx.lineTo(x + 22, y + 21);
            worldCtx.lineTo(x + 18, y + 34);
            worldCtx.stroke();
          } else if (d.moss) {
            worldCtx.fillStyle = "rgba(36, 54, 40, 0.3)";
            worldCtx.beginPath();
            worldCtx.arc(x + 14, y + 36, 6, 0, Math.PI * 2);
            worldCtx.fill();
          }

          // Contact shadow cast by adjacent walls for claustrophobic corridor depth
          if (isWallTile(c, r - 1)) {
            worldCtx.fillStyle = "rgba(0, 0, 0, 0.42)";
            worldCtx.fillRect(x, y, TILE_SIZE, 9);
          }
          if (isWallTile(c - 1, r)) {
            worldCtx.fillStyle = "rgba(0, 0, 0, 0.28)";
            worldCtx.fillRect(x, y, 6, TILE_SIZE);
          }
          if (isWallTile(c + 1, r)) {
            worldCtx.fillStyle = "rgba(0, 0, 0, 0.24)";
            worldCtx.fillRect(x + TILE_SIZE - 5, y, 5, TILE_SIZE);
          }
        }
      }
    }

    // Etched starting-point stone sigil under player spawn
    const sp = state.spawnPoint;
    worldCtx.save();
    worldCtx.translate(sp.x, sp.y);
    worldCtx.strokeStyle = "rgba(215, 165, 95, 0.28)";
    worldCtx.lineWidth = 1.5;
    worldCtx.beginPath();
    worldCtx.arc(0, 0, 15, 0, Math.PI * 2);
    worldCtx.stroke();
    worldCtx.strokeStyle = "rgba(215, 165, 95, 0.16)";
    worldCtx.beginPath();
    worldCtx.arc(0, 0, 9, 0, Math.PI * 2);
    worldCtx.stroke();
    worldCtx.restore();
  }

  function drawWorld() {
    ctx.drawImage(worldCanvas, 0, 0);
  }

  function drawMovingWalls() {
    for (const mw of state.movingWalls) {
      // Etched iron floor track showing the slab's travel path
      ctx.save();
      ctx.strokeStyle = "rgba(95, 125, 145, 0.28)";
      ctx.lineWidth = 4;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(mw.fromX + TILE_SIZE / 2, mw.fromY + TILE_SIZE / 2);
      ctx.lineTo(mw.toX + TILE_SIZE / 2, mw.toY + TILE_SIZE / 2);
      ctx.stroke();
      ctx.setLineDash([]);

      const dx = Math.round(mw.x + mw.trembleX);
      const dy = Math.round(mw.y + mw.trembleY);

      // Soft contact shadow
      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      ctx.fillRect(dx + 2, dy + 4, TILE_SIZE, TILE_SIZE - 2);

      // Heavy ancient stone slab body
      ctx.fillStyle = "#181523";
      ctx.fillRect(dx, dy, TILE_SIZE, TILE_SIZE);
      ctx.fillStyle = mw.warning || mw.moving ? "#2a253d" : "#221e31";
      ctx.fillRect(dx + 3, dy + 3, TILE_SIZE - 6, TILE_SIZE - 10);

      // Subtle glowing rune seam warns the player before/during movement
      const seamColor = mw.moving
        ? "rgba(130, 210, 255, 0.65)"
        : mw.warning
          ? `rgba(255, 160, 75, ${(0.45 + Math.sin(state.time * 24) * 0.35).toFixed(2)})`
          : "rgba(110, 145, 175, 0.28)";
      ctx.strokeStyle = seamColor;
      ctx.lineWidth = 2;
      ctx.strokeRect(dx + 4, dy + 4, TILE_SIZE - 8, TILE_SIZE - 12);

      // Inner carved diamond rune
      ctx.beginPath();
      ctx.moveTo(dx + TILE_SIZE / 2, dy + 11);
      ctx.lineTo(dx + TILE_SIZE - 12, dy + TILE_SIZE / 2 - 2);
      ctx.lineTo(dx + TILE_SIZE / 2, dy + TILE_SIZE - 15);
      ctx.lineTo(dx + 12, dy + TILE_SIZE / 2 - 2);
      ctx.closePath();
      ctx.stroke();

      // Overhanging dark stone lip
      ctx.fillStyle = "#0e0b14";
      ctx.fillRect(dx, dy + TILE_SIZE - 8, TILE_SIZE, 8);
      ctx.restore();
    }
  }

  function drawExitGate() {
    const g = state.exitGate;
    const w = g.width || 36;
    const h = g.height || 40;
    const x = Math.round(g.x - w / 2);
    const y = Math.round(g.y - h / 2);
    const pulse = 0.72 + Math.sin(state.time * 4.5) * 0.22;

    ctx.save();

    // Eerie ground halo spilling out from the exit doorway
    const spillColor = g.open
      ? `rgba(110, 255, 165, ${0.28 * pulse})`
      : `rgba(195, 70, 55, ${0.18 * pulse})`;
    const spill = ctx.createRadialGradient(g.x, g.y + 4, 4, g.x, g.y + 4, g.open ? 44 : 28);
    spill.addColorStop(0, spillColor);
    spill.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = spill;
    ctx.beginPath();
    ctx.arc(g.x, g.y + 4, g.open ? 44 : 28, 0, Math.PI * 2);
    ctx.fill();

    // Outer gothic stone archway frame
    ctx.fillStyle = "#16111b";
    ctx.fillRect(x - 4, y - 4, w + 8, h + 6);
    ctx.fillStyle = "#33293a";
    ctx.fillRect(x - 3, y - 3, w + 6, h + 4);

    // Carved keystone at top center of arch
    ctx.fillStyle = "#4d3f54";
    ctx.fillRect(g.x - 5, y - 5, 10, 5);

    // Door interior
    ctx.fillStyle = g.open ? "#10281d" : "#120d15";
    ctx.fillRect(x + 2, y + 2, w - 4, h - 3);

    if (g.open) {
      // Glowing portal mist swirling inside the open doorway
      const grad = ctx.createRadialGradient(g.x, g.y, 2, g.x, g.y, 24);
      grad.addColorStop(0, `rgba(215, 255, 225, ${0.95 * pulse})`);
      grad.addColorStop(0.55, `rgba(80, 220, 140, ${0.62 * pulse})`);
      grad.addColorStop(1, "rgba(18, 65, 42, 0.2)");
      ctx.fillStyle = grad;
      ctx.fillRect(x + 2, y + 2, w - 4, h - 3);

      // Drifting eerie runes/wisps inside doorway
      ctx.fillStyle = `rgba(220, 255, 230, ${0.75 * pulse})`;
      for (let i = 0; i < 3; i++) {
        const rx = g.x + Math.sin(state.time * 2.5 + i * 2.1) * 8;
        const ry = y + 32 - (((state.time * 18 + i * 11) % 28));
        ctx.fillRect(Math.round(rx), Math.round(ry), 2, 2);
      }
    } else {
      // Heavy wrought-iron prison bars
      ctx.strokeStyle = "#5c5061";
      ctx.lineWidth = 3;
      for (let i = 0; i < 4; i++) {
        const bx = x + 7 + i * 7.2;
        ctx.beginPath();
        ctx.moveTo(bx, y + 2);
        ctx.lineTo(bx, y + h - 1);
        ctx.stroke();
      }
      // Crossbar
      ctx.strokeStyle = "#463a49";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x + 2, g.y + 3);
      ctx.lineTo(x + w - 2, g.y + 3);
      ctx.stroke();

      // Glowing crimson lock seal hinting it can be unsealed
      ctx.fillStyle = `rgba(225, 72, 58, ${0.75 * pulse})`;
      ctx.beginPath();
      ctx.arc(g.x, g.y + 3, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Arch border glow
    ctx.strokeStyle = g.open ? "#86ffb0" : "#6c534c";
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 1);
    ctx.restore();
  }

  function drawAltars() {
    for (const altar of state.altars) {
      ctx.save();
      ctx.translate(altar.x, altar.y);

      // Pedestal shadow
      ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
      ctx.beginPath();
      ctx.ellipse(0, 10, 15, 7, 0, 0, Math.PI * 2);
      ctx.fill();

      // Stone brazier basin
      ctx.fillStyle = "#3c3442";
      ctx.beginPath();
      ctx.arc(0, 2, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = altar.lit ? "#ffae42" : "#6b5d70";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = "#18131d";
      ctx.beginPath();
      ctx.arc(0, 1, 8, 0, Math.PI * 2);
      ctx.fill();

      if (altar.lit) {
        const flicker = Math.sin(state.time * 14 + altar.pulse) * 2.2;
        ctx.fillStyle = "#ff801f";
        ctx.beginPath();
        ctx.moveTo(-8, 2);
        ctx.quadraticCurveTo(0, -18 + flicker, 8, 2);
        ctx.fill();

        ctx.fillStyle = "#ffe28a";
        ctx.beginPath();
        ctx.moveTo(-4, 2);
        ctx.quadraticCurveTo(0, -10 + flicker * 0.7, 4, 2);
        ctx.fill();
      } else {
        // Subtle pulsing unlit rune hint
        const glow = 0.25 + Math.sin(state.time * 3 + altar.pulse) * 0.15;
        ctx.fillStyle = `rgba(255, 190, 110, ${glow})`;
        ctx.beginPath();
        ctx.arc(0, 1, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawWaxPickups() {
    for (const w of state.waxPickups) {
      if (w.taken) continue;
      const bobY = Math.sin(state.time * 3.5 + w.bob) * 3;
      ctx.save();
      ctx.translate(w.x, w.y + bobY);

      ctx.fillStyle = "rgba(255, 200, 90, 0.22)";
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.fill();

      // Wax shard / stubby candle
      ctx.fillStyle = "#f2dfb3";
      ctx.fillRect(-4, -3, 8, 10);
      ctx.fillStyle = "#ffcf5c";
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.quadraticCurveTo(4, -5, 0, -2);
      ctx.quadraticCurveTo(-4, -5, 0, -11);
      ctx.fill();

      ctx.restore();
    }
  }

  function drawStalker() {
    const s = state.stalker;
    ctx.save();
    ctx.translate(s.x, s.y);

    // Shadow cloak body
    const pulse = Math.sin(s.eyePulse) * 2;
    ctx.fillStyle = s.stunTimer > 0 ? "rgba(90, 70, 95, 0.55)" : "rgba(6, 3, 10, 0.94)";
    ctx.beginPath();
    ctx.arc(0, -2, s.radius + pulse * 0.4, 0, Math.PI * 2);
    ctx.fill();

    // Tattered lower shadow
    ctx.beginPath();
    ctx.moveTo(-s.radius, 0);
    ctx.lineTo(-10, 18 + pulse);
    ctx.lineTo(0, 10);
    ctx.lineTo(10, 19 - pulse);
    ctx.lineTo(s.radius, 0);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 2D Pixel-Art Horror Explorer Sprite Data (14 x 18 logical pixels)
  // ---------------------------------------------------------------------------
  const EXPLORER_PALETTE = {
    ".": null,
    "O": "#120c14", // dark outline
    "H": "#2b2029", // hat / hood base
    "h": "#4a3844", // hat highlight / rim
    "S": "#e0bfa4", // pale explorer skin
    "s": "#b58d72", // skin shadow
    "E": "#1a0f18", // shadowed eye
    "R": "#8f2d2d", // crimson scarf
    "r": "#c44b3c", // scarf highlight
    "C": "#3f383d", // trenchcoat dark
    "c": "#5c5153", // trenchcoat mid
    "B": "#6b472b", // leather satchel / belt
    "G": "#d9a441", // brass buckle
    "K": "#241d21", // boots
    "W": "#f5ead2", // candle wax
    "w": "#d4be98", // candle shade
  };

  // Idle / Step-A sprite frame (facing right)
  const EXPLORER_FRAME_A = [
    "....OOOOOO....",
    "...OHhhhhHO...",
    "..OHHHHHHHHO..",
    ".OOHhhhhhhHOO.",
    "..OOSSEESESO..",
    "...OssSSssO...",
    "..OORrrrrROO..",
    ".OORRCccCRRO..",
    ".OCcCBBGCcC...",
    ".OCcCBBcCcCWO.",
    "..OCccCccC.wO.",
    "..OCCCCCCCO...",
    "...OCCCCCO....",
    "...OCC.CCO....",
    "...OKO.OKO....",
    "...OKO.OKO....",
    "..OOKO.OKOO...",
    "..OOOO.OOOO...",
  ];

  // Walk Step-B sprite frame (facing right)
  const EXPLORER_FRAME_B = [
    "....OOOOOO....",
    "...OHhhhhHO...",
    "..OHHHHHHHHO..",
    ".OOHhhhhhhHOO.",
    "..OOSSEESESO..",
    "...OssSSssO...",
    "..OORrrrrROO..",
    ".OORRCccCRRO..",
    ".OCcCBBGCcC...",
    ".OCcCBBcCcCWO.",
    "..OCccCccC.wO.",
    "..OCCCCCCCO...",
    "...OCCCCCO....",
    "..OCC...CCO...",
    "..OKO...OKO...",
    ".OOKO...OKOO..",
    ".OOOO...OOOO..",
    "..............",
  ];

  // Seed lightweight fixed-pool glowing sparks that drift smoothly around the candle flame
  const flameSparks = Array.from({ length: 8 }, (_, i) => ({
    phase: (i / 8) * Math.PI * 2,
    speed: 0.7 + (i % 3) * 0.32,
    radiusX: 4 + (i % 4) * 2.2,
    rise: 14 + (i % 3) * 6,
    size: 1.0 + (i % 2) * 0.8,
  }));

  // Deterministic smooth organic flicker for natural flame brightness, size, and sway
  function getFlameFlicker(t, waxRatio) {
    const wave =
      Math.sin(t * 11.3) * 0.45 +
      Math.sin(t * 23.7 + 1.4) * 0.35 +
      Math.sin(t * 37.9 + 2.8) * 0.2;
    const lowFuelSputter = waxRatio < 0.25 ? Math.max(0, Math.sin(t * 47.0)) * -0.28 : 0;
    const brightness = clamp(0.95 + wave * 0.16 + lowFuelSputter, 0.55, 1.18);
    const sizeScale = clamp(1.0 + wave * 0.14 + lowFuelSputter * 0.8, 0.65, 1.22);
    const sway = Math.sin(t * 9.5) * 0.8 + Math.sin(t * 19.3 + 0.7) * 0.55;
    return { wave, brightness, sizeScale, sway };
  }

  // Shared anchor so the candle, flame, embers, and light always follow the player
  function getCandleAnchor() {
    const p = state.player;
    const bobY = p.moving
      ? Math.round(Math.abs(Math.sin(p.walkCycle * 2)) * -1.5)
      : Math.round(Math.sin(state.time * 2.4) * 0.6);
    const holderX = Math.round(p.x + p.facing * 10);
    const holderY = Math.round(p.y + bobY - 1);
    const waxRatio = clamp(p.wax / p.maxWax, 0, 1);
    const candleHeight = Math.max(4, Math.round(4 + waxRatio * 6)); // melts down with wax
    const wickX = holderX;
    const wickY = holderY - candleHeight - 2;
    const flicker = getFlameFlicker(state.time, waxRatio);
    const flameX = wickX + p.flameLagX * 0.55 + flicker.sway;
    const flameY = wickY - 4 + p.flameLagY * 0.45;
    return {
      bobY,
      holderX,
      holderY,
      waxRatio,
      candleHeight,
      wickX,
      wickY,
      flameX,
      flameY,
      flicker,
    };
  }

  function drawPlayerCandle(anchor) {
    const { holderX, holderY, waxRatio, candleHeight, wickX, wickY, flameX, flameY, flicker } = anchor;
    const fx = Math.round(flameX);
    const fy = Math.round(flameY);
    const tall = waxRatio > 0.35;
    const flameH = Math.max(3, Math.round((tall ? 6 : 4) * flicker.sizeScale));
    const flameW = Math.max(4, Math.round(6 * (0.9 + flicker.sizeScale * 0.12)));

    ctx.save();
    ctx.imageSmoothingEnabled = false;

    // Brass drip saucer / holder
    ctx.fillStyle = "#5a3d1f";
    ctx.fillRect(holderX - 4, holderY, 8, 2);
    ctx.fillStyle = "#d9a441";
    ctx.fillRect(holderX - 3, holderY - 1, 6, 2);

    // Cream wax body (shortens as wax drains)
    ctx.fillStyle = "#d4be98";
    ctx.fillRect(holderX - 2, holderY - candleHeight, 4, candleHeight);
    ctx.fillStyle = "#f7ecd5";
    ctx.fillRect(holderX - 2, holderY - candleHeight, 2, candleHeight);

    // Subtle animated melted wax drip on the side
    const dripY = Math.floor((state.time * 3.2) % Math.max(2, candleHeight));
    ctx.fillStyle = "#fff6e3";
    ctx.fillRect(holderX + 1, holderY - candleHeight + dripY, 1, 2);

    // Dark wick
    ctx.fillStyle = "#1c1310";
    ctx.fillRect(wickX - 1, wickY + 1, 2, 2);

    if (waxRatio > 0) {
      // Soft local light halo around the flame reacting to flicker brightness & size
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const haloRadius = (18 + waxRatio * 16) * (0.88 + flicker.sizeScale * 0.18);
      const halo = ctx.createRadialGradient(flameX, flameY, 1, flameX, flameY, haloRadius);
      halo.addColorStop(0, `rgba(255, 228, 150, ${(0.52 * flicker.brightness).toFixed(3)})`);
      halo.addColorStop(
        0.45,
        waxRatio < 0.25
          ? `rgba(255, 88, 32, ${(0.28 * flicker.brightness).toFixed(3)})`
          : `rgba(255, 155, 50, ${(0.26 * flicker.brightness).toFixed(3)})`
      );
      halo.addColorStop(1, "rgba(255, 110, 20, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(flameX, flameY, haloRadius, 0, Math.PI * 2);
      ctx.fill();

      // Subtle glowing sparks rising around the flame (fixed pool, no allocation)
      for (let i = 0; i < flameSparks.length; i++) {
        const sp = flameSparks[i];
        const cycle = (state.time * sp.speed + sp.phase) % 1;
        const alpha = Math.sin(cycle * Math.PI) * 0.7 * waxRatio * flicker.brightness;
        if (alpha <= 0.05) continue;
        const sx = flameX + Math.sin(state.time * 4.5 + sp.phase * 3) * sp.radiusX;
        const sy = flameY - cycle * sp.rise;
        ctx.fillStyle = `rgba(255, 212, 115, ${alpha.toFixed(3)})`;
        ctx.fillRect(Math.round(sx), Math.round(sy), sp.size, sp.size);
      }
      ctx.restore();

      // Animated layered pixel-art flame
      const tipOffset = Math.round(flicker.sway * 1.15);
      const halfW = Math.floor(flameW / 2);
      ctx.fillStyle = waxRatio < 0.25 ? "#d93b1a" : "#ff6f1c";
      ctx.fillRect(fx - halfW, fy + 3 - flameH, flameW, flameH);
      ctx.fillRect(fx - 2, fy + 1 - flameH, 4, 3);
      ctx.fillRect(fx - 1 + tipOffset, fy - 1 - flameH, 2, 2);

      // Bright golden mid-flame
      ctx.fillStyle = "#ffca4b";
      ctx.fillRect(fx - 2, fy + 2 - Math.max(3, flameH - 2), 4, Math.max(3, flameH - 2));
      ctx.fillRect(fx - 1 + Math.round(tipOffset * 0.5), fy - Math.max(2, flameH - 3), 2, 2);

      // Hot cream-white inner core
      ctx.fillStyle = flicker.brightness > 0.9 ? "#fffbe0" : "#ffebb0";
      ctx.fillRect(fx - 1, fy, 2, 3);
    }

    ctx.restore();
  }

  function drawPlayer() {
    const p = state.player;
    const pixelScale = 2; // 14x18 -> 28x36 crisp pixel-art explorer
    const stepFrame = p.moving && Math.sin(p.walkCycle) > 0 ? EXPLORER_FRAME_B : EXPLORER_FRAME_A;
    const anchor = getCandleAnchor();

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.translate(Math.round(p.x), Math.round(p.y));

    // Pixelated ground shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
    ctx.fillRect(-10, 12, 20, 4);
    ctx.fillRect(-8, 11, 16, 6);

    // Draw sprite (flipped horizontally when facing left)
    ctx.save();
    ctx.scale(p.facing, 1);
    const drawX = -Math.floor((14 * pixelScale) / 2);
    const drawY = -Math.floor((18 * pixelScale) / 2) - 4 + anchor.bobY;

    for (let row = 0; row < stepFrame.length; row++) {
      const line = stepFrame[row];
      for (let col = 0; col < line.length; col++) {
        const key = line[col];
        const color = EXPLORER_PALETTE[key];
        if (!color) continue;
        ctx.fillStyle = color;
        ctx.fillRect(drawX + col * pixelScale, drawY + row * pixelScale, pixelScale, pixelScale);
      }
    }
    ctx.restore();
    ctx.restore();

    // Draw attached glowing candle & animated flame in world space
    drawPlayerCandle(anchor);
  }

  function drawParticlesAndWaves() {
    // Noise rings
    for (const nr of state.noiseRings) {
      ctx.save();
      ctx.strokeStyle = `rgba(255, 190, 120, ${Math.max(0, nr.alpha)})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(nr.x, nr.y, nr.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Flare wave
    if (state.flareWave) {
      ctx.save();
      ctx.strokeStyle = `rgba(255, 222, 130, ${Math.max(0, state.flareWave.alpha)})`;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(state.flareWave.x, state.flareWave.y, state.flareWave.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Embers
    for (const pt of state.particles) {
      const a = clamp(pt.life / pt.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = pt.color;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.size * a, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawDarkFog() {
    const deeperBoost = state.floor >= 2 ? 1.35 : 1;
    ctx.save();
    for (const f of fogBanks) {
      const a = f.alpha * deeperBoost;
      const grad = ctx.createRadialGradient(f.x, f.y, f.radius * 0.12, f.x, f.y, f.radius);
      grad.addColorStop(0, `rgba(18, 16, 28, ${a.toFixed(3)})`);
      grad.addColorStop(0.55, `rgba(10, 9, 18, ${(a * 0.55).toFixed(3)})`);
      grad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawLightingOverlay() {
    const p = state.player;
    const candle = getCandleAnchor();
    const waxRatio = candle.waxRatio;
    const fuelCurve = Math.pow(waxRatio, 0.85);
    const flickerMod = candle.flicker.wave * (3 + waxRatio * 3.5);
    // Subtle organic environment breathing flicker (never obscures gameplay)
    const envFlicker =
      Math.sin(state.time * 1.9) * 0.008 +
      (Math.sin(state.time * 7.3) > 0.96 ? 0.015 : 0);

    // Visible light radius shrinks with candle fuel and tightens slightly on deeper floors
    const minRadius = waxRatio > 0 ? (state.floor >= 2 ? 22 : 26) : 0;
    const maxRadius = state.floor === 1 ? 235 : state.floor === 2 ? 205 : 185;
    const candleRadius =
      waxRatio <= 0
        ? 0
        : clamp(
            (minRadius + fuelCurve * (maxRadius - minRadius)) * (0.94 + candle.flicker.sizeScale * 0.08) + flickerMod,
            16,
            260
          );

    // 1. Fill offscreen canvas with deep darkness covering the entire maze (denser on Level 2+)
    lightCtx.globalCompositeOperation = "source-over";
    lightCtx.clearRect(0, 0, WORLD_W, WORLD_H);
    const floorDarkBoost = Math.min(0.035, (state.floor - 1) * 0.02);
    const darknessAlpha =
      state.mode === "menu"
        ? 0.85 + envFlicker
        : clamp(0.94 + floorDarkBoost + (1 - waxRatio) * 0.055 + envFlicker, 0.93, 0.996);
    lightCtx.fillStyle = state.floor >= 2 ? `rgba(2, 2, 7, ${darknessAlpha})` : `rgba(3, 2, 6, ${darknessAlpha})`;
    lightCtx.fillRect(0, 0, WORLD_W, WORLD_H);

    // 2. Carve out radial lights with destination-out
    lightCtx.globalCompositeOperation = "destination-out";

    function punchLight(x, y, radius, innerStop = 0.2, strength = 1) {
      if (radius <= 1) return;
      const grad = lightCtx.createRadialGradient(x, y, radius * innerStop * 0.2, x, y, radius);
      grad.addColorStop(0, `rgba(0, 0, 0, ${strength})`);
      grad.addColorStop(innerStop, `rgba(0, 0, 0, ${strength * 0.72})`);
      grad.addColorStop(1, "rgba(0, 0, 0, 0)");
      lightCtx.fillStyle = grad;
      lightCtx.beginPath();
      lightCtx.arc(x, y, radius, 0, Math.PI * 2);
      lightCtx.fill();
    }

    // Player candle light (exact shared anchor & flicker with the carried flame)
    const lightX = candle.flameX;
    const lightY = candle.flameY;
    const lightStrength =
      waxRatio <= 0 ? 0 : clamp((0.55 + waxRatio * 0.45) * candle.flicker.brightness, 0.4, 1);
    punchLight(lightX, lightY, candleRadius, 0.42, lightStrength);

    // Flare burst light
    if (state.flareWave) {
      punchLight(state.flareWave.x, state.flareWave.y, state.flareWave.radius + 70, 0.5, state.flareWave.alpha);
    }

    // Altars
    for (const altar of state.altars) {
      if (altar.lit) {
        punchLight(altar.x, altar.y, 128 + Math.sin(state.time * 9 + altar.pulse) * 6, 0.42, 0.95);
      } else {
        punchLight(altar.x, altar.y, 44, 0.35, 0.38);
      }
    }

    // Wax shards faintly glint in darkness
    for (const w of state.waxPickups) {
      if (!w.taken) punchLight(w.x, w.y, 38, 0.3, 0.45);
    }

    // Exit gate glow
    punchLight(
      state.exitGate.x,
      state.exitGate.y,
      state.exitGate.open ? 120 : 48,
      0.4,
      state.exitGate.open ? 0.95 : 0.32
    );

    // Composite darkness mask onto main canvas
    ctx.drawImage(lightCanvas, 0, 0);

    // 3. Warm additive candle glow tint
    if (candleRadius > 1) {
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      const glowGrad = ctx.createRadialGradient(
        lightX,
        lightY,
        4,
        lightX,
        lightY,
        candleRadius * 0.85
      );
      glowGrad.addColorStop(0, waxRatio < 0.25 ? "rgba(255, 95, 40, 0.34)" : "rgba(255, 175, 70, 0.26)");
      glowGrad.addColorStop(1, "rgba(255, 120, 30, 0)");
      ctx.fillStyle = glowGrad;
      ctx.beginPath();
      ctx.arc(lightX, lightY, candleRadius * 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Stalker's glowing red eyes pierce through the darkness!
    if (state.mode !== "menu") {
      const s = state.stalker;
      const d = dist(p.x, p.y, s.x, s.y);
      const eyeAlpha = clamp(1 - (d - 60) / 360, 0.22, 1) * (s.stunTimer > 0 ? 0.35 : 0.95);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.fillStyle = `rgba(255, 45, 45, ${eyeAlpha})`;
      ctx.shadowColor = "rgba(255, 30, 30, 0.9)";
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(-5, -5, 2.5, 0, Math.PI * 2);
      ctx.arc(5, -5, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 5. Drifting dust motes catch the candlelight warmly when nearby
    ctx.save();
    for (const m of state.dustMotes) {
      const d = dist(m.x, m.y, lightX, lightY);
      const litFactor = candleRadius > 1 ? clamp(1 - d / (candleRadius * 0.95), 0, 1) : 0;
      const r = Math.round(165 + litFactor * 90);
      const g = Math.round(170 + litFactor * 55);
      const b = Math.round(190 - litFactor * 40);
      const a = m.alpha * (0.22 + litFactor * 0.72);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.size * (0.9 + litFactor * 0.25), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 6. Subtle atmospheric corner shadows to frame the single-screen viewport
    ctx.save();
    const edgeShade = ctx.createRadialGradient(
      WORLD_W / 2,
      WORLD_H / 2,
      WORLD_H * 0.36,
      WORLD_W / 2,
      WORLD_H / 2,
      WORLD_W * 0.62
    );
    edgeShade.addColorStop(0, "rgba(0, 0, 0, 0)");
    edgeShade.addColorStop(1, "rgba(2, 1, 5, 0.42)");
    ctx.fillStyle = edgeShade;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    ctx.restore();
  }

  function render() {
    ctx.save();
    ctx.fillStyle = "#040307";
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Subtle camera shake on flare / danger / death
    if (state.shake > 0.2) {
      const sx = (Math.random() - 0.5) * state.shake;
      const sy = (Math.random() - 0.5) * state.shake;
      ctx.translate(sx, sy);
    }

    drawWorld();
    drawMovingWalls();
    drawExitGate();
    drawAltars();
    drawWaxPickups();
    drawStalker();
    drawPlayer();
    drawDarkFog();
    drawParticlesAndWaves();
    drawLightingOverlay();

    // Smooth dark fade-in transition when starting or entering a new floor
    if (state.floorFade > 0.01) {
      ctx.fillStyle = `rgba(3, 2, 6, ${state.floorFade.toFixed(3)})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }

    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // Main Loop & Initialization (single RAF guard prevents duplicate loops)
  // ---------------------------------------------------------------------------
  let lastTime = 0;
  let rafId = null;

  function gameLoop(timestamp) {
    if (!lastTime) lastTime = timestamp;
    const dt = Math.min((timestamp - lastTime) / 1000, 0.05);
    lastTime = timestamp;

    update(dt);
    render();
    rafId = requestAnimationFrame(gameLoop);
  }

  function ensureLoopRunning() {
    if (rafId === null) {
      lastTime = 0;
      rafId = requestAnimationFrame(gameLoop);
    }
  }

  function init() {
    ui.pauseBtn.textContent = "❚❚";
    ui.pauseBtn.setAttribute("aria-pressed", "false");
    ui.pauseBtn.title = "Pause Game (Esc / P)";

    loadFloor(1);
    updateHUD();
    setOverlay("menu");
    ensureLoopRunning();
  }

  init();
})();
