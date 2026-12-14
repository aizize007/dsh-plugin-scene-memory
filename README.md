# 场景记忆 · dsh-plugin-scene-memory

> 给 DeepSeek Harness（DSH）用的记忆插件：**把 AI 的记忆从对话流里搬出来，单独存成文件**。
> 换会话不用重新讲一遍背景，记忆超了会被闸门拦下，随时能回到上一轮的状态。

![记忆面板](预览-新界面.png)
![神经元视图](预览-粒子.png)
![沉浸模式](预览-沉浸.png)

---

## 它解决什么问题

AI 的上下文窗口是有限的，而人干一件事往往要跨很多轮、很多天。

常规做法是把历史一股脑塞回去，结果是：**前面几千字全是废话，真正要用的三句话被淹了**；或者换个会话，昨天谈定的方案就"失忆"了。

这个插件换了个思路：**记忆是一个文件夹，不是一个字符串**。

- 每个场景（项目）有自己的一份私有记忆、一份"当前交接"、一份身份卡和派单表；
- 每轮真正注入模型的只有 **宪法 + 当前交接**，也就是"这次要干什么"的浓缩版；
- 交接写了多少字有硬闸：超过 **6 KB** 直接拒写，逼你先压缩再写；
- 私有记忆随便长（建议 24 KB，硬闸 40 KB），因为它不每轮注入，是"要用时去查"的部分；
- 交接改完必须**盖章**（sha256 前 16 位），没盖章的交接会被体检拦下，防止"改了但没交代清楚"就换会话；
- **每一轮聊完，插件自己把这一问一答落到 `摘要/自动-<日期>.md`**，不靠模型记得调工具。

一句话：**该进模型的短，该留档的长，长的那部分按需取。**

## 两种视图

| 视图 | 用途 |
| --- | --- |
| 记忆面板 | 按 tab 编辑私有记忆 / 交接 / 身份卡 / 派单 / 项目 / 摘要，右上角实时显示当前占用字节数 |
| 神经元视图 | 把场景、记忆文件、项目之间的引用关系画成 3D 粒子网络，节点是 180–700 颗真实粒子聚成的球，边上还有流动的粒子 |

支持沉浸模式（顶栏按钮 / 工具条 ⛶ / 快捷键 `F`，`Esc` 退出，鼠标静止 3.4 秒自动淡出控件），也可以直接开 `http://127.0.0.1:7788/?imm=1`。

## 环境要求

| 项目 | 要求 | 说明 |
| --- | --- | --- |
| DeepSeek Harness | 0.3.x（支持 `dsh.profile.bundles`） | 更老的版本请用 1.7.5 及以前的手写 patch 方式 |
| Node | ≥ 18 | DSH 自带的 24.x 就够 |
| 模型上下文 | **≥ 32K，推荐 64K+** | 10 个工具的描述 + 每轮注入约占 1 万 token，8K 窗口会直接报 `CONTEXT_WINDOW_EXCEEDED` |

**模型怎么选：**

| 模型 | 结论 | 说明 |
| --- | --- | --- |
| 云端 API（DeepSeek 官方等） | 推荐 | 工具调用准、窗口大，体验最好；每轮自动总结也走云端自己的通道，1.9.1 实测可正常写摘要 |
| 本地 7B~9B | 可用 | 要把上下文窗口配到 32K 以上，否则工具定义就把窗口吃满 |
| 本地 ≤3B | 不推荐 | 工具选择准确率低，常见现象是调错工具、或绕去调 `plugin_manager` 查插件列表 |

## 安装

### 方式一：DSH 应用内添加（推荐）

DSH 里 **插件 → 添加插件**，输入框填下面任一形式：

```
dsh-plugin-scene-memory                                       # 从 npm 装
https://github.com/aizize007/dsh-plugin-scene-memory          # 从 GitHub 装（源码）
https://gitee.com/aizeze/dsh-plugin-scene-memory              # 国内镜像
C:\Users\你\.dsh\plugins\scene-memory                          # 从本地目录装
```

### 方式二：命令行装（等价的底层操作）

装一个 bundle 要做两件事：

