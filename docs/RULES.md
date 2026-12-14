# 场景记忆 · 规矩清单

这份是"必须怎样"的唯一权威出处。README 讲怎么用，这里有冲突以本文件为准。
规矩不是靠提醒模型自觉，能拦的都写进代码了——下面每条后面都标了它落在哪。

## 一、名字的规矩

场景目录下只有这几个名字有语义：

| 路径 | 结果 | 拦截点 |
| --- | --- | --- |
| `场景/<场景>/身份卡.md` | 存原位，参与注入 | `normalizeTarget` → 白名单 |
| `场景/<场景>/场景私有记忆.md` | 存原位，参与注入 | 同上 |
| `场景/<场景>/当前交接.md` | 存原位，每轮注入全文 | 同上 |
| `场景/<场景>/派单.md` | 存原位 | 同上 |
| `场景/<场景>/摘要/*.md` | 存原位，一轮一份 | `SCENE_SUB` |
| `场景/<场景>/项目记忆/<id>.md` | 存原位，id 先清洗 | `SCENE_SUB` + `safeProjectId` |
| `场景/<场景>/归档/*` | 存原位，只读归档区 | `SCENE_SUB` |
| `场景/<场景>/其他/<任何名字>` | 存原位，**不参与注入** | `SCENE_SUB` |
| 其他名字，如 `交接.md`、`笔记.md` | 自动改写为 `场景/<场景>/其他/<原名>`，返回值带 `notice` | `normalizeTarget` 兜底分支 |
| 未知子目录，如 `场景/x/草稿/a.md` | 自动改写为 `场景/<场景>/其他/草稿/a.md` | 同上 |
| 根目录乱写，如 `随手记.md` | 自动改写为 `其他/随手记.md` | 同上 |
| `_共享/` `_审计/` `_归档/` 下的写入 | 放行，不动 | 显式豁免 |
| 任何含 `..` 的路径 | **直接报错拒绝**，不落盘 | `normalizeTarget` 第一道 |

为什么要自动重定向而不是报错：模型把 `当前交接.md` 写成 `交接.md` 的概率不低，照收就会多一份谁都不读的孤儿，人还会误以为交接更新了。重定向保证内容不丢、目录不脏，同时 `notice` 明确告诉调用方"这个名字不会被每轮注入"。

大小写与尾随点：`gateKey()` 会先去掉尾随的点和空格、再转小写，所以 `当前交接.md.`、`当前交接.MD` 在 Windows 上被当成同一个文件，闸门判断按这个归一后的键来做。

## 二、体积的规矩

| 文件 | 建议线 | 硬闸 | 超限行为 |
| --- | --- | --- | --- |
| `当前交接.md` | 4 KB | 6 KB | 抛错，报出要删多少字节 |
| `场景私有记忆.md` | 16 KB | 24 KB 建议 / 40 KB 硬 | 超 40 KB 抛错 |
| `项目记忆/<id>.md` | 6 KB | 8 KB | 抛错 |
| 任意单文件 | — | 200 KB | 抛错（兜底，防把整个日志灌进来） |

注入预算：`min(3200, max(1500, 交接字节数 / 3))` 字符。也就是交接写满 6 KB 也只注入 3200 字符，剪口在尾部——所以重要的东西放前面。

## 三、写的规矩

1. **删除一律改为移动到 `归档/`**，文件名带时间戳，不真删。宪法第三条，插件自身也遵守。
2. **摘要一轮一份**，文件名 `时间戳-标题.md`，永不覆盖。撞名不覆盖是设计。
3. **改完交接必须盖章**：`memory_seal` 写入 sha 与时间，`memory_check` 见到"改过没盖章"会警告。
4. **每份写入都进审计**：`_审计/写入日志.jsonl`，超过 5000 行截断保留尾部。
5. **写操作镜像到备份目录**：任何 `memory_write` 都会同步一份到 `Memory_备份/`，`/api/health` 的 `same` 字段就是两边比对结果，正常必须是 `true`。Windows 上 `copyfile` 偶发 `EPERM/EBUSY`（杀软扫描、面板正在读、并发写同一文件时目标句柄未释放），插件按指数退避重试 6 次（累计约 1.2 秒），仍失败会进"待补队列"并在下一次任意写入开头自动补镜像，返回值同时给出 `mirrored:false`。手工挪文件（如归归档）会让 `same` 变 `false`，跑一次 `cli.mjs backup` 重建即可。
6. **路径三重校验**：`safeJoin` 用 `path.relative` 判前缀 → 拒绝含 `:` 的 Windows 盘符/ADS 写法 → `assertRealInside` 用 `realpathSync.native` 解析第一个已存在的祖先，卡 junction/符号链接绕行。

