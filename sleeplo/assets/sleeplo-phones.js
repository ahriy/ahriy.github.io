/* Sleeplo 3-Phone Live Interactive Web Experience
 * Real voice audio (.m4a) for Mind Drift & Bedtime Stories + Real-time Web Audio Stereo DSP for 9 Night Soundscapes.
 */
(function () {
  let manifest = null;
  let audioCtx = null;
  let dspMaster = null;
  let voiceGain = null;
  let dspNodes = {};
  let activeOwner = null; // "drift" | "story" | "sounds" | "sample" | null
  let currentVoiceAudio = null; // HTMLAudioElement fallback
  let currentVoiceSource = null; // Web Audio AudioBufferSourceNode
  let voicePlayToken = 0;
  const decodedVoiceCache = new Map();
  let stepTimeout = null;

  // --- Shared Web Audio Stereo DSP + Voice Engine (iOS WebKit safe: zero setTargetAtTime) ---
  function safeRamp(param, target, durSec) {
    if (!audioCtx || !param) return;
    const now = audioCtx.currentTime;
    const safeTarget = Number.isFinite(target) ? Math.max(0, target) : 0;
    try {
      param.cancelScheduledValues(now);
      if (!durSec || durSec <= 0) {
        param.setValueAtTime(safeTarget, now);
        return;
      }
      const cur = Number.isFinite(param.value) ? Math.max(0, param.value) : 0;
      param.setValueAtTime(cur, now);
      param.linearRampToValueAtTime(safeTarget, now + durSec);
    } catch (_) {
      param.value = safeTarget;
    }
  }

  function ensureCtx() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      dspMaster = audioCtx.createGain();
      dspMaster.gain.value = 0;
      dspMaster.connect(audioCtx.destination);
      voiceGain = audioCtx.createGain();
      voiceGain.gain.value = 0.94;
      voiceGain.connect(audioCtx.destination);
      initDspLayers();
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function makeLoopBuf(secs, fn) {
    const len = Math.floor(audioCtx.sampleRate * secs);
    const buf = audioCtx.createBuffer(2, len, audioCtx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      fn(d, len, ch);
      const fade = Math.min(4096, Math.floor(len * 0.05));
      for (let i = 0; i < fade; i++) {
        const t = i / fade;
        d[i] = d[i] * t + d[len - fade + i] * (1 - t);
      }
    }
    return buf;
  }

  function buildNode(buf, filterConfigs, baseScale) {
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    let last = src;
    for (const fc of filterConfigs) {
      const f = audioCtx.createBiquadFilter();
      f.type = fc.type;
      f.frequency.value = fc.freq;
      if (fc.Q) f.Q.value = fc.Q;
      last.connect(f);
      last = f;
    }
    const g = audioCtx.createGain();
    g.gain.value = 0;
    last.connect(g).connect(dspMaster);
    src.start();
    return { gain: g, scale: baseScale };
  }

  function initDspLayers() {
    const sr = audioCtx.sampleRate;
    // 1. Soft Rain
    dspNodes.softRain = buildNode(
      makeLoopBuf(6, (d, n) => {
        let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0;
        for (let i = 0; i < n; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886*b0 + w*0.0555179; b1 = 0.99332*b1 + w*0.0750759;
          b2 = 0.96900*b2 + w*0.1538520; b3 = 0.86650*b3 + w*0.3104856;
          b4 = 0.55000*b4 + w*0.5329522; b5 = -0.7616*b5 - w*0.0168980;
          const drop = Math.random() < 0.002 ? Math.random() * 0.35 : 0;
          d[i] = Math.max(-1, Math.min(1, (b0+b1+b2+b3+b4+b5+b6+w*0.5362)*0.052 + drop*0.25));
          b6 = w*0.115926;
        }
      }),
      [{ type: "highpass", freq: 380 }, { type: "lowpass", freq: 3900 }],
      0.34
    );

    // 2. Deep Brown Noise
    dspNodes.deepBrown = buildNode(
      makeLoopBuf(6, (d, n) => {
        let last = 0;
        for (let i = 0; i < n; i++) {
          last = (last + 0.022 * (Math.random() * 2 - 1)) / 1.022;
          d[i] = Math.max(-1, Math.min(1, last * 3.3));
        }
      }),
      [{ type: "lowpass", freq: 320 }],
      0.42
    );

    // 3. Bedroom Fan
    dspNodes.bedroomFan = buildNode(
      makeLoopBuf(5, (d, n) => {
        let last = 0;
        for (let i = 0; i < n; i++) {
          last = 0.92 * last + 0.08 * (Math.random() * 2 - 1);
          const hum = Math.sin((2 * Math.PI * 108 * i) / sr) * 0.032;
          d[i] = Math.max(-1, Math.min(1, last * 2.1 + hum));
        }
      }),
      [{ type: "lowpass", freq: 640 }],
      0.32
    );

    // 4. Fireplace
    dspNodes.fireplace = buildNode(
      makeLoopBuf(6, (d, n) => {
        let last = 0, env = 0;
        for (let i = 0; i < n; i++) {
          const w = Math.random() * 2 - 1;
          last = (last + 0.03 * w) / 1.03;
          if (Math.random() < 0.00055) env = 0.7 + Math.random() * 0.3;
          env *= 0.992;
          const crackle = env * w * 0.55;
          d[i] = Math.max(-1, Math.min(1, last * 2.2 + crackle));
        }
      }),
      [{ type: "lowpass", freq: 2400 }],
      0.36
    );

    // 5. Night Ocean (slow 8s wave swell)
    dspNodes.nightOcean = buildNode(
      makeLoopBuf(8, (d, n, ch) => {
        let last = 0;
        for (let i = 0; i < n; i++) {
          const swell = 0.42 + 0.58 * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n + ch * 0.35));
          last = (last + 0.045 * (Math.random() * 2 - 1)) / 1.045;
          d[i] = Math.max(-1, Math.min(1, last * 2.8 * swell));
        }
      }),
      [{ type: "lowpass", freq: 950 }],
      0.38
    );

    // 6. Soft Thunder (deep distant rumble)
    dspNodes.softThunder = buildNode(
      makeLoopBuf(9, (d, n) => {
        let last = 0;
        for (let i = 0; i < n; i++) {
          const roll = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin((2 * Math.PI * i) / n), 2);
          last = (last + 0.015 * (Math.random() * 2 - 1)) / 1.015;
          d[i] = Math.max(-1, Math.min(1, last * 4.0 * roll));
        }
      }),
      [{ type: "lowpass", freq: 170 }],
      0.48
    );

    // 7. Forest Stream
    dspNodes.forestStream = buildNode(
      makeLoopBuf(5, (d, n) => {
        let b0=0,b1=0;
        for (let i = 0; i < n; i++) {
          const w = Math.random() * 2 - 1;
          const mod = 0.65 + 0.35 * Math.sin((2 * Math.PI * 1.4 * i) / sr);
          b0 = 0.96 * b0 + 0.04 * w;
          b1 = 0.80 * b1 + 0.20 * w;
          d[i] = Math.max(-1, Math.min(1, (b0 * 1.4 + b1 * 0.55) * mod));
        }
      }),
      [{ type: "bandpass", freq: 1150, Q: 0.7 }],
      0.34
    );

    // 8. Pine Wind
    dspNodes.pineWind = buildNode(
      makeLoopBuf(7, (d, n) => {
        let last = 0;
        for (let i = 0; i < n; i++) {
          const gust = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin((2 * Math.PI * i) / n));
          last = 0.94 * last + 0.06 * (Math.random() * 2 - 1);
          d[i] = Math.max(-1, Math.min(1, last * 2.6 * gust));
        }
      }),
      [{ type: "bandpass", freq: 520, Q: 1.1 }],
      0.36
    );

    // 9. Warm Pink Noise
    dspNodes.warmPink = buildNode(
      makeLoopBuf(6, (d, n) => {
        let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0;
        for (let i = 0; i < n; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886*b0 + w*0.0555179; b1 = 0.99332*b1 + w*0.0750759;
          b2 = 0.96900*b2 + w*0.1538520; b3 = 0.86650*b3 + w*0.3104856;
          b4 = 0.55000*b4 + w*0.5329522; b5 = -0.7616*b5 - w*0.0168980;
          d[i] = Math.max(-1, Math.min(1, (b0+b1+b2+b3+b4+b5+b6+w*0.5362)*0.052));
          b6 = w*0.115926;
        }
      }),
      [{ type: "lowpass", freq: 1650 }],
      0.30
    );
  }

  function setDspMix(layerMap, masterLevel, rampSec = 0.14) {
    ensureCtx();
    for (const key of Object.keys(dspNodes)) {
      const lvl = layerMap[key] || 0;
      const node = dspNodes[key];
      safeRamp(node.gain.gain, lvl * node.scale, rampSec);
    }
    safeRamp(dspMaster.gain, masterLevel, rampSec);
  }

  function setSingleLayerGain(key, lvl) {
    ensureCtx();
    const node = dspNodes[key];
    if (!node) return;
    safeRamp(node.gain.gain, Math.max(0, Math.min(1, lvl)) * node.scale, 0);
    // Ensure master stays audible if sounds are active
    if (soundsPlaying) {
      safeRamp(dspMaster.gain, 0.85, 0);
    }
  }

  function stopDsp() {
    if (dspMaster && audioCtx) {
      safeRamp(dspMaster.gain, 0, 0.16);
    }
  }

  function setVoiceVolume(vol01) {
    const v = Math.max(0.05, Math.min(1, Number(vol01) || 0.92));
    if (voiceGain && audioCtx) {
      safeRamp(voiceGain.gain, v, 0);
    }
    if (currentVoiceAudio) {
      try { currentVoiceAudio.volume = v; } catch (_) {}
    }
  }

  function stopVoice() {
    voicePlayToken++;
    clearTimeout(stepTimeout);
    if (currentVoiceSource) {
      try {
        currentVoiceSource.onended = null;
        currentVoiceSource.stop();
        currentVoiceSource.disconnect();
      } catch (_) {}
      currentVoiceSource = null;
    }
    if (currentVoiceAudio) {
      currentVoiceAudio.onended = null;
      currentVoiceAudio.pause();
      currentVoiceAudio = null;
    }
  }

  async function playVoiceClip(url, vol01, onEnded) {
    stopVoice();
    const token = voicePlayToken;
    ensureCtx();
    setVoiceVolume(vol01);
    try {
      let buffer = decodedVoiceCache.get(url);
      if (!buffer) {
        const res = await fetch(url);
        if (!res.ok) throw new Error("fetch failed");
        const arr = await res.arrayBuffer();
        if (token !== voicePlayToken) return;
        buffer = await new Promise((resolve, reject) => {
          const p = audioCtx.decodeAudioData(arr.slice(0), resolve, reject);
          if (p && typeof p.then === "function") p.then(resolve, reject);
        });
        decodedVoiceCache.set(url, buffer);
      }
      if (token !== voicePlayToken) return;
      if (audioCtx.state === "suspended") await audioCtx.resume().catch(() => {});
      const src = audioCtx.createBufferSource();
      src.buffer = buffer;
      src.connect(voiceGain);
      currentVoiceSource = src;
      src.onended = () => {
        if (token !== voicePlayToken) return;
        if (currentVoiceSource === src) currentVoiceSource = null;
        if (onEnded) onEnded();
      };
      src.start(0);
    } catch (_) {
      if (token !== voicePlayToken) return;
      const audio = new Audio(url);
      try { audio.volume = Math.max(0.05, Math.min(1, vol01)); } catch (__) {}
      currentVoiceAudio = audio;
      audio.onended = () => {
        if (token !== voicePlayToken) return;
        if (onEnded) onEnded();
      };
      audio.play().catch(() => {});
    }
  }

  function setIslandLive(phoneIdx, text) {
    [1, 2, 3].forEach((i) => {
      const el = document.getElementById(`island-${i}`);
      const dot = document.getElementById(`island-dot-${i}`);
      if (!el) return;
      const on = i === phoneIdx && Boolean(text);
      el.classList.toggle("live", on);
      if (dot) dot.textContent = on ? text : "";
    });
  }

  function stopEverything(exceptOwner) {
    if (exceptOwner !== "drift") closeDriftPlayer(false);
    if (exceptOwner !== "story") closeStoryPlayer(false);
    if (exceptOwner !== "sounds") stopSoundsPlayback(false);
    stopVoice();
    if (exceptOwner !== "sounds") stopDsp();
    document.querySelectorAll(".drift-sample-btn.playing, .story-sample-btn.playing").forEach((b) => {
      b.classList.remove("playing");
      b.textContent = "▶ Sample";
    });
    if (!exceptOwner) {
      activeOwner = null;
      setIslandLive(0, "");
    }
  }

  // Load audio manifest with shared promise so fast taps never silently drop
  const manifestReady = fetch("./assets/demo/manifest.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { manifest = d; return d; })
    .catch(() => null);

  async function ensureManifest() {
    if (manifest) return manifest;
    return await manifestReady;
  }

  // =========================================================================
  // PHONE 1: MIND DRIFT (Female Voice Word Drift - Lumi & Willow)
  // =========================================================================
  const DRIFT_GUIDES = [
    { key: "lumi", name: "Lumi", tag: "Warm Bedroom · Alto", badge: "Free", img: "./assets/demo/img/guide_lumi.jpg" },
    { key: "willow", name: "Willow", tag: "Moonlit Ocean · Whisper", badge: "Plus", img: "./assets/demo/img/guide_willow.jpg" }
  ];
  const DRIFT_PACES = [
    { label: "Gentle", pauseMs: 2600 },
    { label: "Deep Drift", pauseMs: 3800 },
    { label: "Active Mind", pauseMs: 1800 }
  ];
  const DRIFT_BEDS = [
    { key: "softRain", label: "Soft Rain" },
    { key: "deepBrown", label: "Deep Brown" },
    { key: "silence", label: "Pure Voice" }
  ];

  let driftGuideIdx = 0;
  let driftPaceIdx = 0;
  let driftBedIdx = 0;
  let driftPlaying = false;
  let driftCueIdx = 0;

  function renderDriftHome() {
    const g = DRIFT_GUIDES[driftGuideIdx];
    document.getElementById("drift-img").src = g.img;
    document.getElementById("drift-name").textContent = g.name;
    document.getElementById("drift-tag").textContent = g.tag;
    document.getElementById("drift-badge").textContent = g.badge;
    document.getElementById("drift-note-for").textContent = `NOTE FOR ${g.name.toUpperCase()}`;
    document.getElementById("drift-pace-chip").textContent = DRIFT_PACES[driftPaceIdx].label + " ↕";
    document.getElementById("drift-bed-chip").textContent = DRIFT_BEDS[driftBedIdx].label + " ↕";
    document.getElementById("drift-begin-btn").textContent = `▶ Begin with ${g.name}`;
    document.querySelectorAll(".drift-dot").forEach((d, idx) => d.classList.toggle("active", idx === driftGuideIdx));
  }

  function playDriftCue() {
    if (!driftPlaying || !manifest) return;
    const g = DRIFT_GUIDES[driftGuideIdx];
    const list = manifest.drift[g.key] || [];
    if (!list.length) return;
    const item = list[driftCueIdx % list.length];
    document.getElementById("drift-caption").textContent = `“${item.text}”`;
    document.getElementById("drift-progress").style.width = `${Math.round(((driftCueIdx % list.length) + 1) / list.length * 100)}%`;
    const pauseSec = (DRIFT_PACES[driftPaceIdx].pauseMs / 1000 + Math.min(driftCueIdx * 0.4, 2.5)).toFixed(1);
    document.getElementById("drift-caption-note").textContent = `Cue ${(driftCueIdx % list.length) + 1} of ${list.length} · Next pause ${pauseSec}s`;

    const vol = Number(document.getElementById("drift-vol").value) / 100;
    playVoiceClip(item.file, vol, () => {
      if (!driftPlaying) return;
      const delay = DRIFT_PACES[driftPaceIdx].pauseMs + Math.min(driftCueIdx * 400, 2500);
      driftCueIdx++;
      stepTimeout = setTimeout(playDriftCue, delay);
    });
  }

  async function openDriftPlayer() {
    stopEverything("drift");
    activeOwner = "drift";
    driftPlaying = true;
    driftCueIdx = 0;
    ensureCtx();
    const g = DRIFT_GUIDES[driftGuideIdx];
    const bed = DRIFT_BEDS[driftBedIdx];
    document.getElementById("drift-player-img").src = g.img;
    document.getElementById("drift-player-title").textContent = `${g.name} · Mind Drift`;
    document.getElementById("drift-player-sub").textContent = `${DRIFT_PACES[driftPaceIdx].label} · ${bed.label}`;
    document.getElementById("drift-play-toggle").textContent = "❚❚";
    const playerEl = document.getElementById("drift-player");
    playerEl.classList.add("open");
    playerEl.closest(".sim-screen")?.classList.add("player-open");
    setIslandLive(3, "DRIFTING");
    if (bed.key !== "silence") {
      setDspMix({ [bed.key]: 0.55 }, 0.48);
    } else {
      stopDsp();
    }
    await ensureManifest();
    if (driftPlaying && activeOwner === "drift") playDriftCue();
  }

  function closeDriftPlayer(clearIsland = true) {
    driftPlaying = false;
    const playerEl = document.getElementById("drift-player");
    playerEl.classList.remove("open");
    playerEl.closest(".sim-screen")?.classList.remove("player-open");
    if (activeOwner === "drift") {
      stopVoice();
      stopDsp();
      activeOwner = null;
      if (clearIsland) setIslandLive(0, "");
    }
  }

  document.getElementById("drift-prev").addEventListener("click", () => {
    driftGuideIdx = (driftGuideIdx - 1 + DRIFT_GUIDES.length) % DRIFT_GUIDES.length;
    renderDriftHome();
  });
  document.getElementById("drift-next").addEventListener("click", () => {
    driftGuideIdx = (driftGuideIdx + 1) % DRIFT_GUIDES.length;
    renderDriftHome();
  });
  document.querySelectorAll(".drift-dot").forEach((dot, idx) => {
    dot.addEventListener("click", () => {
      driftGuideIdx = idx;
      renderDriftHome();
    });
  });
  document.getElementById("drift-pace-chip").addEventListener("click", () => {
    driftPaceIdx = (driftPaceIdx + 1) % DRIFT_PACES.length;
    renderDriftHome();
  });
  document.getElementById("drift-bed-chip").addEventListener("click", () => {
    driftBedIdx = (driftBedIdx + 1) % DRIFT_BEDS.length;
    renderDriftHome();
  });
  document.getElementById("drift-begin-btn").addEventListener("click", openDriftPlayer);
  document.getElementById("drift-close").addEventListener("click", () => closeDriftPlayer(true));
  document.getElementById("drift-play-toggle").addEventListener("click", () => {
    if (driftPlaying) {
      driftPlaying = false;
      stopVoice();
      stopDsp();
      document.getElementById("drift-play-toggle").textContent = "▶";
      setIslandLive(3, "PAUSED");
    } else {
      driftPlaying = true;
      document.getElementById("drift-play-toggle").textContent = "❚❚";
      const bed = DRIFT_BEDS[driftBedIdx];
      if (bed.key !== "silence") setDspMix({ [bed.key]: 0.55 }, 0.48);
      setIslandLive(3, "DRIFTING");
      playDriftCue();
    }
  });
  document.getElementById("drift-next-cue").addEventListener("click", () => {
    driftCueIdx++;
    if (!driftPlaying) driftPlaying = true;
    document.getElementById("drift-play-toggle").textContent = "❚❚";
    playDriftCue();
  });
  document.getElementById("drift-vol").addEventListener("input", (e) => {
    if (activeOwner === "drift") {
      setVoiceVolume(Number(e.target.value) / 100);
    }
  });
  document.getElementById("drift-sample-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn.classList.contains("playing")) {
      stopEverything(null);
      return;
    }
    stopEverything("sample");
    activeOwner = "sample";
    ensureCtx();
    await ensureManifest();
    if (!manifest || activeOwner !== "sample") return;
    const g = DRIFT_GUIDES[driftGuideIdx];
    const clip = (manifest.drift[g.key] || [])[1] || (manifest.drift[g.key] || [])[0];
    if (!clip) return;
    btn.classList.add("playing");
    btn.textContent = "■ Stop";
    setIslandLive(3, "SAMPLE");
    playVoiceClip(clip.file, 0.94, () => {
      btn.classList.remove("playing");
      btn.textContent = "▶ Sample";
      setIslandLive(0, "");
      activeOwner = null;
    });
  });

  // =========================================================================
  // PHONE 2: BEDTIME STORIES (Willow / Theo / Marcus)
  // =========================================================================
  const STORIES = {
    glasshouse: { title: "The Night Glasshouse", guide: "Willow", bed: "softRain", bedName: "Soft Rain", img: "./assets/demo/img/guide_willow.jpg" },
    watchmaker: { title: "The Watchmaker’s Quiet Bench", guide: "Theo", bed: "fireplace", bedName: "Fireplace", img: "./assets/demo/img/guide_theo.jpg" },
    harbor:     { title: "The Last Harbor Ferry", guide: "Marcus", bed: "nightOcean", bedName: "Night Ocean", img: "./assets/demo/img/guide_marcus.jpg" }
  };
  let selectedStory = "glasshouse";
  let storyPlaying = false;
  let storyBeatIdx = 0;

  function selectStory(key) {
    selectedStory = key;
    document.querySelectorAll(".story-card").forEach((c) => c.classList.toggle("selected", c.dataset.story === key));
    document.getElementById("story-begin-btn").textContent = `▶ Begin Story · ${STORIES[key].guide}`;
  }

  function playStoryBeat() {
    if (!storyPlaying || !manifest) return;
    const list = manifest.stories[selectedStory] || [];
    if (!list.length) return;
    const beat = list[storyBeatIdx % list.length];
    document.getElementById("story-caption").textContent = beat.text;
    document.getElementById("story-progress").style.width = `${Math.round(((storyBeatIdx % list.length) + 1) / list.length * 100)}%`;
    document.getElementById("story-caption-note").textContent = `Opening excerpt ${(storyBeatIdx % list.length) + 1} of ${list.length} · Full 25-min story in iOS app`;

    const vol = Number(document.getElementById("story-vol").value) / 100;
    playVoiceClip(beat.file, vol, () => {
      if (!storyPlaying) return;
      storyBeatIdx++;
      if (storyBeatIdx >= list.length) {
        document.getElementById("story-caption-note").textContent = "Web excerpt finished · Ambience continues softly";
        return;
      }
      stepTimeout = setTimeout(playStoryBeat, Math.round((beat.pause || 2.2) * 1000));
    });
  }

  async function openStoryPlayer() {
    stopEverything("story");
    activeOwner = "story";
    storyPlaying = true;
    storyBeatIdx = 0;
    ensureCtx();
    const st = STORIES[selectedStory];
    document.getElementById("story-player-img").src = st.img;
    document.getElementById("story-player-title").textContent = st.title;
    document.getElementById("story-player-sub").textContent = `${st.guide} · ${st.bedName}`;
    document.getElementById("story-play-toggle").textContent = "❚❚";
    const playerEl = document.getElementById("story-player");
    playerEl.classList.add("open");
    playerEl.closest(".sim-screen")?.classList.add("player-open");
    setIslandLive(1, "STORY");
    setDspMix({ [st.bed]: 0.58 }, 0.45);
    await ensureManifest();
    if (storyPlaying && activeOwner === "story") playStoryBeat();
  }

  function closeStoryPlayer(clearIsland = true) {
    storyPlaying = false;
    const playerEl = document.getElementById("story-player");
    playerEl.classList.remove("open");
    playerEl.closest(".sim-screen")?.classList.remove("player-open");
    if (activeOwner === "story") {
      stopVoice();
      stopDsp();
      activeOwner = null;
      if (clearIsland) setIslandLive(0, "");
    }
  }

  document.querySelectorAll(".story-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest(".story-sample-btn")) return;
      selectStory(card.dataset.story);
    });
  });
  document.querySelectorAll(".story-sample-btn").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const key = btn.dataset.story;
      selectStory(key);
      if (btn.classList.contains("playing")) {
        stopEverything(null);
        return;
      }
      stopEverything("sample");
      activeOwner = "sample";
      ensureCtx();
      await ensureManifest();
      if (!manifest || activeOwner !== "sample") return;
      const beat = (manifest.stories[key] || [])[0];
      if (!beat) return;
      btn.classList.add("playing");
      btn.textContent = "■ Stop";
      setIslandLive(1, "SAMPLE");
      setDspMix({ [STORIES[key].bed]: 0.48 }, 0.40);
      playVoiceClip(beat.file, 0.94, () => {
        btn.classList.remove("playing");
        btn.textContent = "▶ Sample";
        stopDsp();
        setIslandLive(0, "");
        activeOwner = null;
      });
    });
  });
  document.getElementById("story-begin-btn").addEventListener("click", openStoryPlayer);
  document.getElementById("story-close").addEventListener("click", () => closeStoryPlayer(true));
  document.getElementById("story-play-toggle").addEventListener("click", () => {
    const st = STORIES[selectedStory];
    if (storyPlaying) {
      storyPlaying = false;
      stopVoice();
      stopDsp();
      document.getElementById("story-play-toggle").textContent = "▶";
      setIslandLive(1, "PAUSED");
    } else {
      storyPlaying = true;
      if (manifest && storyBeatIdx >= (manifest.stories[selectedStory] || []).length) storyBeatIdx = 0;
      document.getElementById("story-play-toggle").textContent = "❚❚";
      setDspMix({ [st.bed]: 0.58 }, 0.45);
      setIslandLive(1, "STORY");
      playStoryBeat();
    }
  });
  document.getElementById("story-next-beat").addEventListener("click", () => {
    storyBeatIdx++;
    if (!storyPlaying) {
      storyPlaying = true;
      setDspMix({ [STORIES[selectedStory].bed]: 0.58 }, 0.45);
    }
    document.getElementById("story-play-toggle").textContent = "❚❚";
    playStoryBeat();
  });
  document.getElementById("story-vol").addEventListener("input", (e) => {
    if (activeOwner === "story") {
      setVoiceVolume(Number(e.target.value) / 100);
    }
  });

  // =========================================================================
  // PHONE 3: NIGHT SOUNDSCAPES MIXER (9 Live Stereo DSP Layers)
  // =========================================================================
  const SOUND_LABELS = {
    softRain: "Soft Rain",
    deepBrown: "Deep Brown",
    bedroomFan: "Bedroom Fan",
    fireplace: "Fireplace",
    nightOcean: "Night Ocean",
    softThunder: "Soft Thunder",
    forestStream: "Forest Stream",
    pineWind: "Pine Wind",
    warmPink: "Warm Pink"
  };
  const SCENES = {
    rainyCabin:    { softRain: 0.72, fireplace: 0.52, deepBrown: 0.48 },
    midnightCoast: { nightOcean: 0.78, pineWind: 0.46 },
    quietFan:      { bedroomFan: 0.74, deepBrown: 0.44 }
  };

  let soundMix = { ...SCENES.rainyCabin };
  let soundsPlaying = false;
  let soundsDur = 30;

  function renderSoundMixerUI() {
    const keys = Object.keys(soundMix);
    document.getElementById("sounds-active-count").textContent = `${keys.length} / 4 active`;
    document.querySelectorAll(".sound-tile").forEach((tile) => {
      const k = tile.dataset.sound;
      const active = soundMix[k] !== undefined;
      tile.classList.toggle("active", active);
      const bar = tile.querySelector(".sound-tile-bar");
      if (bar) bar.style.width = active ? `${Math.max(14, Math.round(soundMix[k] * 34))}px` : "12px";
    });
    const mixBox = document.getElementById("sounds-mix-rows");
    mixBox.innerHTML = "";
    for (const k of keys) {
      const row = document.createElement("div");
      row.className = "mix-row";
      row.innerHTML = `<span class="mix-name">${SOUND_LABELS[k]}</span><input class="mix-slider" type="range" min="15" max="100" value="${Math.round(soundMix[k] * 100)}" data-sound="${k}">`;
      const sl = row.querySelector("input");
      const onMixSlide = (e) => {
        soundMix[k] = Number(e.target.value) / 100;
        const tile = document.querySelector(`.sound-tile[data-sound="${k}"] .sound-tile-bar`);
        if (tile) tile.style.width = `${Math.max(14, Math.round(soundMix[k] * 34))}px`;
        if (soundsPlaying) setSingleLayerGain(k, soundMix[k]);
      };
      sl.addEventListener("input", onMixSlide);
      sl.addEventListener("change", onMixSlide);
      mixBox.appendChild(row);
    }
    const audBtn = document.getElementById("sounds-audition-btn");
    const ctaBtn = document.getElementById("sounds-play-btn");
    audBtn.classList.toggle("playing", soundsPlaying);
    audBtn.textContent = soundsPlaying ? "❚❚ Listening" : "▶ Audition";
    ctaBtn.textContent = soundsPlaying
      ? `❚❚ Pause Soundscape (${soundsDur === 0 ? "∞" : soundsDur + "m"})`
      : "▶ Play Soundscape";
  }

  function startSoundsPlayback() {
    stopEverything("sounds");
    activeOwner = "sounds";
    soundsPlaying = true;
    setDspMix(soundMix, 0.85, 0.14);
    setIslandLive(2, "MIXING");
    renderSoundMixerUI();
  }

  function stopSoundsPlayback(clearIsland = true) {
    soundsPlaying = false;
    if (activeOwner === "sounds") {
      stopDsp();
      activeOwner = null;
      if (clearIsland) setIslandLive(0, "");
    }
    renderSoundMixerUI();
  }

  document.querySelectorAll(".scene-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".scene-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      soundMix = { ...SCENES[btn.dataset.scene] };
      renderSoundMixerUI();
      if (soundsPlaying) setDspMix(soundMix, 0.85);
    });
  });

  document.querySelectorAll(".sound-tile").forEach((tile) => {
    tile.addEventListener("click", () => {
      const k = tile.dataset.sound;
      const keys = Object.keys(soundMix);
      if (soundMix[k] !== undefined) {
        if (keys.length <= 1) return; // keep at least 1 sound active
        delete soundMix[k];
      } else {
        if (keys.length >= 4) delete soundMix[keys[0]];
        soundMix[k] = 0.62;
      }
      document.querySelectorAll(".scene-btn").forEach((b) => b.classList.remove("active"));
      renderSoundMixerUI();
      if (soundsPlaying) setDspMix(soundMix, 0.85);
    });
  });

  document.querySelectorAll(".dur-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".dur-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      soundsDur = Number(btn.dataset.min);
      renderSoundMixerUI();
    });
  });

  document.getElementById("sounds-audition-btn").addEventListener("click", () => {
    if (soundsPlaying) stopSoundsPlayback(true); else startSoundsPlayback();
  });
  document.getElementById("sounds-play-btn").addEventListener("click", () => {
    if (soundsPlaying) stopSoundsPlayback(true); else startSoundsPlayback();
  });

  // Initial render
  renderDriftHome();
  selectStory("glasshouse");
  renderSoundMixerUI();
})();
