// Node 24。只验证用户原话中的明确要求，不启动服务或调用模型。
import assert from "node:assert/strict";
import { behaviorIntent, changeClauses, mobileIntent } from "../src/lib/web/change-intent.ts";

function check(prompt, mobile, required = false, enter = false, places) {
  assert.equal(mobileIntent(prompt), mobile, prompt);
  assert.deepEqual(behaviorIntent(prompt), {
    required, enter, ...(places === undefined ? {} : { places }),
  }, prompt);
}

for (const prompt of [
  "保留原有的加法功能和配色。更新需求：取消先前固定宽度的要求。容器宽度随屏幕缩放，最大宽度 1200，手机宽度下标签和控件单列显示，禁止横向溢出。仅改必要的布局和样式。",
  "只调整移动端布局，不修改业务逻辑。",
  "只改手机端布局，不要改计算逻辑。",
  "只调整布局，支持手机和平板，原来的计算逻辑保持不变。",
  "既有功能和配色不变，手机改成单列。",
  "保留原有功能与配色＋手机端改成单列",
  "手机端单列且原有回车计算不变",
  "改成响应式布局，不要改业务。",
  "移动端的标签和控件改为上下排列。",
  "在 390px 下排成一列。",
  "手机上不允许横向滚动。",
  "只改布局，避免横向溢出。",
]) check(prompt, true);

for (const prompt of [
  "仅改布局，桌面不需要适配手机", "只改桌面端，手机端无需适配", "不做响应式布局",
  "手机无需适配", "仅改布局，手机端保持不变", "手机单列，但允许横向滚动", "手机端布局允许横滚",
  "手机单列，允许手机端横滚", "不提供响应式布局", "不处理移动端布局",
  "修改响应式布局，但不需要适配手机", "适配平板的响应式布局，手机端无需适配",
  "手机上单列，允许横滚。", "查看手机端单列效果", "分析如何实现响应式",
  "仅改样式，换一个配色", "手机按钮变成绿色", "把页面改成单列", "把手机号和姓名放在一列",
  "确认仅改手机布局的方案", "回滚到手机单列并支持回车计算的版本", "请先讨论手机端是否要单列",
  "取消方案", "发布支持回车计算的草稿", "为什么手机端要保留两位小数？",
]) check(prompt, false);
console.log("PASS 手机布局与样式协议独立，排除不适配、允许横滚、纯桌面、问答和版本操作");

check("手机端改成单列，计算结果保留两位小数。", true, true, false, 2);
check("把输入框在手机上改为单列，同时增加回车计算。", true, true, true);
check("手机单列，并增加按 Enter 键提交计算，整数也显示 .00。", true, true, true, 2);
check("不要改业务，但在手机上改成单栏。", true);
check("不需要支持回车，但结果固定显示 3 位小数。", false, true, false, 3);
check("不要保留两位小数，新增回车计算。", false, true, true);
check("无需适配手机。请增加回车计算，计算逻辑保持不变。", false, true, true);
check("布局方面只改样式，把按钮圆角改成 20 像素。功能方面，计算结果固定显示两位小数。", false, true, false, 2);
check("页面只改样式，另外让用户按回车也能计算。", false, true, true);
check("手机端新增统计功能", false, true);
check("仅改样式，另外添加计算按钮", false, true);
check("只改布局并修复计算逻辑", false, true);
check("增加非空行统计，保留原有计算逻辑。", false, true);
check("增加回车换行，不支持回车计算", false, true);
assert.deepEqual(changeClauses("只改手机布局，不要修改原有计算逻辑，另外新增统计功能。"), ["只改手机布局", "另外新增统计功能"]);
console.log("PASS 混合布局与功能要求分别识别，否定和保留只约束相应子句");

for (const prompt of ["回车计算", "按下回车键后自动触发计算", "允许用户按 Enter 提交计算", "ENTER 键即可计算"]) {
  check(prompt, false, true, true);
}
for (const prompt of ["保留 2 位小数", "计算结果固定为两位小数", "输出显示两位小数，整数也显示 .00",
  "显示到小数点后两位", "小数点后保留两位", "结果保留小数点后两位", "小数位数改为 2", "整数也要显示为 1.00"]) {
  check(prompt, false, true, false, 2);
}
check("结果精确到零位小数", false, true, false, 0);
check("金额保留 3 位小数，距离保留 2 位小数", false, true);
for (const prompt of [
  "保留原有计算逻辑", "原有回车计算和两位小数不变", "保留原有回车计算和两位小数不变",
  "保留原来的两位小数格式", "不要改业务", "不需要支持回车", "不增加回车计算",
  "把计算按钮的颜色改成蓝色", "只改回车计算按钮的样式", "把输入框提示改成“按回车计算”的文案",
  "把按钮文字换成按 Enter 计算", "不要改小数点后两位", "保留原来小数位数",
  "输入允许两位小数", "小数输入框加圆角", "回车登录", "用户输入回车换行", "页面有两个输入框",
]) check(prompt, false);
check("保留原有回车计算和两位小数不变，手机端改成单列", true);
check("在任一输入框按回车计算", false, true, true);
check("在任意一个输入框按回车都能计算", false, true, true);
check("两个输入框按下 Enter 键均可求和", false, true, true);
check("第一和第二个输入框都保留原有回车计算，改为手机单列", true);
assert.equal(behaviorIntent("只在第一个输入框按下 Enter 触发计算").field, 1);
assert.equal(behaviorIntent("在第二个输入框按回车计算，不修改第一项").field, 2);
assert.equal(behaviorIntent("第一个输入框和第二个输入框按回车计算").field, undefined);
console.log("PASS 回车计算、明确小数位与保留原行为、仅改文案或样式正确区分");