## 四、全自动轮次记录（1.8 起）

每轮结束时插件自己落一笔，**不需要模型调用任何工具**，也不占本轮对话的上下文。

- 触发点：DSH 的 `agent/turn-stopping` 事件（`serial` 模式，在 `turn/end` 提交前执行）。落在 `installAutoTurn()`。
- **先总结再写**：拿当前这个模型（`ctx.llm` + `agent.model.current()`）单独发一次轻量调用，把这一轮压成 1~3 行要点——做了什么、结论是什么、下一步是什么。落在 `summarizeTurn()`。
- **两条路取结果**：先试本地快路，走不通再走 `ctx.llm`。
  本地快路按候选端点找，**不假定只有 11434**：`SCENE_MEMORY_SUMMARY_URL` → `SCENE_MEMORY_OLLAMA` → `OLLAMA_HOST` → `http://127.0.0.1:11434`，探通一个就记住（`localSummary()` / `postOllamaChat()`）。
  走的是 ollama 原生 `/api/chat` 带 `think:false`——思考型模型只有这条路关得掉思考（实测 4B 在兼容接口上 16~75 秒、正文全空；原生接口 1.4 秒出可用要点）。
- **只有本地后端才探**：provider 名里带 ollama / lmstudio / local / llama / vllm，或者用户显式配了端点，才试本地；云端用户（openai、deepseek、gemini…）一次都不探，直接走 `ctx.llm`。落在 `shouldTryLocal()`。
- **云端走 `ctx.llm` 必须原样回传 `prepared.config`**（1.9.1 修的坑，云端用户必踩）：`prepareCall(cfg)` 返回的是**归一化后**的 config，会补上界面里选的档位（比如推理强度 High 带来的 `reasoningEffort`）；`prepared.stream(options)` 在分发前用 `callConfigEquals` 逐字段比对 `provider / model / reasoningEffort / temperature / maxTokens / stop`，少任何一个字段就抛
  `INVALID_PREPARED_CALL: prepared LLM call config changed before adapter dispatch`，整轮总结直接失败、只能退回原文。
  正确写法：`const held = prepared.config ?? cfg;` 再 `prepared.stream({ ...held, system, messages, signal })`。另外**一个 `prepared` 只能 dispatch 一次**（第二次抛 `a prepared LLM call can only be dispatched once`），要重试必须重新 `prepareCall()`。
  以前这条一直被本地 ollama 快路掩盖：本地用户根本走不到 `ctx.llm`，所以从没暴露；只有云端（DeepSeek / 千问 / OpenAI 这类没有本地端点的用户）才会撞上。
