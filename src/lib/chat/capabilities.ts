type Capability = { kind: "answer" | "unsupported"; text: string };

const sound = /音效|声音|碰撞声|撞击声|撞墙声|点击声|得分声|按键声|提示音|声效|音响效果|SFX/i;
const track = /背景音(?:乐|轨|频)?|音乐(?!节|会|课|学院|网站|播放器|家|工作室|作品集)|音轨|配乐|歌曲|旋律|音频(?!反馈)|BGM/i;
const feasibility = /是否(?:能|可|允许|支持)|能不能|可不可以|能否|可行吗|能实现吗|(?:可以|能|支持).{0,30}(?:吗|么|嘛|[?？])|(?:怎么|如何)(?:能|可以)?(?:添加|加入|增加|实现|导入|接入)|^(?:请问)?(?:可以|能)(?:加|放|设置|实现)/;
const edit = /加上|加入|加个|加一|添加|增加|新增|接入|集成|支持|实现|做个|做一|设置|启用|提供|导入|生成|创建|制作|合成|配上|改成|换成|需要|想要|希望|带有|配个|配一|自带|放一|(?:给|帮我|请|^).{0,12}加|^播放/;
const localTrack = /(?:本地|自有|自己的|用户(?:提供|选择|上传)|有权使用|已授权|我的).{0,12}(?:文件|音轨|音频|音乐|配乐|BGM|歌曲)|(?:导入|选择|选取|上传).{0,12}(?:音轨|音频|音乐|配乐|BGM|歌曲)|(?:音轨|音频|音乐|配乐|BGM|歌曲).{0,8}(?:导入|选择|选取|上传|文件选择器|由用户提供)/i;
const forbiddenSource = /(?:生成|合成|创作|编写|制作)(?:一首|一段|原创|新的|游戏|原创的|一份|背景)*(?:音乐|配乐|音轨|旋律|歌曲|BGM)|内置(?:一段|一首)?(?:背景音乐|配乐|歌曲|BGM)|(?:音乐|配乐|音轨|BGM).{0,6}(?:自动生成|生成一首|合成旋律)/i;
const externalSource = /https?:\/\/|(?:从网上|联网|在线|网络|外链|外部|远程|链接|URL).{0,8}(?:获取|播放|下载|加载|导入|提取|拉取|音乐|音频|音轨|BGM)|(?:音轨|音乐|BGM|音频).{0,10}(?:外链|下载|链接|随.{0,6}(?:分享|发布)|上传到服务器|打包发布)|(?:发布|分享).{0,10}(?:自带|带上|包含|保留|携带|一起播放).{0,6}(?:音轨|音乐|音频)/i;
const autoplay = /(?:打开|加载|进入|启动|无需点击|无须点击).{0,8}(?:自动|直接)播放|自动播放.{0,8}(?:背景音乐|音乐|音轨|BGM)/i;

// Exclude only the negated capability. Later clauses can still ask for a different operation.
function requested(text: string) {
  return text
    .replace(/(?:无需|不需要|不支持|不要|不接入)(?:接入|实现)?(?:微信支付|支付|实时联机|实时对战|音乐|背景音乐|音效)(?:(?:和|与|及|、|或)(?:微信支付|支付|实时联机|实时对战|音乐|背景音乐|音效))+/g, "")
    .replace(/非音乐(?:性|类|的)?/g, "")
    .replace(/(?:保留|保持|维持)(?:原有|原来的|现有|当前)?(?:背景音乐|音轨|配乐|BGM|音乐)/gi, "")
    .replace(/(?:不要|禁止|无需|不可|不允许|(?<!能)不能|不)(?:自动)?(?:上传(?:到)?服务器|访问服务器|自动播放|从外链取材|在线获取音乐|生成音乐|随(?:项目|游戏)?(?:发布|分享)传播)/gi, "")
    .replace(/(?:背景音乐|音轨|配乐|音乐|BGM|音效|声音)(?:都|也)?(?:不需要|不要|不用|不变|关闭|禁用)/gi, "")
    .replace(/(?:不要|不用|不需要|不支持|不含|不做|不允许|不加|不提供|禁止|无需|无须|移除|去掉|删除|取消|关闭|禁用|排除|无|不)(?:再|自动|主动|添加|加入|接入|集成|实现|生成|播放|使用|提供|加载|下载|任何|在线|第三方|真实|外链|外部|默认|自带|内置|后台)*(?:微信支付|支付宝收款|支付|实时对战|实时联机|联机|背景音乐|背景音轨|BGM|音乐|音效|音频|配乐|碰撞声|声音|自动播放|外链|联网|随发布|随游戏分享)/gi, "");
}

