// 仅由构建器内联进带声音的游戏，不捕获模块变量。文件和音轨不属于组件状态或应用源码。
export function createGameAudio() {
  const host = document.createElement("aside");
  host.setAttribute("data-atoms-sound", "");
  const panel = host.attachShadow({ mode: "closed" });
  panel.innerHTML = `
    <style>
      :host{all:initial;position:fixed;right:max(10px,env(safe-area-inset-right));bottom:max(10px,env(safe-area-inset-bottom));z-index:2147483646;color-scheme:light;display:block}
      *{box-sizing:border-box}
      section,button{font:14px/1.5 system-ui,sans-serif;color:#19263a}
      button{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #d6dee9;background:white;min-height:36px;border-radius:12px;padding:7px 12px;font-weight:600}
      button:hover{background:#eef2ff}
      button:disabled{opacity:.55;cursor:default}
      :focus-visible{outline:2px solid #4055d7;outline-offset:2px}
      #toggle{float:right;color:white;background:#18243e;border-color:#ffffff50;box-shadow:0 2px 12px #14264a30;border-radius:22px}
      section{width:min(304px,calc(100vw - 28px));max-height:calc(100dvh - 90px);overflow:auto;overscroll-behavior:contain;background:#fff;border-radius:18px;border:1px solid #dfe6f1;box-shadow:0 6px 36px #12264533;margin:0 0 10px;padding:16px}
      header,label,footer{display:flex;align-items:center;gap:8px}
      header{justify-content:space-between;margin-bottom:12px}
      strong{font-size:16px} input{min-width:0;accent-color:#4256d4}
      label{margin-top:10px} header label{margin:0}
      input[type=range]{flex:1;margin:0 0 0 8px}
      #rights,#mute{width:17px;height:17px;margin:0}
      output{min-width:36px;text-align:right;font-variant-numeric:tabular-nums}
      .picker{position:relative;display:block;text-align:center;padding:9px;background:#f1f4ff;border:1px dashed #8596e1;color:#263576;border-radius:10px}
      .picker:focus-within{outline:2px solid #4055d7;outline-offset:2px}
      .picker:has(:disabled){opacity:.52}
      #track{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
      #track:disabled{cursor:default}
      p{font-size:12px;color:#536482;margin:8px 0}
      #status{color:#224798;font-size:13px}
      footer{margin-top:12px}#play{background:#4055d7;color:white;border-color:transparent;flex:1}
    </style>
    <section id="settings" aria-label="游戏声音设置" hidden>
      <header><strong>声音设置</strong><label><input id="mute" type="checkbox">静音</label></header>
      <label>音效音量<input id="effects" type="range" min="0" max="100" value="65"><output id="effectLevel" aria-hidden="true">65%</output></label>
      <label>背景音量<input id="music" type="range" min="0" max="100" value="35"><output id="musicLevel" aria-hidden="true">35%</output></label>
      <label><input id="rights" type="checkbox">我有权使用此音轨</label>
      <label class="picker">选择本地音轨<input id="track" type="file" accept="audio/*" disabled></label>
      <p>仅限本页使用，刷新后清空。文件不会上传或随游戏分享。请选择浏览器支持的单声道或双声道音频，最大 8 MB、5 分钟。</p>
      <p id="status" role="status">未选择音轨，可直接游玩。</p>
      <footer><button type="button" id="play" disabled>播放</button><button type="button" id="clear" disabled>移除</button></footer>
    </section>
    <button id="toggle" type="button" aria-controls="settings" aria-expanded="false">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4 5 9H2v6h3l6 5zM15 8q4 4 0 8M18 4q8 8 0 16"/></svg>声音
    </button>`;
  document.body.append(host);
  const get = <T extends HTMLElement>(id: string) => panel.getElementById(id) as T;
  const settings = get("settings"), toggle = get("toggle"), status = get("status");
  const mute = get<HTMLInputElement>("mute"), effects = get<HTMLInputElement>("effects");
  const music = get<HTMLInputElement>("music"), rights = get<HTMLInputElement>("rights");
  const track = get<HTMLInputElement>("track"), play = get<HTMLButtonElement>("play");
  const clear = get<HTMLButtonElement>("clear");
  let context: AudioContext | undefined;
  let samples: GainNode | undefined, background: GainNode | undefined;
  let buffer: AudioBuffer | undefined, player: AudioBufferSourceNode | undefined;
  const active = new Set<AudioBufferSourceNode>();
  const last = new Map<string, number>();
  let unlocked = false, disposed = false, running = false, wantsMusic = false;
  let offset = 0, startedAt = 0, revision = 0;
  const unsupported = "当前环境无法启用声音，仍可继续游戏。";

  function volume() {
    if (samples) samples.gain.value = mute.checked ? 0 : effects.valueAsNumber / 100;
    if (background) background.gain.value = mute.checked ? 0 : music.valueAsNumber / 100;
    get("effectLevel").textContent = effects.value + "%";
    get("musicLevel").textContent = music.value + "%";
    toggle.setAttribute("aria-label", mute.checked ? "声音，已静音" : "声音");
  }
  function enable() {
    if (!unlocked || disposed) return;
    try {
      if (!context) {
        const audio = new AudioContext();
        samples = audio.createGain();
        background = audio.createGain();
        samples.connect(audio.destination);
        background.connect(audio.destination);
        context = audio;
        volume();
      }
      if (context.state === "suspended") {
        context.resume().catch(() => { if (!disposed) status.textContent = unsupported; });
      }
      return context;
    } catch {
      status.textContent = unsupported;
    }
  }
  function gesture(e: Event) {
    if (!e.isTrusted || disposed) return;
    unlocked = true;
    if (context?.state === "suspended") enable();
  }
  const gestures = ["pointerdown", "pointerup", "click", "keydown", "touchend"];
  for (const name of gestures) window.addEventListener(name, gesture, true);

  // 短促的衰减噪声模拟物体接触，固定三种反馈，没有振荡器、音符、节拍或序列接口。
  function feedback(kind: string) {
    if (!running || document.hidden || mute.checked || !effects.valueAsNumber || disposed) return;
    const length = kind === "collision" ? 0.095 : kind === "click" ? 0.022 : kind === "score" ? 0.065 : 0;
    const audio = context;
    if (!length || !audio || !samples || audio.currentTime - (last.get(kind) ?? -1) < 0.08) return;
    last.set(kind, audio.currentTime);
    try {
      const noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate);
      const data = noise.getChannelData(0);
      let smooth = 0;
      for (let i = 0; i < data.length; i++) {
        const x = Math.random() * 2 - 1;
        smooth += (x - smooth) * 0.16;
        const grain = kind === "collision" ? smooth : kind === "score" ? (x - smooth) * 0.25 : x * 0.4;
        data[i] = grain * Math.min(1, i / 20) * (1 - i / data.length) ** 3;
      }
      const sound = audio.createBufferSource();
      sound.buffer = noise;
      sound.connect(samples);
      sound.onended = () => { active.delete(sound); sound.disconnect(); };
      sound.start();
      active.add(sound);
    } catch { status.textContent = unsupported; }
  }

  function freeze(reset: boolean) {
    if (player && buffer && context) {
      offset = (offset + context.currentTime - startedAt) % buffer.duration;
      player.stop();
      player.disconnect();
      player = undefined;
    }
    if (reset) offset = 0;
  }
  function sync() {
    if (!buffer || disposed) return;
    if (running && wantsMusic && !document.hidden && !player && context && background) {
      try {
        const source = context.createBufferSource();
        source.loop = true;
        source.buffer = buffer;
        source.connect(background);
        startedAt = context.currentTime;
        source.start(0, offset);
        player = source;
      } catch {
        wantsMusic = false;
        status.textContent = unsupported;
        return;
      }
    }
    play.textContent = wantsMusic ? "暂停音轨" : "播放";
    status.textContent = player ? "本地音轨循环播放中。" : wantsMusic ? "等待游戏开始或继续。" : "本地音轨已就绪。";
  }
  function silence(reset: boolean) {
    for (const sound of active) { sound.stop(); sound.disconnect(); }
    active.clear();
    last.clear();
    freeze(reset);
  }
  function run(reset: boolean) {
    if (disposed || !unlocked) return;
    if (reset) silence(true);
    running = true;
    enable();
    sync();
  }
  function pause(reset: boolean) {
    running = false;
    // 结束与最后一次碰撞可能发生在同一帧。只让已经触发的短音自然结束，暂停则立即静音。
    if (reset) freeze(true);
    else silence(false);
    sync();
  }
  function visibility() {
    if (document.hidden) silence(false);
    sync();
  }
  function remove() {
    revision++;
    freeze(true);
    wantsMusic = false;
    buffer = undefined;
    track.value = "";
    play.disabled = clear.disabled = true;
    play.textContent = "播放";
    status.textContent = "未选择音轨，可直接游玩。";
  }
  // 不把文件名、文件对象、解码结果或原始异常交给组件、日志、外层页面或网络。
  const read = Blob.prototype.arrayBuffer;
  const decode = window.AudioContext?.prototype.decodeAudioData;
  async function select() {
    const file = track.files?.[0];
    if (!file || !rights.checked || disposed) return;
    remove();
    const token = revision;
    if (!file.size || file.size > 8 * 1024 * 1024 || (file.type && !file.type.startsWith("audio/"))) {
      status.textContent = "请选择不超过 8 MB 的本地音频文件。";
      return;
    }
    const audio = enable();
    if (!audio || !decode) { status.textContent = unsupported; return; }
    clear.disabled = false;
    status.textContent = "正在本地读取音轨…";
    try {
      const bytes = await read.call(file);
      if (revision !== token) return;
      const decoded = await decode.call(audio, bytes);
      if (revision !== token) return;
      if (decoded.duration <= 0 || decoded.duration > 300 || decoded.numberOfChannels > 2) {
        status.textContent = "请选择 5 分钟内的单声道或双声道音轨。";
        return;
      }
      buffer = decoded;
      play.disabled = false;
      sync();
    } catch {
      if (revision === token) status.textContent = "无法解码该文件，请更换音轨或继续无背景音游戏。";
    }
  }
  function show(open: boolean) {
    settings.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) mute.focus();
    else toggle.focus();
  }
  toggle.onclick = () => show(settings.hidden);
  for (const name of ["pointerdown", "pointerup", "click", "keydown", "keyup", "touchstart", "touchend"]) {
    panel.addEventListener(name, e => {
      e.stopPropagation();
      if (e instanceof KeyboardEvent && e.key === "Escape") show(false);
    });
  }
  mute.onchange = effects.oninput = music.oninput = volume;
  rights.onchange = () => {
    track.disabled = !rights.checked;
    if (!rights.checked) remove();
  };
  track.onchange = () => { void select(); };
  clear.onclick = remove;
  play.onclick = () => {
    if (!buffer || !enable()) return;
    wantsMusic = !wantsMusic;
    if (!wantsMusic) freeze(false);
    sync();
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    window.removeEventListener("pagehide", dispose);
    document.removeEventListener("visibilitychange", visibility);
    for (const name of gestures) window.removeEventListener(name, gesture, true);
    silence(true);
    remove();
    samples?.disconnect();
    background?.disconnect();
    void context?.close().catch(() => {});
    host.remove();
  }
  const root = document.getElementById("root");
  let mounted = false;
  const observer = new MutationObserver(() => {
    if (!host.isConnected || !root?.isConnected || (mounted && !root.hasChildNodes())) dispose();
    else if (root.hasChildNodes()) mounted = true;
  });
  observer.observe(document.body, { childList: true });
  if (root) observer.observe(root, { childList: true });
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", dispose);
  return Object.freeze({
    start: () => run(true), resume: () => run(false), restart: () => run(true),
    pause: () => pause(false), stop: () => pause(true), play: feedback,
  });
}
