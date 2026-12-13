"""由 node scripts/test-game-audio-browser.mjs 提供离线游戏和真实 CSP 响应。"""
import io
import json
import os
import sys
import wave

from playwright.sync_api import expect, sync_playwright


def silence():
    """仅在内存中创建 4 秒全零 PCM，用于验证本地解码、进度与回收。"""
    data = io.BytesIO()
    with wave.open(data, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(bytes(4 * 16000 * 2))
    return {"name": "local-silence.wav", "mimeType": "audio/wav", "buffer": data.getvalue()}


# 只观测原生调用和实际连接的增益节点，不替换音频数据、时钟或 Web Audio 实现。
# closed shadow 的引用只存在于这次验收的浏览器上下文中。
PROBE = """
(() => {
  if (location.pathname === "/studio") {
    window.leakedTrack = false;
    window.addEventListener("message", e => {
      if (/local-silence|private-invalid|EncodingError|Unable to decode/i.test(JSON.stringify(e.data)))
        window.leakedTrack = true;
    });
    return;
  }
  const shadow = Element.prototype.attachShadow;
  let host;
  Element.prototype.attachShadow = function (...args) {
    const root = shadow.apply(this, args);
    if (this.hasAttribute("data-atoms-sound")) host = root;
    return root;
  };
  const contexts = [], sources = [], decoded = new WeakSet(), links = new WeakMap();
  const debug = console.debug.bind(console);
  const probe = window.__audioTest = {
    panel: () => host,
    contexts, effects: [], tracks: [], decoded: 0, rejected: 0,
    running: () => contexts.some(ctx => ctx.state === "running"),
    active: () => probe.tracks.filter(row => !row.stopped && !row.ended),
  };
  window.AudioContext = new Proxy(AudioContext, {
    construct(target, args, cls) {
      const ctx = Reflect.construct(target, args, cls);
      contexts.push(ctx);
      return ctx;
    },
  });
  function observe(proto, method, after) {
    const native = proto[method];
    proto[method] = function (...args) {
      const result = native.apply(this, args);
      after(this, args, result);
      return result;
    };
  }
  observe(AudioNode.prototype, "connect", (node, [target]) => links.set(node, target));
  observe(BaseAudioContext.prototype, "decodeAudioData", (_, args, result) => {
    result.then(buffer => {
      decoded.add(buffer);
      probe.decoded++;
    }, () => probe.rejected++);
  });
  for (const proto of [AudioBufferSourceNode.prototype, OscillatorNode.prototype]) {
    observe(proto, "start", (node, args) => {
      const gains = [];
      let target = node;
      for (let i = 0; target && i < 16; i++) {
        if (target instanceof GainNode) gains.push(target.gain);
        if (target === node.context.destination) break;
        target = links.get(target);
      }
      const row = { node, gains, connected: target === node.context.destination,
        decoded: decoded.has(node.buffer), offset: args[1] || 0, duration: node.buffer?.duration,
        stopped: false, ended: false };
      sources.push(row);
      (node.loop ? probe.tracks : probe.effects).push(row);
      node.addEventListener("ended", () => row.ended = true);
    });
  }
  observe(AudioScheduledSourceNode.prototype, "stop", node => {
    const row = sources.find(r => r.node === node);
    if (row) row.stopped = true;
    if (node.loop) debug("audio-test:track-stopped");
  });
  observe(AudioContext.prototype, "close", () => debug("audio-test:closed"));
})();
"""


def button(frame, name):
    return frame.get_by_role("button", name=name, exact=True)


def control(frame, name):
    element = frame.evaluate_handle("id => __audioTest.panel().getElementById(id)", name).as_element()
    assert element, f"缺少声音面板控件 {name}"
    return element


def state(frame, expression):
    return frame.evaluate("() => { const a = __audioTest; return " + expression + " }")


def wait(frame, expression):
    frame.wait_for_function("() => { const a = __audioTest; return " + expression + " }")


def play_move(frame, name, place, score):
    count = state(frame, "a.effects.length")
    button(frame, name).click()
    expect(frame.locator("main")).to_have_attribute("data-place", str(place))
    expect(frame.locator("output")).to_have_text(f"得分 {score}")
    wait(frame, f"a.effects.length > {count} && a.effects.slice({count}).every(s => s.ended)")
    assert state(frame, """a.effects.slice(-1).every(s => s.connected && !s.decoded && s.duration < 0.25 &&
        s.node.buffer.getChannelData(0).some(sample => sample !== 0))"""), "短音效必须真实输出非零采样"


def enter_game(frame, embedded):
    frame.locator('main[data-phase="ready"]').wait_for()
    wait(frame, "a.panel()?.mode === 'closed'")
    assert state(frame, "a.panel().host.isConnected"), "声音面板在游戏初始化过程中已被卸载"
    assert state(frame, "document.querySelector('[data-atoms-sound]').shadowRoot === null")
    assert frame.evaluate("self.origin") == "null", "必须保留无同源权限的 CSP 沙箱"
    assert frame.evaluate("""() => {
        try { void localStorage.length; return false; } catch (e) { return e.name === 'SecurityError'; }
    }""")
    if embedded:
        assert frame.evaluate("""() => {
            try { void parent.document; return false; } catch (e) { return e.name === 'SecurityError'; }
        }""")
    assert state(frame, "!a.effects.length && !a.tracks.length && !a.decoded && !a.running()")
    button(frame, "开始").click()
    wait(frame, "a.running()")
    assert state(frame, "!a.tracks.length && !a.decoded")
    play_move(frame, "向左", 1, 0)
    play_move(frame, "向右", 2, 0)
    play_move(frame, "向右", 3, 10)
    assert state(frame, "new Set(a.effects.map(s => s.duration)).size === 3"), "碰撞、点击和得分反馈应能区分"
    button(frame, "向右").click()
    expect(frame.locator("main")).to_have_attribute("data-phase", "won")
    button(frame, "重开").click()
    expect(frame.locator("output")).to_have_text("得分 0")
    assert state(frame, "!a.tracks.length && !a.decoded")
    control(frame, "toggle").click()
    assert not control(frame, "rights").is_checked() and control(frame, "track").is_disabled()
    assert state(frame, "a.panel().getElementById('track').files.length === 0")
    assert frame.locator("input[type=file]").count() == 0
    print("PASS 手势前静音，未选择音轨时碰撞、移动、得分、通关和重开可用", flush=True)


def mix(frame):
    # 等短音效的瞬态包络结束后，检查真实音源与扬声器之间的增益。
    frame.wait_for_timeout(150)
    return state(frame, "[a.effects, a.tracks].map(rows => rows.at(-1).gains.map(g => g.value))")


def playing(frame, resumed=False):
    wait(frame, "a.running() && a.active().length === 1")
    assert state(frame, "a.active().every(t => t.connected && t.decoded && Math.abs(t.duration - 4) < 0.01)")
    offset = state(frame, "a.active()[0].offset")
    assert (0 < offset < 4 if resumed else offset == 0), f"音轨偏移量有误 {offset}"


def select_file(page, frame, file):
    track = control(frame, "track")
    assert track.is_enabled()
    with page.expect_file_chooser() as selected:
        track.click()
    selected.value.set_files(file)


def select_and_play(page, frame):
    count = state(frame, "a.decoded")
    plays = state(frame, "a.tracks.length")
    select_file(page, frame, silence())
    wait(frame, f"a.decoded === {count + 1} && !a.panel().getElementById('play').disabled")
    assert state(frame, "a.tracks.length") == plays, "导入音轨后需要玩家主动播放"
    control(frame, "play").click()
    playing(frame)


def import_track(page, frame):
    before = state(frame, "a.effects.length")
    control(frame, "rights").click()
    select_and_play(page, frame)
    first_fx, first_music = mix(frame)
    assert first_fx and first_music
    control(frame, "effects").press("Home")
    zero_fx, unaffected_music = mix(frame)
    assert zero_fx != first_fx and unaffected_music == first_music, "音效音量应仅改变音效增益"
    control(frame, "effects").press("End")
    control(frame, "effects").press("ArrowLeft")
    full_fx, normal_music = mix(frame)
    assert full_fx != zero_fx and normal_music == first_music
    control(frame, "music").press("Home")
    unchanged_fx, zero_music = mix(frame)
    assert unchanged_fx == full_fx and zero_music != normal_music and 0 in zero_music
    control(frame, "music").press("End")
    enabled = mix(frame)
    assert enabled[0] == full_fx and min(enabled[1]) > 0 and enabled[0] != enabled[1]
    control(frame, "mute").click()
    assert control(frame, "mute").is_checked()
    silent = mix(frame)
    assert 0 in silent[0] and 0 in silent[1] and silent[0] != enabled[0], "静音必须同时作用于两个通道"
    control(frame, "mute").click()
    assert mix(frame) == enabled, "取消静音应恢复两个通道各自音量"
    control(frame, "play").click()
    wait(frame, "a.tracks.at(-1).stopped && !a.active().length")
    control(frame, "play").click()
    playing(frame, resumed=True)
    assert state(frame, "a.panel().getElementById('track').files.length === 0")
    assert not page.evaluate("window.leakedTrack")
    assert state(frame, "a.effects.length") == before
    expect(frame.locator("main")).to_have_attribute("data-place", "1")
    expect(frame.locator("output")).to_have_text("得分 0")
    control(frame, "toggle").click()
    print("PASS 仅本地解码无声 WAV，手动播放、独立增益、静音恢复和面板暂停续播", flush=True)


def lifecycle(frame):
    play_move(frame, "向右", 2, 0)
    frame.wait_for_timeout(250)
    previous = state(frame, "a.tracks.length")
    button(frame, "暂停").click()
    wait(frame, "a.tracks.at(-1).stopped && !a.active().length")
    before = state(frame, "a.effects.length")
    button(frame, "规则").click()
    expect(frame.locator("p")).to_be_visible()
    assert state(frame, "a.effects.length") == before, "暂停时不应响应播放请求"
    button(frame, "继续").click()
    playing(frame, resumed=True)
    assert state(frame, "a.tracks.length") == previous + 1
    button(frame, "重开").click()
    wait(frame, f"a.tracks.length === {previous + 2} && a.tracks.at(-2).stopped")
    playing(frame)
    button(frame, "结束").click()
    expect(frame.locator("main")).to_have_attribute("data-phase", "over")
    wait(frame, "a.tracks.at(-1).stopped && !a.active().length")
    button(frame, "重开").click()
    playing(frame)
    print("PASS 游戏暂停时停播且忽略音效，继续保留进度，重开从零播放，结束停播", flush=True)


def remove_and_retry(page, frame):
    control(frame, "toggle").click()
    for remove in ("rights", "clear"):
        control(frame, remove).click()
        wait(frame, "a.tracks.at(-1).stopped && !a.active().length")
        assert control(frame, "play").is_disabled() and control(frame, "clear").is_disabled()
        assert not control(frame, "track").input_value()
        assert control(frame, "track").is_disabled() == (remove == "rights")
        if remove == "rights":
            control(frame, "rights").click()
            for size, message in [(0, "8 MB"), (128, "无法解码")]:
                select_file(page, frame, {"name": "private-invalid.wav", "mimeType": "audio/wav", "buffer": bytes(size)})
                wait(frame, f"a.panel().getElementById('status').textContent.includes('{message}')")
                assert "private-invalid" not in control(frame, "status").inner_text()
                assert control(frame, "play").is_disabled() and not control(frame, "track").input_value()
                assert state(frame, "!a.active().length")
            assert state(frame, "a.rejected === 1"), "空文件应提前拦截，非空损坏文件应由浏览器拒绝解码"
            assert not page.evaluate("window.leakedTrack")
        select_and_play(page, frame)
    assert not page.evaluate("window.leakedTrack")
    print("PASS 撤销授权和移除立即停播并清空，空文件和无效文件不泄露日志，再选后可播放", flush=True)


BASE = "https://game-audio.invalid/"


def unavailable(context):
    # 单独的降级页面移除浏览器构造器，不提供替代音频实现。
    page = context.new_page()
    page.set_default_timeout(5000)
    errors = []
    page.on("pageerror", lambda error: errors.append(error.name))
    page.add_init_script("delete window.AudioContext; delete window.webkitAudioContext;")
    page.goto(BASE + "published")
    assert page.evaluate("!window.AudioContext && !window.webkitAudioContext")
    button(page, "开始").click()
    for step in ("向左", "向右", "向右", "向右"):
        button(page, step).click()
    expect(page.locator("output")).to_have_text("得分 10")
    expect(page.locator("main")).to_have_attribute("data-phase", "won")
    button(page, "重开").click()
    expect(page.locator("output")).to_have_text("得分 0")
    assert not errors, errors
    page.close()
    print("PASS 浏览器没有 Web Audio 时仍可无声通关和重开", flush=True)


def session(browser, pages, visitor):
    context = browser.new_context(offline=True, viewport={"width": 390 if visitor else 1140, "height": 844})
    page = context.new_page()
    page.set_default_timeout(5000)
    page.add_init_script(PROBE)
    events, errors, blocked = [], [], []
    page.on("pageerror", lambda error: errors.append(error.name))

    def console(msg):
        if msg.type == "error":
            errors.append("console.error")
        if msg.text in ("audio-test:track-stopped", "audio-test:closed"):
            events.append(msg.text)
        if any(name in msg.text for name in ("local-silence", "private-invalid", "EncodingError", "Unable to decode")):
            errors.append("音频解码信息泄露到控制台")

    page.on("console", console)

    def route(request):
        url = request.request.url
        if request.request.resource_type == "document" and url == BASE + "studio":
            request.fulfill(content_type="text/html; charset=utf-8", body='<button onclick="document.querySelector(\'iframe\').remove()">'
                            '关闭预览</button><iframe sandbox="allow-scripts" src="/preview" '
                            'style="display:block;border:0;width:1100px;height:780px"></iframe>')
        elif request.request.resource_type == "document" and url in (BASE + "preview", BASE + "published"):
            response = pages[url.removeprefix(BASE)]
            request.fulfill(headers=response["headers"], body=response["html"])
        else:
            blocked.append(request.request.resource_type)
            request.abort()

    context.route("**/*", route)
    try:
        page.goto(BASE + ("published" if visitor else "studio"))
        frame = page.main_frame if visitor else page.frame(url=BASE + "preview")
        assert frame, "未进入沙箱游戏"
        enter_game(frame, not visitor)
        if not visitor:
            import_track(page, frame)
            lifecycle(frame)
            remove_and_retry(page, frame)
            events.clear()
            button(page, "关闭预览").click()
            expect(page.locator("iframe")).to_have_count(0)
            page.wait_for_timeout(200)
            assert "audio-test:track-stopped" in events and "audio-test:closed" in events, ("卸载没有回收音源或上下文", events)
            page.goto(BASE + "published")
            page.locator('main[data-phase="ready"]').wait_for()
            assert state(page, "!a.decoded && !a.tracks.length")
            print("PASS 卸载时停止音轨并关闭音频上下文，切换页面未继承本地素材", flush=True)
        else:
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            print("PASS 独立手机访客页面无私有音轨，游戏可玩", flush=True)
            unavailable(context)
        assert not errors, errors
        assert not blocked, blocked
    finally:
        context.close()


if __name__ == "__main__":
    assert os.environ.get("ATOMS_LLM_DISABLED") == "1" and os.environ.get("ATOMS_DATA_DIR")
    payload = json.load(sys.stdin)
    with sync_playwright() as engine:
        chromium = engine.chromium.launch()
        try:
            session(chromium, payload, False)
            session(chromium, payload, True)
        finally:
            chromium.close()
    print("PASS 离线游戏夹具和沙箱隔离。未验证真实音乐、模型生成或线上发布。")