```powershell
# 1) 把包放进 profile 的依赖里（DSH 自带 pnpm，路径按你的安装位置调整）
cd $env:USERPROFILE\.dsh\profiles\desktop
& "D:\...\DeepSeek Harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" `
  "D:\...\dependencies\pnpm\bin\pnpm.cjs" add "file:C:\Users\你\.dsh\plugins\scene-memory"
```

```jsonc
// 2) profile/package.json 里，把包名加进 dsh.profile.bundles
"dsh": {
  "profile": {
    "bundles": [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-web-app",
      "@deepseek-ai/dsh-desktop-host",
      "dsh-plugin-scene-memory"   // ← 加这一行
    ]
  }
}
```

v1.7.6 起本包自带 `cordis.patch.yml`，并在 `package.json` 里声明了 `dsh.bundle.patch`，
DSH 会自动把它当成一层 patch 叠加，**不再需要**往 profile 的 `cordis.patch.yml` 里手写 `- insert:`。

> 两个实测踩过的坑，写这儿省你时间：
> 1. `node_modules\dsh-plugin-scene-memory\cordis.patch.yml` 必须真的存在。pnpm 复用旧目录时不补新增文件，缺了 DSH 只打一行 `skipping profile bundle`，插件静默不加载。
> 2. 从 1.7.5 及更早版本升上来时，旧版在 profile 的 `cordis.patch.yml` 里写过 `- insert:` 条目，要删掉，否则同一个插件加载两遍、注入的交接文本会重复一份。

改完重启 DSH。验证：

```powershell
Get-NetTCPConnection -LocalPort 7788 -State Listen   # 面板端口起来了 = 插件 apply 跑过了
Invoke-RestMethod http://127.0.0.1:7788/api/health   # 有返回 = 面板正常
```

### 方式三：Windows 一键脚本

```powershell
.\一键安装.cmd
```

脚本会把插件拷到 `~\.dsh\plugins\scene-memory`、用 DSH 自带 pnpm 登记、写进 bundle 列表、清掉旧的 insert 残留、初始化记忆并盖章示例交接。卸载用 `一键卸载.cmd`（会问要不要留记忆到文档目录，并把 bundle 登记一起清干净）。

## 装完能干什么

插件会给模型挂上 10 个工具，它自己会判断什么时候用：

| 工具 | 作用 |
| --- | --- |
| `memory_read` | 读某个场景的记忆文件 |
| `memory_write` | 写记忆（自动套 6 / 24 / 40 KB 闸门，超了告诉你要删多少字节） |
| `memory_summary` | 把这一轮摘要落成新文件，不覆盖旧的 |
| `memory_handoff` | 换会话：归档旧交接，开一份空白交接 |
| `memory_check` | 体检：谁超线了、哪份交接是空的、谁改了没盖章 |
| `memory_dispatch` | 往派单表追加一条（给谁、要什么、要不要回执） |
| `memory_project` | 项目记忆的增删查改（建议 ≤6 KB / 硬闸 8 KB） |
| `memory_seal` | 给交接盖章 / 校验章 |
| `memory_backup` | 整份记忆镜像 + 打时间戳快照 |
| `memory_restore` | 出事了用备份覆盖回来（当前这份先留档） |

另外每轮会自动注入"宪法 + 当前交接"，不用模型主动去读。

注入内容的最前面还有一段固定的**工具用法提示**（"记忆工具已就绪，直接调用"）。这是专门给 3B / 4B 这类小模型加的：它们看到"你装了 xx 插件"容易理解成"帮我装插件"，然后跑去调 `plugin_manager` 查列表，反而一次 `memory_summary` 都不调。有了这段，模型会直接动手存。

## 全自动轮次记录

**不靠模型自觉，也不照抄原话**：每轮结束（DSH 的 `agent/turn-stopping`）插件让当前模型先把这一轮压成 1~3 行要点，再落盘。模型一个工具都不用调。

```markdown
# 自动轮次记录 · 2026-12-14

