"""Independent calculator oracles. No evaluation of user expressions or application code."""
import re
import unicodedata
from decimal import (Decimal, ROUND_CEILING, ROUND_DOWN, ROUND_FLOOR, ROUND_HALF_EVEN,
                     ROUND_HALF_UP, localcontext)


NUM = r"[-+]?\d{1,12}(?:\.\d{1,10})?"
DIGITS = dict(zip("零一二三四五六七八九两", "01234567892"))
ERROR = re.compile(r"错误|无效|请输入|请填写|不能为空|必须|应为|不合法|不能|不得|正整数|必填|不正确|非法|大于零|请检查|invalid|required|error|cannot|must be", re.I)


def status(state, detail):
    return {"status": state, "detail": detail}


def normalize(text):
    return unicodedata.normalize("NFKC", text).replace("−", "-").strip()


def policy(spec):
    places = mode = None
    for text in spec["constraints"] + spec["examples"]:
        text = normalize(text)
        if places is None:
            precision = re.findall(r"([零一二三四五六七八九两]|\d+)\s*(?:位小数|decimal places)|小数(?:点后)?\s*([零一二三四五六七八九两]|\d+)\s*位", text, re.I)
            if any(len(a or b) > 2 for a, b in precision):
                raise ValueError("超出支持的精度范围")
            digits = {int(DIGITS.get(a or b, a or b)) for a, b in precision}
            if "精确到分" in text:
                digits.add(2)
            if len(digits) > 1 or (digits and max(digits) > 8):
                raise ValueError("精度存在冲突或超出支持范围")
            if digits:
                places = digits.pop()
        if mode is None:
            modes = {v for pattern, v in [
                ("四舍五入|half.up", ROUND_HALF_UP), ("银行家|四舍六入五成双|half.even", ROUND_HALF_EVEN),
                ("向上取整|向上舍入|进一法|ceil", ROUND_CEILING),
                ("向下取整|向下舍入|floor", ROUND_FLOOR), ("截断|截尾|truncate", ROUND_DOWN)
            ] if re.search(pattern, text, re.I)}
            # A contradictory aside on an example must not override the main requirement.
            if len(modes) > 1:
                if text in spec["constraints"]:
                    raise ValueError("舍入规则冲突")
                break
            if len(modes) == 1:
                mode = modes.pop()
    if places is None and mode in (ROUND_FLOOR, ROUND_CEILING) and any("取整" in t for t in spec["constraints"]):
        places = 0
    return places, mode


def reference(kind, a, b, places=None, mode=None):
    with localcontext() as ctx:
        ctx.prec = 64
        left, right = Decimal(a), Decimal(b)
        if kind not in ("add", "split", "divide"):
            raise ValueError("计算类型不明确")
        if kind != "add" and not right:
            raise ValueError("除数不能为零")
        if kind == "split" and (right <= 0 or right != right.to_integral_value()):
            raise ValueError("人数必须为正整数")
        value = left + right if kind == "add" else left / right
        if places is None:
            if value != value.quantize(Decimal("0.00000001")):
                raise ValueError("循环小数未约定显示精度")
            return format(value.normalize(), "f")
        unit = Decimal(1).scaleb(-places)
        return format(value.quantize(unit, rounding=mode or ROUND_HALF_UP), "f")


def extract(kind, lines):
    op = r"(?:\+|加上?)" if kind == "add" else r"(?:÷|/|除以)"
    direct = rf"(?<![\d.])({NUM})\s*{op}\s*({NUM})\s*(?:=|→|等于|应为)\s*[¥$]?({NUM})(?![\d.])"
    examples = []
    for raw in lines:
        line = re.sub(r"""[‘’'“”"\s]""", "", normalize(raw))
        matches = re.findall(direct, line)
        if not matches and re.search(r"显示|结果|输出|→|得到", line):
            parts = re.findall(rf"(?<![\d.])({NUM})(?![\d.])", line.split("(")[0])
            labels = {"split": r"(?:金额|总价|费用).{0,22}(?:人数|人均|人)",
                      "add": r"输入|加数", "divide": r"被除数.{0,22}除数|输入"}
            if len(parts) == 3 and re.search(labels[kind], line) and not re.search("错误|无效|为空|不显示|不能", line):
                matches = [tuple(parts)]
        for a, b, c in matches:
            if (a, b, c) not in examples:
                examples.append((a, b, c))
    return examples


