"""隔离调试。只执行固定的 Playwright 操作，页面内容与测试输入不进入观测报告。"""
import json
import math
import re
import sys
from datetime import datetime, timezone, timedelta
from decimal import Decimal

from playwright.sync_api import sync_playwright, Error
from arithmetic import controls, reference
from debug_motion import point, restarted, settled_entry, trajectory
from debug_probe import Probe, ReactErrors
from debug_records import Sandbox, URL

ALIASES = {
    "@page": "#root", "@canvas": "canvas", "@output": "output,[role=result]",
    "@list": "ul,ol,table,[role=list],[role=grid]", "@row": "tbody tr,li,[role=listitem]",
    "@status": "[role=status],[aria-live],output",
}
NAMES = {"changed": "目标内容变化", "stable": "保持稳定", "progress": "连续变化至少两次",
         "equals": "精确匹配", "contains": "包含预期内容", "visible": "目标可见", "hidden": "目标隐藏",
         "count": "数量匹配", "motion": "目标持续位移", "direction": "位移方向匹配", "restarted": "返回初始位置后重新运动",
         "persisted": "页面与临时库均已读回", "absent": "已存值从页面与临时库移除", "noError": "没有运行异常"}
NUM = re.compile(r"[-+]?\d{1,12}(?:\.\d{1,8})?")
UNSURE = "无法唯一定位目标或证据不足"


def norm(text):
    return " ".join(text.split())[:4096]


def output(check, passed, actual, detail=""):
    status = "needs_review" if passed is None else "passed" if passed else "failed"
    expected = NAMES[check["assert"]]
    value = check.get("expected", "")
    if (NUM.fullmatch(value) and len(value) < 10) or value in ("up", "down", "left", "right"):
        expected += " " + value
    if value == "turn" and check["assert"] == "direction":
        expected = "根据操作前轨迹实际转向"
    return dict(id=check["id"], status=status, expected=expected, actual=actual,
                detail=detail or (UNSURE if passed is None else "来自当前隔离预览"))


def locate(page, target):
    if target in ALIASES:
        loc = page.locator(ALIASES[target]).filter(visible=True)
        if target == "@output" and not loc.count():
            loc = page.locator("[role=status],[aria-live]").filter(visible=True)
        return loc
    if target.startswith(("@button:", "@input:")):
        base, index = target.split(":")
        selector = ("button,[role=button],input[type=submit]" if base == "@button" else
                    "input:not([type=hidden],[type=password],[type=file],[type=submit],[type=button]),textarea,select")
        return page.locator(selector).filter(visible=True).nth(int(index)-1)
    for item in (page.get_by_label(target, exact=True), page.get_by_placeholder(target, exact=True),
                 page.get_by_role("button", name=target, exact=True), page.get_by_role("link", name=target, exact=True),
                 page.get_by_role("status", name=target, exact=True), page.get_by_role("img", name=target, exact=True),
                 page.get_by_text(target, exact=True)):
        loc = item.filter(visible=True)
        if loc.count():
            return loc
    return page.get_by_text(target, exact=True).filter(visible=True)


def unique(page, target):
    loc = locate(page, target)
    if loc.count() != 1 or not loc.evaluate("""el => !el.matches('input[type=file],input[type=password]') &&
       el.checkVisibility({opacityProperty:true,visibilityProperty:true})"""):
        raise ValueError()
    return loc


def snapshot(page, target, visual=False):
    loc = unique(page, target)
    if visual:
        return point(loc)
    if loc.evaluate("el=>el.matches('input[type=checkbox],input[type=radio]')"):
        return str(loc.is_checked()).lower()
    if loc.evaluate("el=>el.matches('input,textarea,select')"):
        return norm(loc.input_value())
    if loc.evaluate("el=>el.localName==='canvas'"):
        return None
    return norm(loc.inner_text())