- **"无"不是结论**：`SUMMARY_SYS` 里写明"这轮只是问答、没有动手操作，也要把问答说清楚的结论写成要点"，只有纯问候（你好/收到/谢谢）、纯报错、空白时才允许输出"无"。第一次结果被判废（回"无"、反问、空）时，在时间预算内用更硬的指令**再试一次**；仍判废才退回原文。落在 `summarizeTurn()` 的 `runOnce()`。
- **探不通要记住，但不能记错**：连不上、超时记 5 分钟，五分内不再试；**返回 404 只说明没这个模型、端点还活着**，不算死——用户 `ollama pull` 完立刻就能用。落在 `localSummary()` 的 `sawServer`。
- 位置：`场景/<场景>/摘要/自动-<YYYY-MM-DD>.md`。一天一份、只追加不覆盖；单份到 180 KB 时自动换成 `自动-<日期>-2.md`、`-3.md`，最多 9 份。走 `autoRecord()`。
- 一段长这样：`## HH:MM:SS · 第 N 轮 · <会话前8位>`，下挂 1~3 行要点。
- 模型压不出来（服务不在、超时、报错、回了空）：退回原文摘录，段落里明确标"模型没总结出来，存的是原文"。整轮总预算 **45 秒**（`SCENE_MEMORY_SUMMARY_BUDGET` 可调），其中首轮默认 35 秒（`SCENE_MEMORY_SUMMARY_TIMEOUT`，本地快路另有 8 秒上限）；`SCENE_MEMORY_AUTO_RAW=0` 可关掉这个兜底（那就宁可不写）。
- **超时要在剩余额度里补刀**：第一次调用烧掉预算、返回空（云端排队时节非常常见），还会再补一刀（`SCENE_MEMORY_SUMMARY_RETRY` 默认 10 秒，额度从 45 秒总预算的剩余里取，首轮烧光了就自动缩到最少 1.5 秒）。两次各自带独立的 `AbortController`，第一次超时不会把第二次掐死。**最坏 45 秒，上限可算，且磁盘上一定有记录。**
- **标签由代码剥，不靠模型自觉**：小模型常把「做了什么：… 结论是什么：…」挤成一行，英文模型写「What was done: … Conclusion: … Next step: …」。`tidySummary()` 把字段名当分隔符切开、去掉标签、丢掉 "无 / nothing / n/a" 这类空字段，最多留 3 行。中英都认。落在 `tidySummary()`。
- **假总结要判废**：`looksLikeSummary()` 会把反问句判成失败——中文"请提供/请告诉/请确认…"，英文"Please provide / Could you clarify / Need more context…"，以及通篇只有一个问句的结果。那是模型在反问你，不是概括。写进去比不写更坏，会被当成"任务没做完"。判废后同样走原文兜底。
- **语言跟着对话走**：`SUMMARY_SYS` 要求用对话本身的语言写，中文对话出中文、英文对话出英文，不强行翻译。
- 总结用哪个模型：默认就是当前对话模型；`SCENE_MEMORY_SUMMARY_MODEL=ollama/qwen35-4b:latest`（或只写模型名沿用当前 provider）可以换成专门做总结的模型。总结质量等于聊天质量，模型答歪了总结必然也歪。
- 记的是哪一轮：以**最后一条有文字的助手消息**为锚，往前找最近一条人类说的话（`source.kind === 'user'` 才算，插件自己注入的不算）。所以恢复旧会话、turn 号跳变，也只会记最新那段，不会把历史再抄一遍。落在 `pickTurn()`。
- 去重：键是 `会话 id + 最后那条助手消息的 id`。同一份回复重复触发（重试、重入、窗口重绘）不会写第二遍。落在 `installAutoTurn()`。
- **下一轮带上"上次干了啥"**：每轮的第一条要点再写进 `摘要/最近.md`，只留最近 5 条；注入时取最后几条、默认不超过 700 字符（`SCENE_MEMORY_RECENT_CHARS` 可调，0 关）。落在 `pushRecent()` / `readRecent()`。
- 关掉：环境变量 `SCENE_MEMORY_AUTO_TURN=0`。事件不存在（老版本 DSH）时只 warn 一行，不影响插件其他功能。
- 出错不传染：handler 全程 try/catch，另有 `raceTimeout()` 兜底。`serial` 模式下抛错会打断 `turn/end` 的提交，所以这里宁可漏记也不许抛、不许卡。
- 依赖 `llm` 注入：`export const inject` 里必须带 `llm`，否则访问 `ctx.llm` 会抛 `cannot get property "llm" without inject`。
- **排错靠文件日志，不靠控制台**：桌面版是 Electron 打包的，插件的 `console.log` 抓不到（日志目录只有 crash 记录）。设 `SCENE_MEMORY_DEBUG=1` 后，每个关键节点（provider/model、快路成败、stream 的 chunk 类型、正文与思考长度、判废原因、抛错堆栈）都会追加到插件根目录的 `debug.log`，超过 2 MB 自动清零。发布包里不含这个文件；平时开关默认关闭，写盘开销为零。

这一节的存在理由：小模型（0.6B / 4B 这类）经常不调工具、或把"你装了插件"读成"帮我装插件"。全自动记录让"有没有记住"不再依赖模型的自觉；先总结再落盘，是为了让文件里存的是结论而不是流水账。

## 五、模型侧怎么保证照做

每轮注入到系统提示的 `section` 内容 = `TOOL_HINT` + `_共享/宪法.md`（前 1200 字符）+ `场景/<场景>/当前交接.md`（≤ 3200 字符）。

`TOOL_HINT` 是固定在**最前面**的短句，专门治小模型的两个毛病：把"你装了插件"读成"帮我装插件"、以及自己瞎起文件名。它明确说：工具已装好，直接调，不要查插件列表、不要提议安装；`file` 只能取那四个名字之一。

工具的 JSON Schema 也只接受 `scene` / `file` / `content` 三个参数，`file` 的描述里写死了白名单。写错名字不会失败，但会拿到 `notice` 告诉你被挪到了 `其他/`。

## 六、自查

- `memory_check`（工具）或 `node cli.mjs check`：列出超线文件、空交接、没盖章的交接，以及**场景根目录下的清单外文件**（`warn` 级，提示挪进 `其他/`）。
- `node cli.mjs verify`：校验交接盖章是否有效。
- 面板 `http://127.0.0.1:7788` 的 `/api/health`：`same=true`、`missing=0`。

## 七、明确不做的

- **不按份数自动清理**。清理只按体积和快照上限（5 GB）走，份数不作为依据。
- **不拦截"名字对但语义放错"**。把交接内容写进 `场景私有记忆.md`，名字合法就放行——这只能靠盖章和 `check` 的语义提示，做不到机器判定。
- **不改宪法**。`_共享/宪法.md` 只有所有者能改，插件只读它、不改它。