def examples_check(kind, examples, places, mode):
    notes, wrong = [], False
    for a, b, claimed in examples:
        try:
            target = reference(kind, a, b, places, mode)
        except ValueError:
            continue
        if Decimal(target) != Decimal(claimed):
            symbol = "+" if kind == "add" else "÷"
            notes.insert(0, f"{a}{symbol}{b} 示例写 {claimed}，独立复算 {target}")
            wrong = True
        else:
            notes.append(f"{a}{'+' if kind == 'add' else '÷'}{b}={target}")
    if not notes:
        return status("skipped", "没有可可靠提取和复算的数值示例")
    # Advisory only. A bad example must not trigger a repair of correct application code.
    return status("skipped" if wrong else "passed", ("方案示例算错，请复核。 " if wrong else "") + "；".join(notes))


def controls(root, kind):
    inputs = root.locator("input:visible:not([readonly]):not([disabled])").all()
    if len(inputs) != 2:
        return None
    labels = [field.evaluate("""el => [el.placeholder,el.getAttribute('aria-label'),el.name,el.id,
              ...Array.from(el.labels || [], l => l.innerText)].join(' ')""") for field in inputs]
    if kind != "add":
        left, right = ((r"金额|费用|总价|总额|amount|total", r"人数|people|persons|分摊人")
                       if kind == "split" else (r"被除数|分子|dividend|numerator|第一个数|数字A", r"(?<!被)除数|分母|divisor|denominator|第二个数|数字B"))
        orders = [(a, b) for a, b in ((0, 1), (1, 0))
                  if re.search(left, labels[a], re.I) and re.search(right, labels[b], re.I)]
        if len(orders) != 1:
            return None
        inputs = [inputs[i] for i in orders[0]]
    calc = root.get_by_role("button", name=re.compile(r"计算|求和|相加|均摊|平摊|等于|^=$|calculate|divide|^add$", re.I))
    if calc.count() != 1:
        return None
    return inputs, calc


def snapshot(root):
    lines = root.evaluate("""r => {
      const shown = el => el.checkVisibility({opacityProperty:true, visibilityProperty:true}) &&
        !el.closest('label,button,script,style,header,footer,nav,h1,svg');
      const list = [], w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        if (!n.textContent.trim() || !shown(n.parentElement)) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        if ([...range.getClientRects()].some(b => b.width && b.height)) list.push(n.textContent.trim());
      }
      for (const el of r.querySelectorAll('input[readonly], textarea[readonly]'))
        if (shown(el) && el.value) list.push(el.value);
      return list;
    }""")
    return [normalize(s) for s in lines]


def readout(lines, baseline):
    fresh = [s for s in lines if s not in baseline]
    errors = [s for s in fresh if ERROR.search(s)]
    values = []
    for line in fresh:
        if line in errors:
            continue
        m = re.fullmatch(rf"(?:人均(?:金额|费用)?|每人(?:应付|分摊)?|计算结果|结果|总和|和|商|result)?\s*[:=]?\s*[¥$]?\s*({NUM})\s*(?:元|元/人)?", line.replace(",", ""), re.I)
        if m:
            values.append(m[1])
    return values, bool(errors)


def boundary(kind, digits):
    # Construct an exact positive half-unit without exceeding the displayed currency precision.
    if kind == "add":
        return "1", format(Decimal(5).scaleb(-digits-1), "f")
    return format(Decimal(2) + Decimal(1).scaleb(-digits), "f"), "2"