def independent(page, kind, expected):
    # 运算类型来自冻结目标，操作数来自隔离页面。无法独立确认舍入时不猜。
    pair = controls(page.locator("#root"), kind)
    if not pair:
        return None
    a, b = [field.input_value() for field in pair[0]]
    if not NUM.fullmatch(a) or not NUM.fullmatch(b):
        return None
    places = len(expected.partition(".")[2]) if "." in expected else None
    try:
        exact = reference(kind, a, b, places)
    except (ArithmeticError, ValueError):
        return None
    return Decimal(expected) == Decimal(exact)


def apply(page, step, sandbox, saved):
    action = step["action"]
    target = step.get("target") or "@page"
    value = step.get("value", "")
    if action == "reload":
        sandbox.expect_document = True
        page.reload(wait_until="domcontentloaded", timeout=5000)
        if sandbox.expect_document:
            raise ValueError()
    elif action == "observe":
        if step.get("as"):
            loc = unique(page, target)
            saved[step["as"]] = (target, snapshot(page, target), point(loc))
    elif action == "press":
        if target == "@page":
            page.keyboard.press(value)
        else:
            unique(page, target).press(value)
    elif action != "wait":
        loc = unique(page, target)
        if action == "fill":
            if loc.evaluate("el=>el.localName==='select'"):
                loc.select_option(label=value)
            else:
                loc.fill(value)
        elif action == "click":
            loc.click()
        elif action == "tap":
            x, y = [float(n) for n in (value or "50,50").split(",")]
            box = loc.bounding_box()
            loc.tap(position={"x": min(box["width"]-0.5, x*box["width"]/100),
                              "y": min(box["height"]-0.5, y*box["height"]/100)})
        else:
            raise ValueError()
    page.wait_for_timeout(130 if sandbox.payload.get("pid") else 32)


def timed(page, checks, duration, started, targets=(), scene_entry=False):
    # 同一动作的所有断言共享同一条时间轴，不能因增加检查项让时钟额外前进。
    tasks = {}
    for c in checks:
        key, target = c["assert"], c["target"]
        if key in ("progress", "stable", "motion", "direction", "restarted") or (key == "changed" and target == "@canvas"):
            visual = key in ("motion", "direction", "restarted") or target == "@canvas" or (key == "stable" and target in started)
            tasks[(target, visual)] = []
    if duration:
        for target in targets:
            tasks.setdefault((target, True), [])
    if not tasks:
        if duration:
            page.clock.run_for(duration)
        return tasks
    window = duration or (2400 if any(c["assert"] == "progress" for c in checks) else 1000)
    # 不额外消耗短命应用的可操作窗口。显式等待与稳定性检查仍观察足额时长。
    adaptive = (not duration and any(c["assert"] in ("motion", "direction") for c in checks)
                and not any(c["assert"] in ("stable", "progress", "changed") for c in checks))
    n = max(4, min(16, math.ceil(window / (64 if adaptive else 120))))
    previous = 0
    for i in range(n+1):
        at = round(window * i / n)
        if at > previous:
            page.clock.run_for(at - previous)
        previous = at
        for (target, visual), values in tasks.items():
            try:
                values.append(snapshot(page, target, visual))
            except (Error, ValueError):
                values.append(None)
        if adaptive and i >= 4 and all((observed := trajectory(settled_entry(values) if scene_entry else values, startup=True)) and
                                       observed[0] in ("up", "down", "left", "right")
                                       for values in tasks.values()):
            break
    if scene_entry:
        for coordinate, values in tasks.items():
            if coordinate[1] and not trajectory(values, startup=True):
                tasks[coordinate] = settled_entry(values)
    return tasks


