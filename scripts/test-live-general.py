"""Run explicitly with --live against the isolated model service on 3060.

Uses a fresh browser context, two (at most three) real discussion requests, one
confirmation and the resulting private preview. No fixture, deployment or retry.
"""
import argparse
import json
from pathlib import Path
import re
import tempfile
import time
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from live_model import expected_model


BASE = "http://127.0.0.1:3060"
ROOT = BASE + "/api/design-sessions"
INITIAL = (
    "先讨论一款原创单机游戏，名字叫「月岩跳跃」，给攀岩爱好者玩。"
    "玩家按空格键跳上岩台，每次成功加一分，掉落即结算，重开归零。深紫夜空风格。"
    "请先整理成待确认方案，其余你决定。"
)
SWITCH = (
    "完全换一个产品方向，上一版所有要求全部作废。重新整理为一款通用 Web 应用（general）「纸间分镜」。"
    "为编剧提供浏览器内的多步骤创作和排演，界面用中文、纸白和墨绿，适配手机。"
    "起始为空，一个文本框写一镜，点「添加」追加到队尾，禁止空白。按顺序列出每镜文字，旁边有「上移」和「删除」按钮。"
    "点「预演」从当前顺序的第一镜开始，每次只展示一镜，点「下一镜」前进。「返回编排」保留顺序，可删除后再次预演。"
    "只在本页保留内容，无需联网。请将上述按钮文字和操作结果写入方案，验收时能添加两镜、换序、预演和返回。"
    "其他细节你决定，直接整理待确认需求。"
)
CLARIFY = (
    "只保留「纸间分镜」这款通用 Web 应用。编剧自由输入纯文字，"
    "每次添加一镜，逐条上移或删除，逐镜预演，返回编排时保留当前顺序。"
    "未决定的细节按推荐方案处理，请整理待确认方案。"
)
OLD = re.compile("月岩|跳跃|攀岩|岩台|深紫|夜空|掉落|重开归零|跳上岩|坠落|游戏得分")


def button(area, label):
    return area.get_by_role("button", name=label, exact=True)


def get(page, url):
    response = page.request.get(url)
    assert response.ok, (url.split("/")[-1], response.status)
    return response.json()


def checked_turn(response, previous=None):
    assert response.ok, ("discussion HTTP", response.status)
    session = response.json()["session"]
    assert session["source"] == "llm" and session.get("model") == expected_model()
    assert not session.get("project") and not session.get("runId")
    assert "buildPrompt" not in session
    if previous:
        assert session["id"] == previous["id"]
        assert session["revision"] == previous["revision"] + 1
    return session


def send(page, session, text):
    field = page.get_by_label("讨论回复")
    expect(field).to_be_editable()
    field.fill(text)
    with page.expect_response(ROOT + "/" + session["id"] + "/messages", timeout=130000) as result:
        button(page, "发送").click()
    updated = checked_turn(result.value, session)
    expect(page.get_by_role("log")).to_contain_text(text[:14])
    return updated


def no_previous_direction(session):
    # Old turns belong in the transcript. Only the current plan must be clean.
    current = json.dumps([session["brief"], session["questions"], session["messages"][-1]["text"]], ensure_ascii=False)
    assert not OLD.search(current), "旧产品要求仍在当前方案中"
    assert session["brief"]["kind"] == "general", session["brief"]["kind"]
    assert "分镜" in current and "预演" in current and "上移" in current
    assert session["brief"]["acceptanceCriteria"] and not session.get("needsRevision")


def wait_for_build(page, run_id):
    deadline = time.monotonic() + 375
    while time.monotonic() < deadline:
        run = get(page, BASE + "/api/runs/" + run_id)["run"]
        assert run["model"] == expected_model()
        if run["status"] == "ready":
            assert run["source"] == "llm"
            return run
        assert run["status"] not in {"failed", "cancelled"}, (run["status"], run.get("phase"))
        time.sleep(1.5)
    raise AssertionError("生成超时，不重复提交")


def control(frame, words):
    # Permit accessible labels such as “上移第 2 镜” and an icon before the text.
    return frame.get_by_role("button", name=re.compile(words))


def exercise(page, shot):
    frame = page.frame_locator('iframe[title="应用预览"]')
    root = frame.locator("#root")
    field = frame.get_by_role("textbox").first
    expect(field).to_be_visible(timeout=15000)
    add = control(frame, "添加|新增|加入").first
    delete = control(frame, "删除|移除")
    preview = control(frame, "预演|预览|播放").first
    expect(delete).to_have_count(0)
    field.fill("   ")
    if add.is_enabled():
        add.click()
    expect(delete).to_have_count(0)
    shot("empty")

    # These text fragments are entered only after generation. They never reach the model.
    first = "推开院门 " + uuid4().hex[:5]
    second = "望向远山 " + uuid4().hex[:5]
    for text in [first, second]:
        field.fill(text)
        add.click()
        expect(root).to_contain_text(text)
    expect(delete).to_have_count(2)
    contents = root.inner_text()
    assert 0 <= contents.index(first) < contents.index(second)
    control(frame, "上移|向上").last.click()
    expect(root).to_contain_text(re.compile(re.escape(second) + ".*" + re.escape(first), re.S))
    shot("ordered")
    preview.click()
    expect(root).to_contain_text(second)
    expect(root).not_to_contain_text(first)
    shot("first-frame")
    control(frame, "下一镜|下一帧|下一个|下一幕|下一张|下一步").first.click()
    expect(root).to_contain_text(first)
    expect(root).not_to_contain_text(second)
    control(frame, "返回|结束预演|退出预演|继续编排").first.click()
    expect(delete).to_have_count(2)
    expect(root).to_contain_text(re.compile(re.escape(second) + ".*" + re.escape(first), re.S))
    delete.first.click()
    expect(delete).to_have_count(1)
    expect(root).not_to_contain_text(second)
    preview.click()
    expect(root).to_contain_text(first)
    expect(root).not_to_contain_text(second)
    shot("revised")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(root).to_contain_text(first)
    shot("narrow")


