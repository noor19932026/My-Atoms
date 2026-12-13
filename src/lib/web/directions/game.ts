export const discussion = `单机 H5 游戏归 game。明确玩家操作、核心玩法、计分与结束条件，列出可逐项验证的开始、操作反馈和重玩步骤。同是游戏也可以是完全不同的新产品，换玩法时丢弃旧目标。参考现有作品时只提炼通用玩法，设计原创名称、角色、视觉和关卡，不照搬原作。无需账号或联网。
默认静音。仅在用户明确要求声音时讨论声音能力。碰撞、点击、得分可触发短促非音乐音效。背景音轨仅支持玩家自行确认使用权、选择本地文件并手动播放，刷新或关闭清空，不随发布或分享传播。不能生成、内置或在线获取音乐。缺少音轨仍可玩。若用户要求超出此范围，先说明限制并确认是否接受可行部分。`;

export const direction = `实现原创、可玩的单机游戏。不得复刻现有作品、角色、关卡或视觉资产。根据确认的玩法设计独特场景和可辨识角色，用精致矢量几何、层次背景、动效与即时视觉反馈表现游戏状态。不要虚构排行榜或数据。
尺寸确定后先绘制首帧和操作提示，再等待用户开始。首屏完整显示游戏区域和开始按钮，避免滚屏。按目标方向限制画面比例，为外部按钮留出高度，棋盘等比缩放，竖屏在桌面居中限宽。手机支持触控，桌面支持键盘。得分、生命或进度用页面可读的真实数值。用带中文文字的 HTML button 控制开始、暂停、继续与重开，不能只是画布里的图案。
实时游戏用 Canvas 或 SVG，指针按实际边界映射逻辑坐标。用 ref 持有最新运行状态、按键和动画时间，使用单一 requestAnimationFrame 循环按时间差更新并清理，暂停和结束停止绘制，继续或切换标签不跳帧。角色各部件统一用局部坐标，避免重复平移。避免闭包捕获旧数组，重开清空上一局状态。确保玩家有足够反应时间，能通过操作赢得分数。`;

export const gameEffects = ["collision", "click", "score"] as const;
type Effect = typeof gameEffects[number];
const triggers: Record<Effect, RegExp> = {
  collision: /碰撞|碰到|撞击|撞墙|撞到|撞自|撞上|相撞|collision|crash/i,
  click: /点击|点按|按键|按钮|触碰|click|tap/i,
  score: /得分|加分|吃到|吃食物|吃物品|拾取|积分|score|pickup/i,
};
const trackPattern = /背景音(?:乐|轨|频)?|配乐|音轨|音乐|bgm|backgroundmusic|音频(?!反馈)(?:文件|导入|播放|开关|音量|静音)|(?:自有|本地|自选|选择|导入).{0,6}音频(?!反馈)|静音(?:按钮|开关|控件)/i;
const effectPattern = /音效|声音|声效|音响效果|音频反馈|(?:碰撞|撞击|撞墙|点击|按键|得分|提示)声|sfx|sound/i;

// 仅依据本次明确指令判定。分别处理“不要音乐，只加碰撞音效”和“只改布局，保留音效”。
export function gameAudioIntent(prompt: string) {
  let track = false;
  let effects = false;
  let silent = false;
  const events = new Set<Effect>();
  const excluded = new Set<Effect>();
  const text = prompt.normalize("NFKC").replace(/[^\S\n]+/g, "").replace(/音乐效果/g, "声音效果")
    .replace(/(背景音乐|音轨|配乐|音乐|bgm|音效|声音|声效)(?:都|也)?(?:不需要|不要|不用|禁用|关闭)(?=$|[,。;!\n])/gi, "不要$1");
  for (const part of text.split(/[,。;!\n]|(?:但是?|同时|另外|不过)|(?=不要|不需要|无需|只要|只加)/)) {
    if (!part || /不变|不改|不动|照旧|保留原|维持原|保持原|保持音效/.test(part)) continue;
    if (/(?:没有|缺少|未提供|未选择|未导入|无)(?:背景)?音轨.*(?:也|仍)|不(?:要|可|能|允许)?自动播放|禁止自动播放/.test(part)) continue;
    const localTrack = trackPattern.test(part);
    const sfx = effectPattern.test(part);
    const denied = /不(?:要|需|用|必|加|做|含|提供|生成|启用|支持|希望|想|要求|允许)|无需|无须|移除|去掉|删掉|关闭|取消|禁用|禁止|无(?:声|音效|音乐|背景音|音轨|配乐)/.test(part);
    if (/静音(?:游戏|模式|$)|无声游戏/.test(part) && !/取消静音|解除静音/.test(part)) silent = true;
    if (localTrack && !denied) track = true;
    if (!sfx) continue;
    // “点击开始、得分后触发碰撞音效”只指碰撞；“碰撞、点击、得分音效”则是并列要求。
    const segments = part.split(/触发|播放|发出|添加|增加|需要/);
    const subject = segments.reverse().find(value => gameEffects.some(key => triggers[key].test(value))) ?? "";
    const related = gameEffects.filter(key => triggers[key].test(subject));
    if (denied) {
      if (related.length) related.forEach(event => excluded.add(event));
      else silent = true;
    } else {
      effects = true;
      related.forEach(event => events.add(event));
    }
  }
  if (silent && track && !effects) gameEffects.forEach(event => excluded.add(event));
  for (const event of excluded) events.delete(event);
  return { track, effects, events, excluded, silent: silent && !effects && !track,
    change: track || effects || silent || excluded.size > 0 };
}

export function audioGuidance(intent: ReturnType<typeof gameAudioIntent>) {
  if (intent.silent) return "用户要求静音，移除全部声音调用，保持游戏流程和视觉反馈。";
  if (!intent.change) return "默认静音。没有新的声音需求，不新增声音调用，保留已有接线。";
  const remove = intent.excluded.size ? "移除这些事件的声音调用：" + [...intent.excluded].join("、") + "。" : "";
  if (!intent.effects && !intent.track) return remove + "其他声音及玩法保持不变。";
  const selected = intent.events.size ? [...intent.events] : gameEffects.filter(event => !intent.excluded.has(event));
  const calls = selected.map(event => "gameAudio.play('" + event + "')").join("、");
  const feedback = intent.effects
    ? (intent.events.size ? "逐项接入" : "按真实玩法至少接入一项") + calls +
      "。collision 对应碰撞，click 对应点击，score 对应得分或拾取。参数必须是固定字符串，每次事件只触发一次短促非音乐噪声，不能在每帧调用。若碰撞导致游戏结束，先触发碰撞反馈，再调用 gameAudio.stop()。"
    : "仅需本地背景音轨入口，不新增事件音效。";
  return `在真实状态转换处直接调用平台自动注入的 gameAudio。无需 import，不自行定义、取别名或解构。游戏开始、暂停、继续、重新开始、结束必须分别调用 gameAudio.start()、gameAudio.pause()、gameAudio.resume()、gameAudio.restart()、gameAudio.stop()。开始必须由玩家操作触发，禁止在渲染或挂载时自动播放。
${feedback}${remove}
平台自动提供「声音」面板、音效与背景音轨独立音量及静音控制。右下角为声音入口留出 96×56 像素，不能遮住游戏操作。不要自行绘制音频控件、创建文件输入或读取文件。玩家自行确认有权使用该本地音轨、选择音轨并点播放。无音轨也能正常游戏。不得声称已生成、内置、导入或发布背景音乐。`;
}
