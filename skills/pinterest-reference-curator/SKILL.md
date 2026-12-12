---
name: pinterest-reference-curator
description: 多源美术参考搜集与 Pinterest 精选：支持 Yandex 以图搜图（含局部裁剪）、花瓣（中文/国风）、ArtStation（概念/硬表面/VFX）、Film-Grab（影视剧照/光影）、多源聚合及 Pinterest（编号联系表审图 + similar 顺藤摸瓜 + 自动收藏），交付 PureRef 友好分区原图目录或 Pinterest 图版网址。用户要求找参考、以图搜图、收集参考或整理图版时使用。
---
# 多源美术参考搜集与 Pinterest 精选

目标：依据参考图或主题快速收集能直接指导设计与制作的高质量参考，默认目标 50 张；**单次执行总预算最多 10 分钟，时间优先于数量**。

根据任务 `sourceProvider` 选择执行路线：
- **`multi`（多源聚合，默认推荐） / `yandex` / `huaban` / `artstation` / `filmgrab`**：使用 `reference_search` 工具（无需打开或占用 Pinterest 浏览器），支持 **Yandex 以图搜图 + 局部裁剪**、**花瓣**、**ArtStation**、**Film-Grab** 并发检索、高清编号联系表审图、最终交付**按分区高清原图目录（可直接拖入 PureRef）+ 总览联系表 PNG + 来源索引**。
- **`pinterest`**：使用 `pinterest_queue`（Harness 专用后台浏览器），升级支持**带编号联系表审图（优先查看 `contactSheet`）**、**`similar(pinId)` 顺藤摸瓜以图拓图**、`drain` 媒体拦截提速与容错，以及建板/保存受阻时的 **`export_local` 本地高清原图兜底交付**。

---

## 路线 A：多源搜集与以图搜图（`reference_search`）

适用于 `sourceProvider` 为 `multi` / `yandex` / `huaban` / `artstation` / `filmgrab`，或普通对话要求找参考 / 以图搜图：

1. **先做结构化视觉拆解（Visual Brief，30–45 秒）**：
   - 有参考图时先用 `read_image` 读图，明确拆出 **3 条正交制作维度**（不要只堆近义词）：
     - 建筑 / 道具 / 建模：`01_整体形态与比例` / `02_构造节点与接缝` / `03_材质老化与细节`
     - 特效 / 气氛 / 镜头：`01_主体形态与动态` / `02_发光层次与色彩` / `03_环境氛围与光影`
   - 写明**反面过滤规则**：排除明显 AI 伪结构/透视崩坏图、大水印图库样片、低清小图、带大段广告文字的拼贴图。
2. **有参考图时优先“以图搜图”（局部多裁剪 + 优质命中图二次以图搜图）**：
   - 调用 `reference_search({ action: "reverse_image", imagePath, crop?, limit: 16 })`（利用 `crop: { x, y, width, height }` 归一化坐标分别对**局部核心结构、代表性材质/拉丝/节点、局部纹样**做 2–4 次精准裁剪识图；超宽图或复杂整图直接识图往往偏构图/对称光斑，局部精裁的材质与画风命中率远高于整图）。
   - **当 `sourceProvider` 指定为 `yandex` 且提供了参考图时，严禁被首轮整图噪声吓退而直接切回泛化英文文本凑数**：
     - 联系表卡片上的 `yandex orig` 表示原图尺寸未知、并非低清小图（已修复不再误标缩略图 `320x320`），按视觉质量判断而非猜分辨率；
     - 在首轮局部裁剪识图命中真正贴合材质/画风的高质量图后，可先 `download_pack`（或用已下载的优质命中图）做**二次 `reverse_image` 顺藤摸瓜**，扩充同画风同材质结果；
     - 仅在以图搜图不足时才补少量文本检索，且文本词必须**严格对齐原图的写实度、材质物理属性与文化风格**（禁止用 `game vfx` / `magic rune` 这类泛化词把写实/东方题材洗成卡通游戏技能或西式北欧符阵）。
   - 或直接用 `reference_search({ action: "multi_search", imagePath?, crop?, query?, queriesByProvider?, providers, limit: 18 })` 一次并发聚合 **Yandex 以图搜图 + 花瓣（中文关键词）+ ArtStation（英文专业关键词）+ Film-Grab（片名/场景光影英文词）**。
   - 不同平台给**精炼短词**（用 `queriesByProvider`，避免长句堆词导致 0 命中）：
     - `huaban`：**1–2 个中文核心词**（如 `"古建 斗拱"`、`"仙侠 阵法"`、`"法术特效"`；超过 3 个空格词极易 0 命中）。
     - `artstation`：**2–3 个英文核心词**（如 `"temple roof"`、`"magic vfx"`、`"dark fantasy"`；不要加 `reference` / `concept art` / `professional` 等长后缀）。
     - `filmgrab`：**1–2 个片名或导演/场景词**（如 `"blade runner"`、`"dune"`、`"neon"`）。
     - `yandex`：英文或中英 3–5 词；**以图搜图已内置自动压缩防 HTTP 413**，支持直接传原图或局部 `crop`。
   - 当 HTTP 遇到 Cloudflare 403 / SmartCaptcha / 429 或瞬断时，工具会自动退回用户已配置的 **Harness 专用后台浏览器（`.harness-browser-profile`）** 获取结果（无需手工切换）；仅当专用浏览器仍弹出人工滑块/验证码时才如实报告并切换其余可用来源。
