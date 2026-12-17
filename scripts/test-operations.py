import json
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

d=json.load(sys.stdin)
assert d["base"].startswith("http://127.0.0.1:")
out=Path(tempfile.mkdtemp(prefix="atoms-ops-ui-"))
print(out)
with sync_playwright() as pw:
    browser=pw.chromium.launch()
    ctx=browser.new_context(viewport={"width":1320,"height":900})
    page=ctx.new_page()
    page.set_default_timeout(10000)
    with page.expect_response(lambda r:r.url.startswith(d["base"]+"/api/admin?") and r.status==401):
        page.goto(d["base"]+"/admin",wait_until="domcontentloaded")
    expect(page.get_by_role("button",name="登录",exact=True)).to_be_enabled()
    page.locator("input[type=password]").fill(d["key"])
    page.get_by_role("button",name="登录",exact=True).click()
    expect(page.locator("h1")).to_have_text("运营概览")
    for width in [1320,375]:
        page.set_viewport_size({"width":width,"height":900})
        tabs=page.locator("nav button")
        for idx in range(6):
            tabs.nth(idx).click()
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
            if not idx:
                page.screenshot(path=out/(str(width)+".png"))
    page.get_by_role("button",name="退出登录").click()
    expect(page.locator("h1")).to_have_text("管理后台")
    ctx.add_cookies([dict(name="atoms_author",value=d["raw"],url=d["base"])])
    assert ctx.request.post(d["base"]+"/api/invite",data={"code":d["fixed"]}).ok
    page.set_viewport_size({"width":1320,"height":900})
    page.goto(d["base"]+"/w/"+d["slug"],wait_until="networkidle")
    page.get_by_role("button",name="项目约定").click()
    expect(page.get_by_label("需要保留的操作")).to_have_value("切换单位时保留输入")
    page.get_by_label("界面与交互偏好").fill("字号稍大")
    page.get_by_role("button",name="保存约定").click()
    expect(page.locator(".project-memory")).to_have_count(0)
    page.reload(wait_until="networkidle")
    page.get_by_role("button",name="项目约定").click()
    expect(page.get_by_label("界面与交互偏好")).to_have_value("字号稍大")
    browser.close()
    print("PASS 管理六个页面桌面和手机无横向溢出，约定保存并刷新读回")
