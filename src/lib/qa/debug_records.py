"""所有数据请求经进程管道交给本轮真实平台接口。浏览器不与任何站点联网。"""
import json
import sys
from urllib.parse import urlsplit, parse_qs

URL = "https://debug.invalid/"
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "content-type,x-app-token"}


class Sandbox:
    def __init__(self, payload):
        self.payload = payload
        self.errors = set()
        self.count = 0
        self.seen = set()
        self.live = set()
        self.expect_document = True

    def request(self, collection, method="GET", record=None, body=None):
        self.count += 1
        if self.count > 160:
            self.errors.add("budget")
            raise ValueError()
        print(json.dumps({"request": {"collection": collection, "method": method,
                                       "id": record, "body": body}}, ensure_ascii=True), flush=True)
        answer = json.loads(sys.stdin.readline())
        if method == "GET" and answer["status"] == 200:
            values = {(collection, row["id"], str(v)) for row in answer["json"]["data"]
                      for v in row["data"].values() if v is not None}
            prior = {item for item in self.live if item[0] == collection}
            self.seen.update(values)
            self.live.difference_update(prior)
            self.live.update(values)
        return answer

    def route(self, route):
        req = route.request
        if self.expect_document and req.url == URL and req.resource_type == "document" and req.method == "GET":
            self.expect_document = False
            route.fulfill(body=self.payload["html"], content_type="text/html; charset=utf-8",
                          headers={"content-security-policy": self.payload["policy"]})
            return
        url = urlsplit(req.url)
        pid = self.payload.get("pid")
        prefix, _, collection = url.path.rpartition("/")
        if (not pid or url.scheme != "https" or url.netloc != "debug.invalid"
                or prefix != self.payload.get("base", "") + "/api/runtime/" + pid
                or collection not in self.payload["collections"] or req.resource_type != "fetch"
                or req.method not in ("GET", "POST", "PATCH", "DELETE", "OPTIONS")):
            self.errors.add("network")
            route.abort()
            return
        if req.method == "OPTIONS":
            route.fulfill(status=204, headers=CORS)
            return
        if req.headers.get("x-app-token") != self.payload["token"]:
            self.errors.add("permission")
            route.abort()
            return
        try:
            record = parse_qs(url.query).get("id", [None])[0]
            answer = self.request(collection, req.method, record, req.post_data)
            if answer["status"] >= 500 or answer["status"] in (401, 403, 409):
                self.errors.add("data")
            if req.method != "GET" and answer["status"] == 200:
                self.request(collection)
            route.fulfill(status=answer["status"], json=answer["json"], headers=CORS)
        except Exception:
            self.errors.add("data")
            route.abort()

    def persisted(self, expected, absent, ui):
        if not self.payload.get("pid") or not expected:
            return None
        for name in self.payload["collections"]:
            if self.request(name)["status"] != 200:
                return None
        count = sum(v == expected for _, _, v in self.live)
        if absent:
            if not any(v == expected for _, _, v in self.seen):
                return None
            return count == 0 and not ui
        return count > 0 and ui