def evaluate(page, check, sandbox, saved, series, started, progressing, before_key, sent_turn, history):
    key, target = check["assert"], check["target"]
    expected = check.get("expected", "")
    previous = saved.get(check.get("from"))
    result = lambda passed, text, detail="": output(check, passed, text, detail)
    if key == "noError":
        return result(not sandbox.errors, "发现运行异常" if sandbox.errors else "未捕获异常", "页面异常、未处理拒绝与控制台错误")
    if key in ("persisted", "absent"):
        if not sandbox.payload.get("pid"):
            return result(None, "当前应用无数据运行时")
        cells = page.locator("tbody td:visible,[role=cell]:visible,li:visible")
        ui = any(norm(text) == norm(expected) for text in cells.all_inner_texts())
        passed = sandbox.persisted(expected, key == "absent", ui)
        return result(passed, "双重读回符合预期" if passed else "未证实页面和临时记录符合预期",
                      "核对真实记录接口和列表单元格，删除须有先前存入的证据")
    if key in ("count", "visible", "hidden"):
        matches = locate(page, target)
        count = matches.evaluate_all("""els=>els.filter(el=>el.checkVisibility({opacityProperty:true,visibilityProperty:true})).length""")
        if key == "count":
            return result(count == int(expected), f"可见数量 {count}")
        if count > 1 or (not count and key == "hidden" and not previous and target.startswith("@")):
            return result(None, "目标不唯一或从未定位")
        return result(bool(count) == (key == "visible"), "可见" if count else "未显示")
    if previous and previous[0] != target:
        return result(None, "前后目标不同")
    points = series.get((target, True))
    if key == "restarted":
        if not points or not previous:
            return result(None, "缺少重开采样")
        passed, actual = restarted(previous[2], history.get((target, True), []), points)
        return result(passed, actual)
    if points is not None and key in ("motion", "direction", "stable", "changed"):
        if target == "@page":
            return result(None, "整页位置不能代表单一运动目标")
        observed = trajectory([previous[2], *points] if key == "stable" and previous else points,
                              startup=key in ("motion", "direction"))
        if not observed:
            return result(None, "没有唯一可连续追踪的对象")
        movement, detail = observed
        if movement == "unchanged":
            if key == "stable" and target in started:
                return result(True, detail, "已确认同一画布曾运动，暂停后整个画布保持稳定")
            return result(None if key == "stable" else False, detail, "整帧静止，无法分辨独立对象")
        if key == "stable":
            if target not in started:
                return result(None, detail, "停止前尚未证实目标在移动")
            return result(movement == "still", detail)
        if movement not in ("still", "once"):
            started.add(target)
        if key == "direction":
            if expected == "turn":
                expected = sent_turn.get(target)
                if not expected:
                    return result(None, detail, "未确认输入前的运动方向，无法验证这次转向")
            if movement in ("mixed", "diagonal", "once"):
                return result(None, detail, "未形成唯一方向")
            if target in before_key and before_key[target] is None and movement == expected:
                return result(None, detail, "输入前无法确认目标方向")
            if before_key.get(target) == expected and movement == expected:
                return result(None, detail, "操作前已沿该方向移动，不能证明输入生效")
            return result(movement == expected, detail, "采样方向 " + movement)
        if movement == "mixed":
            return result(None, detail, "位移方向不连续，无法确认稳定轨迹")
        return result(movement not in ("still", "once"), detail)
    if key in ("progress", "stable"):
        samples = series.get((target, False), [])
        if len(samples) < 3 or None in samples or not any(samples):
            return result(None, "读数不完整")
        changes = sum(a != b for a, b in zip(samples, samples[1:]))
        detail = f"{len(samples)} 次采样，变化 {changes} 次"
        if key == "stable":
            if target not in progressing and (not previous or check.get("after_wait")):
                return result(None, detail, "暂停前缺少变化证据或初始快照")
            return result(not changes and (not previous or samples[0] == previous[1]), detail)
        if target == "@page":
            return result(None, detail, "整页变化不能证明指定读数持续变化，请指定输出控件")
        if changes >= 2:
            progressing.add(target)
            return result(True, detail)
        return result(None if changes else False, detail, "未观察到两次独立变化")
    text = snapshot(page, target)
    if text is None:
        return result(None, "缺少可核对读数")
    if key == "changed":
        if not previous or previous[1] is None:
            return result(None, "缺少操作前快照")
        return result(previous[1] != text, "内容已变化" if previous[1] != text else "仍为原内容")
    if key == "equals":
        if NUM.fullmatch(expected):
            kind = sandbox.payload.get("arithmetic")
            evidence = "与冻结计划中的预期值比较，指定小数位时同时核对显示精度"
            if kind and target == "@output":
                valid = independent(page, kind, expected)
                if valid is False:
                    return result(None, "计划期望与独立复算冲突", "请先核对计算规则，不能据此修改应用")
                if valid is None:
                    return result(None, "操作数、顺序或舍入规则不明确")
                evidence = "冻结期望与操作数独立复算一致，再核对实际结果及指定的精度"
            value = re.fullmatch(r"(?:结果|总计|计算结果|result)?\s*[:：=]?\s*(" + NUM.pattern + r")", text, re.I)
            if not value:
                return result(False, "结果未显示为指定数字")
            found = value[1]
            return result(Decimal(found) == Decimal(expected) and ("." not in expected or found == expected),
                          "实际数值 " + (found if len(found) < 10 else "已隐藏"),
                          evidence)
        ok = text == norm(expected)
    elif key == "contains":
        ok = bool(expected.strip()) and norm(expected) in text
    else:
        return result(None, "未支持的观测")
    return result(ok, "可见内容匹配" if ok else "可见内容不匹配")