def run_numeric(page, root, spec, checks):
    kind = spec["kind"]
    if kind not in ("add", "split", "divide"):
        return
    try:
        places, mode = policy(spec)
    except ValueError as exc:
        checks[kind] = status("skipped", str(exc))
        return
    examples = extract(kind, spec["examples"])
    if "examples" in checks:
        checks["examples"] = examples_check(kind, examples, places, mode)
    pair = controls(root, kind)
    if not pair:
        checks[kind] = status("skipped", "无法可靠定位两个操作数及计算按钮")
        return
    fields, calc = pair
    baseline = snapshot(root)
    reset = root.get_by_role("button", name=re.compile("重置|清空|清除|reset|clear", re.I))

    def submit(a, b):
        fields[0].fill(a)
        fields[1].fill(b)
        if calc.is_enabled():
            calc.click()
        page.wait_for_timeout(240)
        values, error = readout(snapshot(root), baseline)
        return values, error or any(f.evaluate("el => !!el.validationMessage") for f in fields)

    def check_value(a, b):
        expected = reference(kind, a, b, places, mode)
        values, error = submit(a, b)
        label = f"{a}{'+' if kind == 'add' else '÷'}{b}"
        if error:
            return status("failed", f"{label} 应为 {expected}，合法输入却提示错误")
        if len(values) != 1:
            return status("skipped", f"{label} 未识别到唯一可见结果，需复核")
        actual = values[0]
        if Decimal(actual) != Decimal(expected):
            if places is not None and mode is None:
                alternatives = (ROUND_DOWN, ROUND_HALF_EVEN, ROUND_FLOOR, ROUND_CEILING)
                if any(Decimal(actual) == Decimal(reference(kind, a, b, places, m)) for m in alternatives):
                    return status("skipped", f"{label} 实际 {actual}，常规四舍五入为 {expected}，请确认舍入规则")
            return status("failed", f"应用结果算错。{label} 应为 {expected}，实际 {actual}")
        if places is not None and actual != expected:
            return status("failed", f"{label} 显示精度不符，应为 {expected}，实际 {actual}")
        return status("passed", f"{label}={expected}")

    cases = [(a, b) for a, b, _ in examples[:5]]
    cases += [("17", "3"), ("37", "11")] if kind == "add" else [("84", "4"), ("117", "9")]
    results = []
    for a, b in dict.fromkeys(cases):
        try:
            results.append(check_value(a, b))
        except ValueError:
            results.append(status("skipped", f"{a}、{b} 的预期无法可靠确定"))
    checks[kind] = next((r for state in ("failed", "skipped") for r in results if r["status"] == state),
                        status("passed", "应用实算 " + "；".join(r["detail"] for r in results)))
    if "precision" in checks:
        if places is None:
            checks["precision"] = status("skipped", "未明确小数位数，需复核")
        elif mode is None:
            a, b = boundary(kind, places)
            target = reference(kind, a, b, places)
            values, error = submit(a, b)
            actual = values[0] if len(values) == 1 and not error else "未识别"
            symbol = "+" if kind == "add" else "÷"
            checks["precision"] = status("skipped", f"舍入规则不明确或冲突，请复核 {a}{symbol}{b}。四舍五入应为 {target}，实测 {actual}")
        else:
            checks["precision"] = check_value(*boundary(kind, places))

    # Re-establish a valid result before each invalid action, then correct it with different inputs.
    labels = {"split": ("金额", "人数"), "divide": ("被除数", "除数"), "add": ("首项", "第二项")}[kind]
    invalid = [("", "4", labels[0] + "留空"), ("84", "", labels[1] + "留空")]
    if kind == "split":
        invalid += [("84", b, f"人数={b}") for b in ("0", "-2", "2.5")]
    elif kind == "divide":
        invalid.append(("84", "0", "除数=0"))
    failures, missing = [], []
    for a, b, label in invalid:
        seed = check_value("84", "4")
        if seed["status"] != "passed":
            missing.append("无法建立有效计算基线")
            break
        old = reference(kind, "84", "4", places, mode)
        values, error = submit(a, b)
        issues = []
        if not error:
            issues.append("未提示错误")
        if values:
            issues.append(f"仍显示 {values[0]}")
        elif any(old in s for s in snapshot(root) if s not in baseline and not ERROR.search(s)):
            issues.append(f"残留 {old}")
        if issues:
            failures.append(label + " " + "、".join(issues))
        recovery = check_value("117", "9")
        if recovery["status"] == "failed":
            failures.append(f"{label} 纠正后仍异常")
        elif recovery["status"] != "passed":
            missing.append(f"{label} 纠正后结果不明确")
    if failures:
        checks["invalid"] = status("failed", "先算 84、4，再改为 " + "；".join(failures))
    elif missing:
        checks["invalid"] = status("skipped", missing[0])
    else:
        checks["invalid"] = status("passed", f"{len(invalid)} 组无效输入均有提示，旧结果消失，纠正后可重算")

    if reset.count() != 1:
        checks["reset"] = status("skipped", "未识别到唯一重置按钮")
        return
    for a, b, label in [("84", "4", "有效计算"), ("", "4", "错误输入")]:
        previous, error = submit(a, b)
        if not (previous if a else error):
            checks["reset"] = status("skipped", f"无法建立{label}状态")
            return
        reset.click()
        page.wait_for_timeout(250)
        values, error = readout(snapshot(root), baseline)
        if any(field.input_value() for field in fields) or values or error:
            checks["reset"] = status("failed", f"{label}后点击重置，仍有输入、结果或错误提示")
            return
    checks["reset"] = status("passed", "有效计算和错误输入后分别重置，输入、结果和错误均清空")
