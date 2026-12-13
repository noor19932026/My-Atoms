"""候选算术工具复验。输入、动作和预期均由宿主确定，页面内容不进入报告。"""
import re
from decimal import Decimal

from arithmetic import NUM, controls, readout, reference, snapshot, status


def observe(root):
    # 保留独立数值和常用行内结果；仅折叠完整的算式，避免在说明文字中搜索预期值。
    lines = []
    for text in snapshot(root):
        text = re.sub(r"^(?:计算结果|运算结果|结果|每人应付金额|每人应付|人均金额|人均费用|人均|总和|商|result)"
                      r"\s*[:=为是]?\s*", "", text, flags=re.I)
        formula = re.fullmatch(rf"{NUM}\s*[+÷/]\s*{NUM}\s*=\s*({NUM})", text)
        lines.append(formula[1] if formula else text)
    return lines


def run_candidate(page, root, spec):
    if (not isinstance(spec, dict) or set(spec) - {"kind", "enter", "field", "places"}
            or spec.get("kind") not in ("add", "divide", "split") or type(spec.get("enter")) is not bool
            or ("field" in spec and (type(spec["field"]) is not int or spec["field"] not in (1, 2)))
            or ("places" in spec and (type(spec["places"]) is not int or not 0 <= spec["places"] <= 8))):
        return status("skipped", "计算方式、回车要求或小数位数不明确，请人工复核")
    kind, places = spec["kind"], spec.get("places")
    pair = controls(root, kind)
    if not pair:
        return status("skipped", "无法唯一识别两项输入、操作数顺序及计算按钮")
    fields, calc = pair
    if any(field.get_attribute("type") not in (None, "number", "text", "tel") for field in fields):
        return status("skipped", "未能识别两个可编辑的数字输入框")

    # 每项使用不同的结果，避免把上一次按钮或另一输入框的计算结果当成这次触发的证据。
    cases = [("8", "3"), ("17", "9"), ("25", "12")] if kind == "add" else [
        ("84", "4"), ("37", "2") if places else ("117", "9"), ("75", "3")]
    if kind == "add" and places and fields[0].get_attribute("step") in ("any", "0.1", "0.01", "0.001"):
        # 整数补零正确仍可能先丢弃了小数。选取无需舍入的精确值，不推断舍入模式。
        cases[1] = ("17.5", "9")
    actions = [None, None]
    if spec["enter"]:
        actions = [None, spec["field"]] if "field" in spec else [None, 1, 2]
    # 控件在页面中的次序可能与被除数、除数的语义次序不同。
    visible = root.locator("input:visible:not([readonly]):not([disabled])")
    initial = observe(root)
    auto = None
    for i, (position, (a, b)) in enumerate(zip(actions, cases)):
        action = f"在第 {position} 个输入框按回车" if position else "点击计算按钮"
        expected = reference(kind, a, b, places)
        fields[0].fill(a)
        fields[1].fill(b)
        if position:
            target = visible.nth(position - 1)
            target.click()
        page.wait_for_timeout(650 if position else 300)
        if [field.input_value() for field in fields] != [a, b]:
            return status("skipped", "页面转换了测试输入，请核对操作数和输入限制")
        before = observe(root)
        if position:
            target.press("Enter")
        elif calc.is_enabled():
            calc.click()
        else:
            return status("failed", "已填入两个有效数字，计算按钮仍不可用，请检查启用条件")
        page.wait_for_timeout(450)
        after = observe(root)
        if any(re.search(r"\d,\d", line) for line in after if line not in initial):
            return status("skipped", "数字中含逗号，无法确认小数点或分组方式")
        values, error = readout(after, initial)
        if error:
            return status("failed", action + "后合法输入触发错误，请检查校验逻辑")
        if len(values) > 1:
            return status("skipped", action + "后出现多个结果，无法唯一确认显示值")
        if not values:
            if after == before and i:
                return status("failed", action + "后没有更新结果，请检查触发事件和重新计算逻辑")
            return status("skipped", action + "后未识别出唯一的新数值，请人工核对结果区")
        prior, _ = readout(before, [])
        if after == before and i and Decimal(values[0]) != Decimal(expected):
            return status("failed", action + "后仍保留旧结果，请检查触发事件和重新计算逻辑")
        if Decimal(values[0]) != Decimal(expected):
            return status("failed", action + "后计算值与独立复算不符，请检查运算和结果更新逻辑")
        if places is not None and values[0] != expected:
            return status("failed", action + f"后未固定显示 {places} 位小数，请检查末尾补零及显示格式")
        if any(Decimal(value) == Decimal(expected) for value in prior):
            auto = action + "前已显示预期数值，无法独立验证该操作是否触发计算"

    if auto:
        return status("skipped", auto)
    method = "按钮及回车分别计算" if spec["enter"] else "按钮连续计算"
    precision = f"，均固定显示 {places} 位小数" if places is not None else ""
    return status("passed", method + f"{len(actions)} 组不同输入，结果与独立复算一致" + precision)
