"""Offline oracle and DOM unit tests. No project or model request. No network."""
import sys
from pathlib import Path
from decimal import ROUND_DOWN, ROUND_HALF_UP, ROUND_HALF_EVEN, ROUND_FLOOR, ROUND_CEILING

from playwright.sync_api import sync_playwright

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/lib/qa"))
from arithmetic import extract, examples_check, policy, reference, run_numeric

samples = [
    "输入总金额‘299.99’、人数‘3’，点击计算 → 显示‘¥99.99’",
    "100 ÷ 7 = 14.29",
    "输入金额为空，提示错误，不能显示上次结果",
]
pairs = extract("split", samples)
assert pairs == [("299.99", "3", "99.99"), ("100", "7", "14.29")]
assert extract("add", ["1.25 + 2.75 = 4.00"]) == [("1.25", "2.75", "4.00")]
assert extract("divide", ["输入被除数 19 除数 8，结果为 2.375"]) == [("19", "8", "2.375")]
assert extract("split", ["未明确金额 100 与 20 的折扣比例"]) == []
assert reference("split", "299.99", "3", 2, ROUND_HALF_UP) == "100.00"
assert reference("split", "100", "7", 2, ROUND_HALF_UP) == "14.29"
assert reference("add", "0.1", "0.2") == "0.3"
assert reference("divide", "18", "-1.5") == "-12"
assert reference("divide", "-10", "3", 1, ROUND_DOWN) == "-3.3"
assert reference("divide", "-10", "3", 1, ROUND_FLOOR) == "-3.4"
assert reference("divide", "10", "3", 1, ROUND_CEILING) == "3.4"
assert reference("divide", "2.01", "2", 2, ROUND_HALF_UP) == "1.01"
assert reference("divide", "2.01", "2", 2, ROUND_HALF_EVEN) == "1.00"
assert policy({"constraints": ["改成保留三位小数", "保留两位小数，四舍五入"], "examples": []}) == (3, ROUND_HALF_UP)
for kind, b in [("split", "-1"), ("split", "2.5"), ("split", "0"), ("divide", "0")]:
    try:
        reference(kind, "10", b)
        raise AssertionError("Expected invalid operands")
    except ValueError:
        pass
assert examples_check("split", pairs, 2, ROUND_HALF_UP)["status"] == "skipped"

tie = [("2.01", "2", "1.00")]
for constraints, examples in [
    (["保留两位小数"], ["2.01÷2=1.00"]),
    (["保留两位小数，向下舍入，常规四舍五入"], []),
    (["保留两位小数"], ["向下舍入", "常规四舍五入"]),
    (["四舍五入并保留两位小数"], ["示例按银行家舍入"]),
    (["向下舍入，四舍五入", "保留两位小数，截断"], []),
]:
    places, rounding = policy({"constraints": constraints, "examples": examples})
    assert (places, rounding) == (2, None)
    for a, b, shown in [*tie, ("2.01", "2", "1.01"), *pairs]:
        check = examples_check("split", [(a, b, shown), ("10", "2", "5.00")], places, rounding)
        assert check["status"] == "skipped" and "待人工复核" in check["detail"], check
        assert not any(word in check["detail"] for word in ("算错", "应为", "复算", "常规四舍五入")), check
    assert reference("divide", "84", "4", places, rounding) == "21.00"
    assert reference("add", "1.01", "1.02", places, rounding) == "2.03"
    assert examples_check("divide", [("84", "4", "21")], places, rounding)["status"] == "passed"
    assert "算错" in examples_check("divide", [("84", "4", "20")], places, rounding)["detail"]

for wording, method in [("改成四舍五入", ROUND_HALF_UP), ("银行家舍入", ROUND_HALF_EVEN), ("截断", ROUND_DOWN)]:
    assert policy({"constraints": [wording, "", "保留两位小数，向下舍入"],
                   "examples": ["常规四舍五入", "向下舍入"]}) == (2, method)