3. **基于高清编号联系表审图（禁止盲选，多轮凑齐有效量）**：
   - 每次 `search` / `reverse_image` / `multi_search` 返回一张带醒目编号 `[1]..[N]` 的网格联系表 `contactSheet` 与 `candidates` 列表。
   - 必须调用 `read_image` 查看 `contactSheet`，按编号精准对照 `candidates[i].id`，筛选真正贴合制作需求的候选，过滤低清、无关、重复与 AI 崩坏图。
   - **不要只搜 1 轮就提前交差**：若首轮入选偏少（远低于目标数）且时间充裕，应按 3 条正交维度换短词、翻页（`page: 2/3`）或换局部 `crop` 追加 2–4 轮检索，再调用 `download_pack` 打包交付。
4. **打包交付 PureRef 友好目录**：
   - 调用 `reference_search({ action: "download_pack", packTitle, jobId, items: [{ id, reviewed: true, reason, category: "01_整体形态" }, ...] })`。
   - 系统自动下载真实高清原图并按 `category` 分入子目录，同时生成总览联系表 `00_总览联系表.jpg` 与 `sources.json`。
   - 工具箱任务调用 `art_toolbox report(status="completed", files=[overviewSheet, ...下载原图/sources.json], previewFile=overviewSheet, summary=...)`，交付**系统文件夹链接**（方便直接全选拖进 PureRef）、各来源命中统计与必要限制。

---

## 路线 B：Pinterest 精选与图版收藏（`pinterest_queue`）

适用于 `sourceProvider: "pinterest"` 或用户明确要求收藏到 Pinterest 图版：

### 工具箱主图版优先
以提交提示中的 `pinterestDestination` /“工具箱已确定保存位置”为准。`append` 授权向指定既有图版和已登记分区添加 Pin，用 `queue bind`，不 `create`；绑定失败不回退新建。`new` 才创建一次图版，实际 `create/bind` 会回写项目记忆。继续任务优先继承 parent 目的地。不要自动合并、移动或删除旧图版。每轮报告本轮新增与累计数量，不混计。

### 时间与规划（硬预算 10 分钟）
直接调用 `pinterest_queue({ action: "begin", jobId })` 即可由队列自动以调用时刻起算 600 秒截止时间（**默认省略 `startedAt`，不要为了查时间戳额外跑 shell 命令**）；排队时间不计，其余全程计入。
- 开始 30–45 秒：读图规划 3 条正交方向与 2–4 个分区，立即开工。
- **关键词找种子 → `similar(pinId)` 顺藤摸瓜**：用关键词搜出 1–3 张最贴合的优质种子 Pin 后，优先用 `pinterest_queue({ action: "similar", queueId, pinId })` 拉取该 Pin 下方的“更多类似 Pin”继续审图，比穷举文字关键词精准得多。
- 第 8 分钟起停止新搜索，优先完成已审核候选的收藏；第 9 分 30 秒起收尾预览，10 分钟到点交付，不延长期限。

### 编号联系表审图 + 3 研究者并行
- 原任务所有者开头立即 `begin({ jobId })`（省略 `startedAt` 由队列自动计时），再用 `pinterest_research(jobId, queueId, requestId, prompt)` 并行启动最多 3 名只读研究者（绝对深度 2，禁止递归，禁止直连 Playwright）。
- 每次 `search` / `similar` 除原有 `screenshot` 外，优先生成高清晰度带编号网格图 **`contactSheet`**（已自动过滤低清缩略图并在每格左上角打 `[1] [2] ...` 编号，避免整页截图偏移与编号错位）。研究者优先 `read_image(contactSheet)` 审图（仅当 `contactSheet` 为空时才退回 `screenshot`），快速判断相关性、清晰度、可借鉴点与去重，立即小批 `enqueue`。
- 禁止仅凭标题/alt 声称审图；无可用视觉能力就报告阻碍。

### 快速收藏与本地兜底
- 主代理用 `create(profileUrl, boardName)` 或 `bind(boardUrl, boardName, section)` 绑定目标图版，再 `drain(auto: true)` 持续短批收藏（已内置详情页媒体资源拦截提速与单次未写入超时重试）。
- 若遇新建图版失败、登录失效或收藏连续受阻，**绝不浪费已审核候选**：调用 `pinterest_queue({ action: "export_local", queueId, jobId })` 将队列内所有已审候选的高清原图下载到本地目录并生成总览联系表，然后 `report` 交付本地文件夹并如实说明 Pinterest 远端限制。
- 正常完成时 `finish` 停止持续收藏并截预览，`report` 后 `close` 清理自有页；候选自动落盘保留，用户明确要求继续时才由原 owner 用 `resume({ jobId, queueId })` 开启新一轮（同样默认省略 `startedAt`）。

### 浏览器与权限约束
- 仅用 Harness 专用后台浏览器，浏览器入口仅限 `pinterest_queue`；不切日常 Chrome、不复制 cookies、不抢焦点、不用全局键鼠；不调用 `browser open` 当作后台恢复（它只用于用户明确请求可见登录）。
- 队列或浏览器基础设施错误即停并报告原始错误；已创建图版即使 0 张或 failed 也在 report summary 写唯一真实根网址。