## 12:54:48 · 第 1 轮 · da391283
- 把插件从 v1.8.0 升到 v1.8.1，加了模型总结
- 总结失败时退回原文并在段落里标注
- 下一步：补 RULES 和 README
```

| 事项 | 做法 |
| --- | --- |
| 谁总结 | 当前这个模型，走 DSH 自己的 `ctx.llm`，独立一次轻量调用（不占本轮对话上下文、不要额外 key） |
| 存哪 | `场景/<场景>/摘要/自动-<YYYY-MM-DD>.md`，一天一份、只追加不覆盖 |
| 太大 | 单份到 180 KB 自动换 `自动-<日期>-2.md`、`-3.md`，最多 9 份 |
| 记哪一轮 | 以最后一条有内容的助手回复为锚，往前找最近一条人类发言 |
| 不重复 | 按"会话 id + 那条回复的 id"去重，重试、重入、窗口重绘都不会写两遍 |
| 恢复旧会话 | turn 号会跳变，所以不按 turn 号去重，只记最新那段，不会重抄历史 |
| 总结失败 | 退回原文摘录并标注；`SCENE_MEMORY_AUTO_RAW=0` 可以改成"宁可不写" |
| 出错 | 全程 try/catch + 超时兜底 —— 这个钩子是串行的，抛错会打断轮次提交 |
| 关掉 | 环境变量 `SCENE_MEMORY_AUTO_TURN=0` |

**下次调用只带关键的那点**：每轮第一条要点再滚进 `摘要/最近.md`（只留最近 5 条），
下一轮注入时会放在交接前面，一段"上次干了啥"。默认不超过 700 字符，`SCENE_MEMORY_RECENT_CHARS` 可调，0 关。

用 0.5B / 0.6B 这种极小模型时这两条最有用：它可能压根不调工具，但每轮聊完，磁盘上都有一段人话总结。

**思考型模型有个坑，插件已经替你绕开了**：Qwen3 系这类会先"想"再答的模型，在 OpenAI 兼容
接口上会把 token 几乎全烧在思考里，正文是空串。实测 `qwen35-4b` 走兼容接口 16~75 秒、`content` 全空；
改走 ollama 原生 `/api/chat` 并带 `think:false`，1.4 秒、12 个 token 就给出可用要点。

插件不假定你用哪个后端，按下面的顺序自己找路：

| 你的环境 | 每轮总结走哪条路 | 要配什么 |
| --- | --- | --- |
| 云端 API（DeepSeek / OpenAI / 通义 / Kimi / Gemini…） | 直接用 DSH 自己的模型通道，一个本地端口都不碰（1.9.1 起已实测云端能正常写摘要） | 什么都不用配 |
| 本地 ollama，默认端口 | ollama 原生 `/api/chat` + `think:false` | 什么都不用配 |
| 本地 ollama，换了端口或在另一台机器 | 同上 | `SCENE_MEMORY_OLLAMA=http://主机:端口`，或设 ollama 自己的 `OLLAMA_HOST` |
| LM Studio / vLLM / llama.cpp | 走 DSH 自己的模型通道（它们不做长思考，正文正常） | 什么都不用配 |
| 模型没 pull、服务没开 | 退回原文摘录并标注"模型没总结出来" | — |

探不通的端点会记住，五分钟内不再重试，不会每轮都干等一次超时。云端用户设 `SCENE_MEMORY_OLLAMA=off`
可以彻底关掉这条本地快路。

### 云端实测结论（1.9.1）

真机跑过 DeepSeek-V4.1-Flash（DSH 里的「DeepSeek 账号」通道，推理强度 High）：连发 3 轮，每轮都在
`摘要/自动-<日期>.md` 落下带时间戳的段落，要点写进 `摘要/最近.md`，`_审计/写入日志.jsonl` 同步记一笔。

过程中踩到一个只有云端才会遇的坑：DSH 的 `prepared.stream()` 会逐字段核对 `prepareCall()` 归一化后的
config（界面选了 High 档就多一个 `reasoningEffort`），少传一个字段直接报
`prepared LLM call config changed before adapter dispatch`，整轮总结作废、退回原文。
1.9.1 已改成原样回传 `prepared.config`，并加了"判废后重试一次"的兜底。

排错开关：`SCENE_MEMORY_DEBUG=1` 会把每步写进插件目录的 `debug.log`（桌面版 Electron 抓不到 console 输出）。

### 压测结论（1.9.2）

真机连发 48 轮：**48/48 都落盘**，46 轮是模型总结，2 轮因云端排队吃满超时退回原文。
逻辑压测 100 次（混入回"无"、反问、空、只有思考、英文标签、超时、抛错）：**100/100 落盘，钩子 0 次抛错**。

