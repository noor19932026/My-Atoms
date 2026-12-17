"""Standalone public-page reader. Chromium has no direct network route or inherited profile."""
import asyncio
import base64
import http.client
import ipaddress
import json
import socket
import ssl
import sys
from urllib.parse import urlsplit, urljoin

from playwright.async_api import async_playwright

LIMIT = 8 * 1024 * 1024
CSP = ("default-src 'none'; style-src 'unsafe-inline' https: http:; "
       "img-src data: https: http:; font-src data: https: http:; base-uri 'self'; form-action 'none'")


def public(url):
    parts = urlsplit(url)
    host = parts.hostname
    if (parts.scheme not in ("https", "http") or not host or "." not in host or
            parts.username is not None or parts.password is not None or "\\" in url or
            parts.port not in (None, 443 if parts.scheme == "https" else 80) or
            len(url) > 2048 or any(ord(char) < 32 for char in url)):
        raise ValueError("url")
    # Only use verified public IPv4 endpoints. Pin the actual connection to the checked address.
    addresses = socket.getaddrinfo(host, None, socket.AF_INET, socket.SOCK_STREAM)
    for entry in addresses:
        ip = ipaddress.ip_address(entry[4][0])
        if not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local:
            raise ValueError("private")
    return parts, list(dict.fromkeys(entry[4][0] for entry in addresses))


def get_resource(url, tls, cap):
    for _ in range(4):
        parts, addresses = public(url)
        host = parts.hostname
        https = parts.scheme == "https"
        conn = http.client.HTTPConnection(host, 443 if https else 80, timeout=5)
        try:
            for ip in addresses[:3]:
                try:
                    conn.sock = socket.create_connection((ip, conn.port), timeout=3)
                    if https:
                        conn.sock = tls.wrap_socket(conn.sock, server_hostname=host)
                    break
                except OSError:
                    conn.close()
            else:
                raise ValueError("connect")
            path = parts.path or "/"
            conn.request("GET", path + ("?" + parts.query if parts.query else ""), headers={
                "User-Agent": "AtomsMini/1.0 (public page preview)", "Accept-Encoding": "identity",
                "Accept": "*/*", "Connection": "close"})
            response = conn.getresponse()
            if response.status in (301, 302, 303, 307, 308):
                location = response.getheader("Location")
                if not location:
                    raise ValueError("redirect")
                url = urljoin(url, location)
                continue
            if response.status != 200 or response.getheader("Content-Encoding", "identity") != "identity":
                raise ValueError("status")
            if response.length and response.length > cap:
                raise ValueError("size")
            data = response.read(cap + 1)
            if len(data) > cap:
                raise ValueError("size")
            return url, response.getheader("Content-Type", ""), data
        finally:
            conn.close()
    raise ValueError("redirect")


async def render(args):
    url = args["url"]
    if args["mode"] == "read":
        await asyncio.to_thread(public, url)
        return {"url": url}
    tls = ssl.create_default_context(cadata=args["ca"])
    url, mime, html = await asyncio.to_thread(get_resource, url, tls, 2 * 1024 * 1024)
    if mime.split(";")[0].lower() not in ("text/html", "application/xhtml+xml"):
        raise ValueError("html")
    remaining = LIMIT - len(html)
    fetched = {}
    slots = asyncio.Semaphore(4)
    dropped = 0

    async def intercept(route):
        nonlocal remaining, dropped
        req = route.request
        try:
            if req.resource_type == "document" and req.url == url and req.frame == page.main_frame:
                return await route.fulfill(body=html, content_type=mime, headers={"Content-Security-Policy": CSP})
            if req.method != "GET" or req.resource_type not in ("stylesheet", "image", "font"):
                return await route.abort()
            async with slots:
                if req.url not in fetched:
                    if len(fetched) >= 48 or remaining <= 0:
                        raise ValueError("budget")
                    fetched[req.url] = None
                    _, kind, data = await asyncio.to_thread(get_resource, req.url, tls, min(remaining, 2 * 1024 * 1024))
                    if len(data) > remaining:
                        raise ValueError("size")
                    remaining -= len(data)
                    fetched[req.url] = (kind, data)
                kind, data = fetched[req.url]
            await route.fulfill(body=data, content_type=kind, headers={"Access-Control-Allow-Origin": "*"})
        except Exception:
            dropped += 1
            await route.abort()

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True, chromium_sandbox=True,
                                           proxy={"server": "http://127.0.0.1:1", "bypass": "<-loopback>"})
        try:
            ctx = await browser.new_context(java_script_enabled=False, accept_downloads=False, service_workers="block")
            await ctx.route("**/*", intercept)
            page = await ctx.new_page()
            shots = []
            for view in args["views"]:
                width, height = (390, 844) if view == "mobile" else (1280, 800)
                await page.set_viewport_size({"width": width, "height": height})
                if not shots:
                    await page.goto(url, wait_until="domcontentloaded", timeout=12000)
                try:
                    await page.wait_for_load_state("load", timeout=4500)
                except Exception:
                    pass
                await page.wait_for_timeout(300)
                if not await page.locator("body").evaluate("e=>!!(e.innerText.trim()||e.querySelector('img,svg,canvas'))"):
                    raise ValueError("empty")
                shot = await page.screenshot(type="jpeg", quality=85, timeout=5000)
                shots.append("data:image/jpeg;base64," + base64.b64encode(shot).decode())
            return {"url": url, "images": shots, "skipped": dropped}
        finally:
            await browser.close()


if __name__ == "__main__":
    try:
        print(json.dumps(asyncio.run(render(json.load(sys.stdin)))))
    except Exception:
        print(json.dumps({"error": "unavailable"}))
