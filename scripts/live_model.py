"""Read only the public model name from the same server configuration as the QA app."""
from functools import cache
from pathlib import Path
import subprocess


@cache
def expected_model():
    root = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        ["node", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/config.mjs", "model"],
        cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=15, check=False,
    )
    if result.returncode or not result.stdout.strip():
        raise SystemExit("请先在同一配置下执行 npm run config:check -- --production。")
    return result.stdout.strip()