一句话：**写入从不依赖模型配合**——模型正常写总结，不正常写原文，最差也留一行"这轮发生了什么"。

**一句实话**：总结质量等于聊天质量。模型自己答歪了（把小模型常见的"技能列表"读成任务），总结出来的必然也是歪的。
所以插件会过滤两种"假总结"——反问你"请提供…"、或者通篇只有一个问句——判废后退回原文并标注，不让它污染记忆。
真要让总结好看，用 `SCENE_MEMORY_SUMMARY_MODEL` 指一个能干的模型：

```powershell
$env:SCENE_MEMORY_SUMMARY_MODEL = "ollama/qwen35-4b:latest"   # 0.6B 聊天、4B 总结
```

## 命令行

装上以后除了在 DSH 里用，也能直接命令行操作（零依赖，只要 Node ≥ 18）：

```bash
node cli.mjs init                       # 建目录结构
node cli.mjs list                       # 有哪些场景
node cli.mjs check                      # 体检
node cli.mjs write 代码开发 场景私有记忆.md -f note.md
node cli.mjs handoff 代码开发           # 换会话
node cli.mjs seal 代码开发              # 盖章
node cli.mjs backup                     # 备份
node cli.mjs view                       # 起面板
```

完整 26 条命令：`init list new read write summary handoff limits project seal audit check inject backup mirror diff restore sanitize pack verify unpack auto watch prune view`。

## 数据放哪

默认在 `~/.dsh-scene-memory/`，改路径用环境变量 `SCENE_MEMORY_ROOT`。

```
Memory/
├── 场景/
│   └── 代码开发/
│       ├── 身份卡.md
│       ├── 场景私有记忆.md        # 建议 24 KB，硬闸 40 KB
│       ├── 当前交接.md            # 硬闸 6 KB，每轮注入
│       ├── 派单.md
│       ├── 摘要/                  # 一轮一份，永不覆盖；自动-<日期>.md 是每轮自动落的
│       ├── 项目记忆/<id>.md       # 建议 6 KB，硬闸 8 KB
│       └── 其他/                  # 非标准文件名自动归到这里（不参与注入）
├── _共享/
│   ├── 宪法.md                    # 永不变的规则
│   ├── 任务看板.md
│   └── 项目.json                  # 项目路由表
├── _审计/
│   └── 写入日志.jsonl             # 每次写盘都留痕
└── _归档/
```

备份在 `Memory_备份/`：整份镜像 + `快照/<时间戳>-<标签>/`，默认每 30 分钟自动打一次（只在内容变了才打），总容量超过 5 GB 自动清理最旧的。

## 文件名的规矩

每个场景目录下只有四个名字有语义：`身份卡.md`、`场景私有记忆.md`、`当前交接.md`、`派单.md`，外加 `摘要/`、`项目记忆/`、`归档/`、`其他/` 四个子目录。

写别的名字不会丢内容，但会**自动归到该场景的 `其他/`**，返回值里明确写着"这个名字不会被每轮注入"。原因很实际：模型很容易把 `当前交接.md` 写成 `交接.md`，如果照收，目录里就多一份谁都不读的孤儿文件，人还会误以为交接已被更新。单文件另有 200 KB 兜底上限，路径里的 `..` 一律拒绝。

体检（`memory_check`）会把场景根目录下的清单外文件单独列一条，提醒你挪进 `其他/`。

体积闸门、盖章、审计、注入预算、以及"明确不做什么"，**完整规矩清单见 [docs/RULES.md](docs/RULES.md)** ——那份是权威出处，有冲突以它为准。

## 配置

