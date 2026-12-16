"""S3 candidate UI. Local Chromium, intercepted HTTP, no service, model, publication or project data."""
import json
import os
import runpy
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def button(area, name):
    return area.get_by_role("button", name=name, exact=True)


def run(browser, bundle, kind, width):
    page = browser.new_page(viewport={"width": width, "height": 880})
    page.set_default_timeout(6000)
    prefix = "/atoms-mini" if width < 500 else ""
    host = "http://127.0.0.1:3113"
    workspace = prefix + "/w/sample"
    project = prefix + "/api/projects/project"
    proposal = project + "/proposals/candidate"
    errors, actions, trials = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    goal = "画布放大至两倍"
    keep = "保留暂停按钮"
    state = {"trial": "trial", "blocked": "blocked", "unknown": "unverified"}.get(kind, "checked")
    report = dict(digest="candidate", outcome="partial" if kind == "trial" else "checked",
                  message="请手动试用暂停功能。" if kind == "trial" else "已核对画布尺寸。",
                  layout=dict(viewport="desktop", selected="画布", size="432x432", baseline="216x216"),
                  checks=[dict(id="size", title="显示尺寸", role="goal", status="passed",
                               expected="432 × 432", actual="432 × 432"),
                          dict(id="pause", title="按钮可用", role="regression", status="passed",
                               expected="暂停后可继续", actual="可继续")])
    if kind == "trial":
        report["checks"][1].update(status="needs_review", actual="没有可靠的状态信息")
        report["checks"].append(dict(id="time", role="regression", title="计时", status="skipped",
                                     expected="暂停时保持计时", actual="前置步骤未验证"))
    elif kind == "failed":
        # Even an inconsistent positive summary must not hide a failed check.
        report["checks"][1].update(status="failed", actual="按钮点击无响应")
    offer = dict(id="candidate", source="llm", model="离线对照", prompt=goal + "，" + keep,
                 baseVersionId="v1", changes=[dict(area="游戏", label="画布尺寸", before="216 px", after="432 px")],
                 createdAt=2000, unchanged=[], verification=report, impacts=None if kind == "blocked" else [],
                 evidence=dict(state=state, goals=[goal], preserve=[keep], source="request"))
    if kind == "unknown":
        del offer["verification"]
    if kind == "stale":
        offer.update(baseVersionId="v0")
    spec = dict(appName="画布", web=dict(kind="game", title="画布"), collections=[], pages=[])
    data = dict(project=dict(id="project", name="画布", slug="sample", prompt="游戏", spec=spec, draftVersionId="v1"),
                versions=[dict(id="v1", label="草稿")], proposal=offer, files={}, runs=[], history=[],
                capabilities=dict(diagnostics=True, compare=True), diagnostics=[], events=[])

    def frame(route, label):
        route.fulfill(content_type="text/html", body='<!doctype html><meta charset="utf-8"><b>' + label +
                      '</b><button onclick="this.textContent=this.textContent===\'暂停\'?\'继续\':\'暂停\'">暂停</button>'
                      '<script>parent.postMessage({type:"atoms:ready"},"*")</script>')

    def serve(route):
        request = route.request
        url = urlsplit(request.url)
        assert request.url.startswith(host + "/")
        if request.method == "POST":
            assert url.path == proposal
            actions.append(request.post_data_json)
            assert actions == [dict(action="confirm")]
            data["project"]["draftVersionId"] = "v2"
            data["versions"].insert(0, dict(id="v2", label="已应用"))
            data["proposal"] = None
            route.fulfill(json=dict(run=dict(id="done", status="ready")))
        elif url.path == workspace:
            doc = '<!doctype html><meta charset="utf-8"><div id="root"></div><script>window.process={env:{}};'
            doc += 'window.prefix=' + json.dumps(prefix) + ';window.fixture=' + json.dumps(data)
            doc += ';</script><link rel="stylesheet" href="/ui.css"><script src="/ui.js"></script>'
            route.fulfill(content_type="text/html", body=doc)
        elif url.path in ("/ui.css", "/ui.js"):
            route.fulfill(path=bundle.with_suffix(Path(url.path).suffix))
        elif url.path == prefix + "/api/preview/project":
            frame(route, data["project"]["draftVersionId"])
        elif url.path == project:
            route.fulfill(json=data)
        elif url.path == project + "/debug":
            route.fulfill(json={"debugJob": None})
        elif url.path == proposal + "/preview":
            trials.append(request.url)
            if kind == "trial" and len(trials) == 1:
                route.fulfill(content_type="text/html", body='<script>parent.postMessage({type:"atoms:error"},"*")</script>')
            else:
                frame(route, "候选")
        else:
            route.fulfill(status=404)

    page.route("**/*", serve)
    try:
        page.goto(host + workspace, wait_until="networkidle")
        card = page.get_by_role("region", name="待确认方案")
        draft = page.frame_locator('iframe[title="应用预览"]')
        expect(draft.get_by_text("v1", exact=True)).to_be_visible()
        if kind == "stale":
            expect(card).to_have_count(0)
            expect(page.get_by_role("region", name="历史方案")).to_contain_text("不能应用")
            expect(button(page, "应用到草稿")).to_have_count(0)
            print("PASS stale proposal, no confirmation")
            return
        status = card.locator("[data-candidate-state]")
        expect(status).to_have_attribute("data-candidate-state", "failed" if kind == "failed" else state)
        expect(card).to_contain_text("原草稿 V1 已保留")
        expect(card.locator("[data-candidate-targets]")).to_contain_text(keep)
        expect(card.locator(".change del")).to_have_text("216 px")
        expect(card.locator(".change ins")).to_have_text("432 px")
        if kind == "unknown":
            expect(status).to_contain_text("缺少验证记录")
            expect(status).not_to_contain_text("检查通过")
            expect(button(card, "应用到草稿")).to_be_enabled()
            assert not actions
            print("PASS unverified legacy evidence, no false validation")
            return
        expect(card.locator("[data-layout-target]")).to_contain_text("216 × 216 → 432 × 432 px")
        if kind in ("failed", "blocked"):
            expect(button(card, "应用到草稿")).to_be_disabled()
            expect(button(card, "预览修改")).to_be_disabled()
            expect(status).to_contain_text("无法应用")
            if kind == "failed":
                row = card.locator("[data-check-status=failed]")
                row.locator("summary").click()
                expect(row).to_contain_text("按钮点击无响应")
                expect(status).not_to_contain_text("检查通过")
            assert not actions and not trials
            print("PASS", kind, "known failures or blocked evidence cannot be applied")
            return
        if kind == "checked":
            status.locator("details > summary").first.click()
            expect(status).to_contain_text("本次检查通过")
            expect(button(card, "应用到草稿")).to_be_enabled()
        else:
            expect(button(card, "应用到草稿")).to_have_count(0)
            expect(status).to_contain_text("1 项通过 · 2 项未验证")
            expect(status.locator("[data-check-status=skipped]")).to_contain_text("未验证")
        row = status.locator("[data-check-status=passed]").first
        row.locator("summary").click()
        expect(row).to_contain_text("实测 · 432 × 432")
        assert card.evaluate("el => el.scrollWidth <= el.clientWidth+1")
        button(card, "预览修改").click()
        modal = page.get_by_role("dialog", name="修改预览 · 基于 V1")
        confirm = button(modal, "确认试用结果并应用" if kind == "trial" else "应用到草稿")
        if kind == "trial":
            expect(modal).to_contain_text("按钮可用")
            expect(modal).to_contain_text("预览异常")
            expect(confirm).to_be_disabled()
            button(modal, "重新加载").click()
        trial = modal.frame_locator("iframe")
        button(trial, "暂停").click()
        expect(button(trial, "继续")).to_be_visible()
        expect(button(draft, "暂停")).to_be_visible()
        assert not actions
        expect(confirm).to_be_enabled()
        assert modal.evaluate("el => el.scrollWidth <= el.clientWidth+1")
        confirm.click()
        expect(card).to_have_count(0)
        expect(draft.get_by_text("v2", exact=True)).to_be_visible()
        assert actions == [dict(action="confirm")]
        print("PASS", kind, width, "goals, preservation, diff, isolated trial, explicit confirmation, draft V2")
    finally:
        page.close()
        assert not errors, errors


if __name__ == "__main__":
    fixture = runpy.run_path(str(Path(__file__).with_name("test-debug-ui-browser.py")))
    entry = fixture["ENTRY"] + '\nimport "./src/app/protection.css";'
    with tempfile.TemporaryDirectory(prefix="atoms-p06-candidates-") as tmp, sync_playwright() as pw:
        bundle = Path(tmp) / "ui.js"
        env = dict(os.environ, ATOMS_LLM_DISABLED="1", ATOMS_DATA_DIR=tmp)
        subprocess.run(["node", "-e", fixture["BUILD"], entry, str(bundle)], env=env, check=True)
        browser = pw.chromium.launch()
        try:
            for case, width in [("checked", 1440), ("trial", 320), ("failed", 390), ("blocked", 1440),
                                ("unknown", 390), ("stale", 1440)]:
                run(browser, bundle, case, width)
        finally:
            browser.close()