def run(page, folder):
    started = time.monotonic()
    steps = []
    writes = []

    def record(stage, **facts):
        entry = {"stage": stage, "seconds": round(time.monotonic() - started, 1), **facts}
        steps.append(entry)
        (folder / "evidence.json").write_text(json.dumps(steps, ensure_ascii=False, indent=2), encoding="utf8")
        print(json.dumps(entry, ensure_ascii=False), flush=True)

    def shot(name):
        page.screenshot(path=str(folder / (name + ".png")), animations="disabled")

    page.on("request", lambda req: writes.append(req.url) if req.method == "POST" else None)
    page.goto(BASE, wait_until="networkidle")
    expect(page.locator(".engine")).to_contain_text(expected_model())
    assert not get(page, BASE + "/api/projects")["projects"]
    button(page, "需求讨论").click()
    page.get_by_label("应用需求").fill(INITIAL)
    with page.expect_response(ROOT, timeout=130000) as result:
        button(page, "开始讨论").click()
    initial = checked_turn(result.value)
    page.wait_for_url(BASE + "/design")
    expect(page.locator(".design-brief")).to_contain_text(OLD)
    assert initial["brief"]["kind"] == "game" and OLD.search(str(initial["brief"]))
    record("initial", source=initial["source"], model=initial["model"],
           revision=initial["revision"], kind=initial["brief"]["kind"], title=initial["brief"]["title"])
    shot("initial")
    session = send(page, initial, SWITCH)
    if session["status"] == "clarifying":
        session = send(page, session, CLARIFY)
    no_previous_direction(session)
    assert session["status"] == "pending_confirmation" and not session["questions"]
    assert not get(page, BASE + "/api/projects")["projects"]
    page.reload(wait_until="networkidle")
    brief = page.locator(".design-brief")
    expect(brief).to_contain_text("分镜")
    expect(brief).not_to_contain_text(OLD)
    sid = ROOT + "/" + session["id"]
    assert get(page, sid)["session"]["brief"] == session["brief"]
    shot("approved-brief")
    record("switched", kind=session["brief"]["kind"], source=session["source"], model=session["model"],
           title=session["brief"]["title"], revision=session["revision"], same_session=True,
           old_requirements=False, projects=0)
    with page.expect_response(sid + "/confirm", timeout=30000) as approved:
        button(page, "确认开发").click()
    assert approved.value.ok, ("confirm HTTP", approved.value.status)
    result = approved.value.json()
    assert result["session"]["id"] == session["id"] and result["session"]["status"] == "handed_off"
    page.wait_for_url(BASE + "/w/" + result["project"]["slug"], timeout=30000)
    project_url = BASE + "/api/projects/" + result["project"]["id"]
    build = wait_for_build(page, result["run"]["id"])
    state = get(page, project_url)
    assert len(state["versions"]) == len(state["runs"]) == writes.count(sid + "/confirm") == 1
    assert len(get(page, BASE + "/api/projects")["projects"]) == 1
    web = state["project"]["spec"]["web"]
    assert web["kind"] == "general" and not web.get("template")
    assert state["files"]["src/App.tsx"] == web["tsx"] and state["files"]["src/styles.css"] == web["css"]
    assert not OLD.search(json.dumps([state["project"], state["files"]], ensure_ascii=False))
    assert not state["project"].get("publishedVersionId")
    assert len(state["files"]["src/App.tsx"].strip()) > 0
    assert len(state["files"]["src/styles.css"].strip()) > 0
    record("built", source=build["source"], model=build["model"], kind=web["kind"],
           repairs=build["repairRound"], files=len(state["files"]), confirmations=1, versions=1)
    exercise(page, shot)
    assert not any(path.endswith("/publish") for path in writes)
    record("PASS", interactions=["空白拦截", "添加两镜", "换序", "逐镜预演", "返回保序", "删除", "重新预演"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Use the configured model on local port 3060")
    if not __debug__ or not parser.parse_args().live:
        parser.error("需要 --live，运行会消耗模型调用额度")
    folder = Path(tempfile.mkdtemp(prefix="atoms-general-live-"))
    print("Evidence:", folder, flush=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            tab = browser.new_page(viewport={"width": 1440, "height": 960})
            tab.set_default_timeout(12000)
            try:
                run(tab, folder)
            except Exception:
                tab.screenshot(path=str(folder / "failure.png"))
                raise
        finally:
            browser.close()