全部用环境变量，不写死在代码里：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `SCENE_MEMORY_ROOT` | `~/.dsh-scene-memory/Memory` | 记忆根目录 |
| `SCENE_MEMORY_HANDOFF_KB` | 6 | 当前交接硬闸 |
| `SCENE_MEMORY_PRIVATE_KB` | 24 | 私有记忆建议线 |
| `SCENE_MEMORY_PRIVATE_HARD_KB` | 40 | 私有记忆硬闸 |
| `SCENE_MEMORY_PROJECT_KB` | 6 | 项目记忆建议线 |
| `SCENE_MEMORY_PROJECT_HARD_KB` | 8 | 项目记忆硬闸 |
| `SCENE_MEMORY_MAX_GB` | 5 | 备份总容量上限 |
| `SCENE_MEMORY_AUTO_MIN` | 30 | 自动备份间隔（分钟），0 = 关 |
| `SCENE_MEMORY_AUTO_TURN` | 1 | 设为 0 关掉每轮自动记录 |
| `SCENE_MEMORY_SUMMARY_BUDGET` | 45000 | 单轮总结的总预算（毫秒），首轮 + 补刀都在里面，超了写原文 |
| `SCENE_MEMORY_SUMMARY_TIMEOUT` | 35000 | 首轮总结的超时（毫秒），不超过总预算 |
| `SCENE_MEMORY_SUMMARY_RETRY` | 10000 | 判废后补刀的额度（毫秒），从总预算剩余里取 |
| `SCENE_MEMORY_SUMMARY_MODEL` | 空 | 指定专门做总结的模型，如 `ollama/qwen35-4b:latest`；留空就用当前对话模型 |
| `SCENE_MEMORY_OLLAMA` | `http://127.0.0.1:11434` | 总结时优先走的本地 ollama 地址（原生接口，能关掉思考）；设 `off` 跳过 |
| `SCENE_MEMORY_SUMMARY_URL` | 空 | 完整端点地址，可写到 `/api/chat`；比 `SCENE_MEMORY_OLLAMA` 优先 |
| `SCENE_MEMORY_SUMMARY_KEY` | 空 | 本地端点需要鉴权时的 Bearer token |
| `SCENE_MEMORY_LOCAL` | 空 | 设 `off` 等同关掉本地快路，全部走 DSH 模型通道 |
| `SCENE_MEMORY_AUTO_RAW` | 1 | 设为 0 则总结失败时宁可不写、不存原文 |
| `SCENE_MEMORY_RECENT_CHARS` | 700 | "上次干了啥"注入上限（字符），0 = 不注入 |
| `SCENE_MEMORY_PORT` | 7788 | 面板端口 |
| `SCENE_MEMORY_UI` | 1 | 设为 0 不自动起面板 |

## 为什么是 6 KB

因为要让"当前交接"**完整地**进模型，而不是被截断。

中文 1 个字 3 字节，6 KB 约 2000 字；注入预算取 `min(3200, 交接上限对应汉字数)`，也就是说 6 KB 的交接能 100% 进去。

之前试过 4 KB（约 1365 字，也能 100%），但写不下一个稍复杂的任务；试过 20 KB（约 45% 能进模型），等于自己骗自己。**6 KB 是"能完整注入"和"够写清楚一件事"的交点**。

私有记忆不参与每轮注入，所以可以放到 40 KB —— 它是查的，不是灌的。

## 兼容性

- 在 **DSH 0.3.x**（Electron 桌面版）+ Windows 11 上实测通过：bundle 层被正确加载、10 个工具全部注册、系统提示注入生效、面板正常起。
- 包结构对齐官方 bundle：`dsh.bundle.patch` + 包根 `cordis.patch.yml` + `icon.svg` + `locale/*.json` + `docs/DETAIL.md`，`profile/package.json` 的 `dsh.profile.bundles` 里登记包名即可被识别。
- 插件按 Cordis 规范写：`export const inject`、`ctx.tools.register({ ..., output: { schema, render }, execute })`、`ctx.systemPrompt.section(...)`。
- 不要去掉 `inject`：Cordis 在插件声明依赖前访问 `ctx.tools` 会直接抛 `cannot get property "tools" without inject`，而 DSH 只会打一行 `1 entry did not activate` 的警告 —— 很容易误判成"装了但没效果"。

## 目录

```
icon.svg            插件图标（36×36，插件列表里显示）
locale/*.json       插件元信息：en / zh-CN 的标题、简介、详情页路径
docs/DETAIL.md      插件详情页正文
cordis.patch.yml    bundle 层：把自己 insert 进 profile
plugin/index.js     Cordis 适配层（工具注册、注入、起面板）
core/memory.mjs     全部读写规则和闸门，插件和面板共用，谁都不能绕过
ui/index.html       面板：星云玻璃主题 + 3D 粒子神经元
server.mjs          零依赖 HTTP 服务（16 个接口）
cli.mjs             命令行（26 条）
```

## License

MIT © 艾则则·吾斯曼