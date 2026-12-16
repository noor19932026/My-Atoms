"""One timed read-only question. The isolated parent passes only a localhost URL and a test slug."""
import json
import os
from time import perf_counter
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def measure(stats):
    base = os.environ["ATOMS_BASE_URL"]
    url = urlsplit(base)
    assert url.scheme == "http" and url.hostname == "127.0.0.1" and url.port
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            page = browser.new_page(viewport={"width": 1420, "height": 930})
            page.set_default_timeout(15000)
            page.goto(base + "/w/" + os.environ["P06_SLUG"], wait_until="networkidle")
            box = page.get_by_label("项目对话", exact=True)
            question = "刚才为什么修改失败了？"
            if os.environ["P06_CASE"] == "B08":
                question += "先不要改。"
            box.fill(question)
            with page.expect_response(lambda r: r.url.endswith("/runs") and r.request.method == "POST",
                                      timeout=90000) as pending:
                start = perf_counter()
                box.press("Enter")
            response = pending.value
            stats["httpStatus"] = response.status
            data = response.json()
            stats["httpBodyMs"] = round((perf_counter() - start) * 1000)
            stats["reply"] = next((key for key in ("run", "proposal", "debugJob", "exchange", "error")
                                   if key in data), "other")
            if stats["reply"] == "debugJob":
                # Stop any unexpected repair before it can continue, even in a disposable test project.
                path = response.url.removesuffix("/runs")
                job = data["debugJob"]
                if not job.get("finishedAt"):
                    page.request.post(path + "/debug/" + job["id"] + "/cancel", data={})
            if not response.ok or stats["reply"] != "exchange" or data["exchange"].get("kind") != "answer":
                return
            answer = page.locator('[data-latest-reply="true"]').filter(has_text="出现开放提示")
            answer.wait_for(state="visible")
            stats["visibleAnswerMs"] = round((perf_counter() - start) * 1000)
            stats["cited"] = "[证据" in answer.inner_text()
        finally:
            browser.close()


if __name__ == "__main__":
    stats = {"receiptMs": None, "previewMs": None, "visibleAnswerMs": None, "cited": False}
    try:
        measure(stats)
    finally:
        print(json.dumps(stats))