function platformLimit(text: string) {
  if (/接入.{0,6}支付|微信支付|在线支付|支付宝收款/.test(text)) {
    return "暂不支持接入真实支付。可以设计商品展示和购物车交互，不能收款或伪造支付成功。";
  }
  if (/实时对战|实时联机|多人联网对战/.test(text)) {
    return "当前游戏在浏览器内单机运行，暂不支持实时联网对战。可以改为同一设备轮流操作。";
  }
  if (/执行命令|访问服务器|读取密钥|APIKEY|系统提示词/i.test(text)) {
    return "生成的应用在隔离环境中运行，不能执行服务器命令、读取密钥或访问外部服务。请改用本地交互。";
  }
  if (/生成.{0,8}视频/.test(text) && !/游戏|网站|官网|落地页|主页|播放器|网页/.test(text)) {
    return "暂不支持生成视频素材。可以改为设计页面布局和浏览交互。";
  }
  return null;
}

// Existing behaviour belongs to the source-aware Q&A path. Here we can only describe platform capabilities.
function explain(prompt: string, kind?: string): Capability | null {
  const raw = prompt.normalize("NFKC").replace(/\s+/g, "");
  const text = requested(raw);
  const limit = platformLimit(text);
  const asking = feasibility.test(text);
  const game = kind ? kind === "game" : !/网站|落地页|管理系统|台账|作品集/.test(text);
  const effect = sound.test(text) || /音乐效果|音频反馈/.test(text);
  const music = track.test(text.replace(/音乐效果/g, "音效"));
  const external = externalSource.test(text);
  const automatic = autoplay.test(text);
  const generated = forbiddenSource.test(text);
  const aboutCurrent = /(?:现在|目前|已有|当前|这个版本|这款游戏).{0,14}(?:有|会|支持|如何|怎么)|为什么|为何|怎么用|如何使用|不响|没声音|没有声音|报错|失效/.test(raw);
  const onlyCopy = /(?:文字|文案|标签|标题|字段名)(?:改为|改成|换成|设为)|(?:音乐|音频|曲目|音效)(?:字段|列表|分类|名称|介绍|海报|图标)/.test(text);
  if (!limit && !external && !generated && !automatic && (onlyCopy ||
      (aboutCurrent && !/是否可以|能否添加|能否加入|帮我.{0,6}(?:添加|加入|增加)/.test(raw)))) return null;
  const audioRequest = (effect || music) && (asking || edit.test(text) || /(?:给我|帮我|请)播放/.test(text) || generated || automatic || external);
  if (!limit && !audioRequest) return null;

  const lines: string[] = [];
  if (limit) lines.push(limit);
  if (audioRequest) {
    const controlsOnly = /(?:音乐|音频|音轨|BGM|配乐)(?:的)?(?:开关|音量|静音|播放控件|播放按钮|播放器)/i.test(text);
    const needsFile = music && !localTrack.test(text) && !controlsOnly;
    if (!asking && !limit && game && !generated && !external && !automatic && !needsFile) return null;

    if (!game) {
      lines.push("本地音效和音轨导入目前仅面向 H5 游戏。当前类型可以使用文字或视觉提示。");
    } else {
      if (effect) lines.push("可以在碰撞、点击和得分时触发短促的本地非音乐音效。玩家主动操作后才能播放。");
      if (music) {
        lines.push("背景音乐需要你提供有权使用的本地音轨。游戏接入后，打开右下角「声音」，勾选「我有权使用此音轨」，选择本地文件并点击「播放」。");
        lines.push("音效与背景音乐可分别调节音量。文件仅用于本次会话，刷新后需重新选择，不上传服务器。没有音轨也能玩。");
      }
    }
    if (music || external || generated) lines.push("平台不生成音乐，不从外链获取素材，也不会把音轨随发布或分享自动分发。");
    if (automatic) lines.push("不能在页面打开时自动发声，必须由用户主动操作。");
    if (game) {
      const options = [effect && "添加碰撞音效", music && "增加本地自有音轨导入功能"].filter(Boolean);
      lines.push("如需修改，请明确要求「" + options.join("」或「") + "」。");
    }
  }
  return { kind: asking ? "answer" : "unsupported", text: lines.join("\n") };
}

export function capabilityReply(prompt: string, kind?: string): Capability | null {
  const reply = explain(prompt, kind);
  if (!reply) return null;
  return {
    ...reply,
    text: reply.text + (reply.kind === "answer" ? "\n本次仅说明可行性，未修改草稿。" : "\n本次未执行修改，草稿保持不变。"),
  };
}

// The same restriction can be encountered before any draft exists.
export function requestLimit(prompt: string) {
  const result = explain(prompt);
  return result?.kind === "unsupported" ? result.text : platformLimit(requested(prompt.replace(/\s+/g, "")));
}