assert "待人工复核" in examples_check("split", tie, None, None)["detail"]
assert examples_check("split", tie, 2, ROUND_HALF_EVEN)["status"] == "passed"
assert examples_check("split", tie, 2, ROUND_DOWN)["status"] == "passed"
assert "方案示例算错" in examples_check("split", tie, 2, ROUND_HALF_UP)["detail"]
print("PASS 缺失、同轮冲突、跨示例冲突、修订优先与无需舍入的精确结果", flush=True)

# Small DOM harness for the checker's positive and negative branches. The platform never serves it.
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(offline=True)
    page.set_default_timeout(1800)
    def calculator(kind, defect):
        page.set_content("""<main><input aria-label="总金额 被除数"><input aria-label="人数 除数">
          <button>计算</button><button>重置</button><output></output><div></div></main>""")
        page.evaluate("""([kind, defect]) => {
          const [a,b] = document.querySelectorAll("input");
          const [go, reset] = document.querySelectorAll("button");
          const out = document.querySelector("output"), error = document.querySelector("div");
          reset.onclick = () => a.value=b.value=out.textContent=error.textContent="";
          go.onclick = () => {
            if (defect!=="stale") out.textContent="";
            error.textContent="";
            if (!a.value || !b.value || (kind!=="add" && +b.value===0) ||
                (kind==="split" && (+b.value<0 || !Number.isInteger(+b.value)))) {
              error.textContent="输入错误"; return;
            }
            const value = kind==="add" ? +a.value + +b.value : +a.value / +b.value;
            out.textContent=(Math.round((value+Number.EPSILON)*100)/100+(defect==="wrong"?1:0)).toFixed(2);
          };
        }""", [kind, defect])

    for kind, defect in [("split", "none"), ("divide", "stale"), ("add", "wrong")]:
        spec = {"kind": kind, "constraints": ["保留两位小数，四舍五入"],
                "examples": samples if kind == "split" else []}
        calculator(kind, defect)
        checks = {key: {} for key in [kind, "examples", "precision", "invalid", "reset"]}
        run_numeric(page, page.locator("main"), spec, checks)
        if kind == "split":
            assert "方案示例算错" in checks["examples"]["detail"], checks
            assert all(checks[k]["status"] == "passed" for k in (kind, "precision", "invalid", "reset")), checks
        if kind == "divide":
            assert checks[kind]["status"] == "passed", checks
            assert checks["invalid"]["status"] == "failed" and "除数=0" in checks["invalid"]["detail"], checks
            assert "人数" not in checks["invalid"]["detail"]
        if kind == "add":
            assert "应用结果算错" in checks[kind]["detail"], checks
        print("PASS", kind, defect, flush=True)
    # Both a matching and a mismatching rounded display must be inconclusive.
    for constraints, examples, defect in [
        (["保留两位小数"], ["2.01÷2=1.01"], "none"),
        (["保留两位小数，向下舍入，常规四舍五入"], ["2.01÷2=1.00"], "stale"),
        (["保留两位小数"], ["2.01÷2=1.00，截断", "100÷7=14.29，四舍五入"], "none"),
        (["最新明确采用银行家舍入", "保留两位小数，四舍五入"], ["2.01÷2=1.00"], "bank"),
    ]:
        calculator("divide", defect)
        checks = {k: {} for k in ("examples", "divide", "precision", "invalid", "reset")}
        run_numeric(page, page.locator("main"), {"kind": "divide", "constraints": constraints,
                                                "examples": examples}, checks)
        if defect == "bank":
            assert checks["examples"]["status"] == "passed", checks
            for key in ("divide", "precision"):
                assert checks[key]["status"] == "failed" and "应用结果算错" in checks[key]["detail"], checks
        else:
            for key in ("examples", "divide", "precision"):
                row = checks[key]
                assert row["status"] == "skipped" and "待人工复核" in row["detail"], checks
                assert not any(w in row["detail"] for w in ("算错", "应为", "四舍五入", "复算")), checks
        assert checks["invalid"]["status"] == ("failed" if defect == "stale" else "passed"), checks
        assert checks["reset"]["status"] == "passed", checks
        print("PASS 浏览器舍入检查", constraints, defect, flush=True)
    browser.close()