def run(browser, payload):
    mobile = payload["viewport"] == "mobile"
    context = browser.new_context(offline=True, has_touch=True, accept_downloads=False,
                                  viewport={"width": 390 if mobile else 1120, "height": 844 if mobile else 800})
    page = context.new_page()
    page.set_default_timeout(1600)
    sandbox = Sandbox(payload)
    context.route("**/*", sandbox.route)
    evidence = []
    step_number = 0
    runtime_failed = False

    def record_exception(frames):
        nonlocal runtime_failed
        runtime_failed = True
        sandbox.errors.add("异常位置 " + ":".join(map(str, frames[0])) if frames else "脚本异常")
        if payload.get("probe") and len(evidence) < 80:
            evidence.append({"code": "runtime", "step": step_number, "frames": frames})

    def exception(error):
        # 仅保留本轮沙箱产物中的行列，不带源码行、异常正文、外部路径或栈参数。
        stack = (error.stack or "")[:10000].splitlines()[1:]
        frames = [pos.groups() for line in stack if line.lstrip().startswith("at ")
                  and (pos := re.search(re.escape(URL) + r":(\d{1,7}):(\d{1,7})\)?\s*$", line))][:8]
        record_exception([list(map(int, frame)) for frame in frames])

    page.on("pageerror", exception)
    page.on("crash", lambda _: sandbox.errors.add("crash"))
    page.on("console", lambda msg: sandbox.errors.add("console") if msg.type == "error" else None)
    page.on("dialog", lambda dialog: dialog.accept() if payload.get("pid") and dialog.type == "confirm" else dialog.dismiss())
    page.add_init_script("""(() => {let s=4711;Math.random=()=>((s=Math.imul(1664525,s)+1013904223>>>0)/4294967296)})();""")
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    page.clock.install(time=start)
    page.clock.pause_at(start + timedelta(seconds=2))
    probe = Probe(page) if payload.get("probe") else None
    react = ReactErrors(page)

    def collect(step):
        try:
            for frames in react.read():
                record_exception(frames)
        except Error:
            pass
        if probe and len(evidence) < 80:
            try:
                evidence.extend(probe.read(step)[:80-len(evidence)])
            except Error:
                pass
    try:
        page.goto(URL, wait_until="domcontentloaded", timeout=7000)
        page.locator("#root > *:visible").first.wait_for()
        page.wait_for_timeout(160)
    except Error:
        collect(0)
        context.close()
        rows = [
            output(c, False, "首屏渲染发生运行异常", "加载阶段已捕获浏览器或 React 异常")
            if runtime_failed and c["assert"] == "noError" else output(c, None, "应用首屏未就绪")
            for c in payload["checks"]
        ]
        return {"checks": rows, "evidence": evidence}
    collect(0)
    answers, saved, started, progressing, before_key = {}, {}, set(), set(), {}
    history = {}
    sent_turn = {}
    checks = payload["checks"]
    for i, step in enumerate(payload["steps"], 1):
        step_number = i
        group = [c for c in checks if c["after"] == i]
        directions = {c["target"] for c in checks if c["assert"] == "direction" and c["after"] >= i}
        duration = step.get("ms", 0) if step["action"] == "wait" else 0
        try:
            if step["action"] == "reload":
                before_key.clear()
            if step["action"] in ("press", "tap", "click"):
                for target in directions:
                    old = trajectory(history.get((target, True), []))
                    # 启动操作只需证明原位置和后续轨迹。按键和触摸的转向还需既有方向证据。
                    if old or step["action"] != "click":
                        before_key[target] = old[0] if old else None
            if step["action"] == "press" and step.get("value") == "ArrowTurn":
                turn_targets = [c["target"] for c in group if c["assert"] == "direction" and c.get("expected") == "turn"]
                if len(turn_targets) != 1:
                    raise ValueError()
                heading = before_key.get(turn_targets[0])
                perpendicular = {"right": "down", "down": "left", "left": "up", "up": "right"}
                sent_turn[turn_targets[0]] = perpendicular.get(heading)
                # 原版静止也执行输入，以便复现。候选通过仍须有按键前的真实轨迹。
                step = {**step, "value": "Arrow" + (perpendicular.get(heading) or "down").capitalize()}
            apply(page, step, sandbox, saved)
            scene_entry = step["action"] == "click" and any(c["assert"] == "motion" for c in group)
            series = timed(page, group, duration, started, directions, scene_entry)
        except (ValueError, Error, TypeError, KeyError):
            collect(i)
            break
        for check in group:
            try:
                check["after_wait"] = step["action"] == "wait"
                answers[check["id"]] = evaluate(page, check, sandbox, saved, series, started, progressing,
                                                before_key, sent_turn, history)
            except (ValueError, Error, TypeError, KeyError):
                answers[check["id"]] = output(check, None, "未能读取目标")
        collect(i)
        # 没有采样的即时操作不推进虚拟时间。等待或采样推进后，未重测的轨迹已过期。
        if duration or series or step["action"] == "reload":
            history.clear()
        history.update(series)
    page.wait_for_timeout(80)
    collect(step_number)
    if sandbox.errors:
        for check in checks:
            if check["assert"] == "noError" or not any(c["assert"] == "noError" for c in checks):
                reasons = {"network":"非授权请求被阻止", "permission":"临时授权不匹配", "data":"数据接口失败",
                           "crash":"页面崩溃", "console":"控制台错误", "budget":"请求超出预算"}
                detail = "、".join(reasons.get(item, item) for item in sorted(sandbox.errors)[:4])
                answers[check["id"]] = output(check, False, "隔离预览发生异常", detail)
    context.close()
    rows = []
    for c in checks:
        row = answers.get(c["id"], output(c, None, "操作未完成"))
        row["detail"] = f"第 {c['after']} 步 · " + row["detail"]
        rows.append(row)
    return {"checks": rows, "evidence": evidence}


if __name__ == "__main__":
    data = json.loads(sys.stdin.readline())
    with sync_playwright() as pw:
        engine = pw.chromium.launch(timeout=10000)
        try:
            report = run(engine, data)
        finally:
            engine.close()
    print(json.dumps(report), flush=True)
