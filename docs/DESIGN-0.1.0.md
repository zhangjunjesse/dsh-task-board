# dsh-task-board 0.1.0 —— 工作区级任务看板

状态：**已接受并实现（accepted, implemented）· 验收部分待真实运行验证** · owner：本文件 · 2026-08-26

本文件是这次改动的唯一归属决策记录。代码已按本文件落地，§5 记录了每条验收标准的**实际**证据；其中依赖 DSH 重启才能观察的两条已标注为待验证，尚未标为通过。等这两条拿到证据后，把 §5 的状态补齐即可，不另开文件。

---

## 1. 问题（与解法无关）

DSH 的会话是彼此隔离的一次性容器。一个用户在同一个工作区里，往往跨十几个会话推进同一批工作，但**没有任何跨会话、人和 AI 都能读写的待办事实来源**：

- 任务状态活在人的脑子里和历史聊天记录里，新开一个会话就丢失；
- 新会话里的 AI 对"这个工作区现在要做什么、卡在哪"一无所知，每次都要人重新交代；
- 现有的 `todo_write` 是**单会话、进程内、模型私有**的临时清单，会话关闭即消失，人也无法在会话之外查看或编辑；
- 已经在 GitHub/GitLab 上管理的 issue 与本地推进过程完全脱节，人要在两个系统之间手工对账。

把"做一个插件"这个解法拿掉，上面四条依然成立。

## 2. 非目标

- 不做多人实时协作、不引入服务端（单机 + 工作区文件即可）；
- 不替代 GitHub Projects / Jira / 飞书项目，不做甘特图、燃尽图、工时统计；
- 不做跨工作区的全局任务视图（用户明确要求以工作区为边界）。

## 3. 方案

一个独立的 DSH 插件包 `dsh-task-board`，四个面：

| 面 | 内容 |
|---|---|
| 存储 | 工作区根目录 `.dsh/tasks.json`，单文件 JSON，原子写 + 版本乐观锁 |
| UI | `conversation.view` 增加「任务」tab，看板 / 列表双视图 |
| AI | 注册 5 个模型工具 + 一行 systemPrompt 上下文 |
| 同步 | 可选 GitHub / GitLab issue 双向同步，逐任务手动绑定 |

### 3.1 为什么是工作区文件，而不是 DSH 私有存储

需求 3（同一工作区所有会话看到同一份内容）可以用 workspaceId 索引的私有存储实现，也可以用工作区目录里的一个文件实现。选后者，因为它额外买到三件事：

- 任务数据**可随仓库 git 提交**，同事 clone 下来就有；
- 用户可以直接打开、备份、手工编辑、diff；
- 换机器、换 DSH 安装，任务跟着仓库走。

代价：在用户仓库里多一个 `.dsh/` 目录。可接受——路径通过插件配置 `storePath` 可改，不想入库的人自行 `.gitignore`。

"所有会话共享"由此变成一个**自然结果而不是一个需要维护的机制**：所有会话读写同一个绝对路径。

### 3.2 数据模型

```jsonc
// .dsh/tasks.json
{
  "version": 1,
  "nextId": 13,
  "updatedAt": "2026-08-26T09:00:00.000Z",
  "tasks": [
    {
      "id": "T-12",
      "title": "修 parser 空输入崩溃",
      "status": "doing",           // todo | doing | blocked | done
      "priority": "P1",            // P0 | P1 | P2 | P3
      "tags": ["bug", "parser"],
      "assignee": null,
      "notes": "复现步骤…（markdown）",
      "order": 300,                // 列内手工排序，稀疏整数
      "createdAt": "…", "updatedAt": "…", "doneAt": null,
      "createdBy": "ai",           // user | ai
      "sessionId": "sess_abc",     // 哪个会话创建的，UI 可跳回
      "remote": null               // 或 { provider, repo, number, url, syncedAt, remoteUpdatedAt }
    }
  ]
}
```

**为什么状态只有 4 个**：看板列多了每列太窄，卡片信息被压扁。`todo / doing / blocked / done` 覆盖真实流转；把 `blocked` 单独成列是有意的——"卡住的事"是最容易被遗忘、也最需要被看见的一类，藏在 todo 里就等于没有。积压（backlog）用 `todo` + `P3` 表达，不值得为它多一列。

**为什么 order 是稀疏整数**：拖拽排序时只改被拖动的那一张卡（取前后邻居中值），不需要重写整列，减少并发写冲突面。

### 3.3 并发：多会话同时写同一个文件

这是"工作区内共享"的必答题，不能回避。

- 每次写 = 读当前文件 → 校验 `updatedAt` 未变（乐观锁）→ 写临时文件 → `rename` 原子替换。
- 版本不匹配时**不静默覆盖**：写入失败并返回冲突，UI 顶部出现「任务已被其他会话更新，点此刷新」，AI 工具则收到明确的冲突错误并可重试。
- 客户端面板在打开时以 3s 间隔轮询文件 `mtime`（廉价 stat，不读内容），mtime 变了才拉全量。

### 3.4 UI 设计

体验目标：**不点进去也能知道有没有事，点进去 3 秒内能改完一个状态。**

- **Tab 标签**：`任务 · 3` —— 数字是"进行中 + 阻塞"的数量，直接长在 tab 上。为 0 时不显示数字。
- **顶栏**：视图切换（看板／列表）· 搜索框（标题 + notes + 标签全文）· 过滤 chip（优先级／标签／负责人）· `+ 新建`。
- **看板**：4 列定宽，卡片显示 优先级色条 / 标题 / 标签 / 同步图标 / 负责人头像字。跨列拖拽改状态，列内拖拽改顺序。
- **详情用右侧抽屉，不用模态**：模态会挡住看板，改完一个任务要关掉才能看下一个；抽屉可以边看板边编辑，还能连续点不同卡片。
- **抽屉内容**：标题内联编辑 · 状态/优先级/负责人下拉 · 标签输入 · Markdown notes（编辑／预览切换）· 同步区 · 元信息（创建于哪个会话，可跳转）。
- **键盘**：`N` 新建 · `/` 聚焦搜索 · `↑↓` 移动选中 · `1-4` 直接改选中卡片状态 · `Esc` 关抽屉。快捷键是"好用"和"能用"的分界线。
- **空态不摆烂**：不是一句"暂无任务"，而是三个一键动作 ——「新建第一个任务」「从 GitHub 导入 issue」「让 AI 帮我拆解目标」。
- **乐观更新**：本地先渲染，写失败再回滚并提示。

### 3.5 AI 侧

注册 5 个工具（命名与 DSH 既有工具风格一致，snake_case）：

| 工具 | 说明 |
|---|---|
| `task_list` | 按 status / tag / assignee / query 过滤，返回精简行（不含 notes 全文），默认限 50 条 |
| `task_get` | 单个任务全文，含 notes 与远端绑定 |
| `task_create` | 建任务，返回新 id；`createdBy` 自动记为 `ai`，`sessionId` 记当前会话 |
| `task_update` | 改任意字段；status 改为 done 时自动写 `doneAt` |
| `task_delete` | 删除 |

同步不给模型工具（避免模型擅自往仓库建 issue），只由人在 UI 触发。

**systemPrompt 上下文：本版不做，已放弃。** 原计划注入一行 `任务看板：3 进行中 / 5 待办 …` 作为可发现性提示。实现时查到 `PromptContext.text` 的签名是 `string | ((ctx: AssembleContext) => string)`——**同步**返回，而看板是异步文件读取；且没有契约说明 `AssembleContext` 携带会话，因而无法确定该注入哪个工作区的看板。两个缺口都只能靠猜，猜错的代价是每轮给模型一个错误的任务摘要，比没有更糟。改为把"这块看板是跨会话持久的、和 `todo_write` 不同"写进 `task_list` / `task_create` 的工具描述里——模型照样能发现，且不依赖未确认的契约。重新捡起的条件：Inspect 暴露出 `AssembleContext` 的会话字段。

### 3.6 GitHub / GitLab 同步

默认关闭。开启后**逐任务手动绑定**（抽屉里点「推送到 GitHub」），而不是全量自动建 issue —— 本地会有大量琐碎 todo，全自动同步只会制造 issue 噪音。

字段映射：

| Task | Issue | 说明 |
|---|---|---|
| `title` | `title` | |
| `notes` | `body` | 末尾追加锚点 `<!-- dsh-task:T-12 -->`，用于反查绑定 |
| `status: done` | `state: closed` | 其余状态为 `open` |
| `status: doing / blocked` | label `dsh:doing` / `dsh:blocked` | |
| `priority` | label `P0`…`P3` | |
| `tags` | labels | 原样映射 |
| `assignee` | `assignees[0]` | |
| **不同步** | — | `order`、`sessionId`、`createdBy`、`id`（本地展示概念，推上去只污染 issue） |

- **方向**：双向。本地改动即时推送；拉取由人点「同步」触发，或按配置间隔（默认关闭）轮询。
- **冲突**：比较 `task.updatedAt` 与 issue 的 `updated_at`，新的一方胜出，被覆盖方在 UI 上给一次 undo。
- **凭据不落盘明文**：走 DSH `credentials` 服务，或环境变量 `GITHUB_TOKEN` / `GITLAB_TOKEN`。插件配置只存 `provider` / `repo` / `baseUrl` / `enabled`。

## 4. 被认真考虑过的替代方案

| 替代 | 为什么不选 |
|---|---|
| 扩展现有 `todo_write` | 它的语义就是"单轮会话内的临时计划"，且是 DSH 内建、模型私有、无 UI。把持久化和人类编辑塞进去会破坏它现有的窄契约，且拿不到跨会话共享。 |
| 存 DSH 私有存储（workspaceId 索引） | 能满足共享，但拿不到可 git 提交、可手工查看、可随仓库迁移这三条。见 3.1。 |
| 直接把 GitHub Issues 当唯一存储 | 强制联网、强制有仓库、每次读写都是 API 往返、私人琐碎 todo 无处安放。同步降级为可选功能是正确的耦合度。 |
| Markdown（TASKS.md）而非 JSON | 人可读性更好，但拖拽排序、结构化过滤、远端绑定元数据都要靠脆弱的文本解析，且并发写冲突几乎无法安全处理。JSON + UI 才是可靠组合。 |
| UI 放侧边栏 / 底部 dock | 用户明确要求会话顶部 tab；且看板需要整个会话体的宽度，`conversation.view` 是唯一能给出这个面积的座位。 |

## 5. 验收标准与实际证据

证据全部跑在**构建产物 `lib/`** 上（`node --test test/*.test.mjs`），即 harness 真正加载的那份代码，而不是只对 TypeScript 源做静态推断。

| # | 声明 | 状态 | 实际证据 |
|---|---|---|---|
| A1 | 会话顶部「对话 / 轨迹」旁出现「任务」tab | ✅ **真实 DSH 已确认** | 重启后用户在会话顶部看到「任务」tab。 |
| A2 | 同工作区不同会话看到同一份任务 | ✅ 存储层已证 | `test/load.test.mjs`「the tools read and write the workspace board end to end」：两个**互相独立**的 Cordis Context 各自 `apply()`，指向同一 workspaceRoot；会话 1 用 `task_create` 建的任务，会话 2 用 `task_list` 读到。 |
| A3 | 新建会话同样可见 | ✅ 同上 | 上述第二个 Context 就是"后建的会话"这一情形；看板是磁盘文件，与会话生命周期无关。 |
| A4 | AI 可读可写任务 | ✅ **真实产品路径已证** | 在运行中的 DSH 里由模型实际调用 `task_create`，任务落到本会话工作区的 `space-开发-dsh插件开发\.dsh\tasks.json`，`createdBy:"ai"`、`sessionId` 为真实会话 id。另有单测走通 create → list → update(done) → get → delete。 |
| A9 | RPC 端点真实可达 | ✅ **真实 HTTP 已证** | 对 `http://127.0.0.1:43120/api/taskBoard/board` 发合法 rpc 信封，返回 `{"ok":true,...}` 并带正确的工作区路径；对照组 `/api/totallyBogusNs/nope` 返回 404，说明"命名空间未注册"才是 404，而 `taskBoard` 已注册。 |
| A5 | 并发写不静默丢数据 | ✅ | `test/store.test.mjs`「a write based on a stale revision is rejected」：A 写入后，持旧版本的 B 写入抛 `BoardConflictError`，且事后 A 的数据在、B 的不在。另有 12 个并发写入全部保留、id 不重复。 |
| A6 | 同步默认关闭 | ⏳ **待验证（UI 部分）** | 配置层已证：`new Config({})` 的 `sync` 未开启，`resolveSync` 对"无 repo"也判为关闭。抽屉在关闭时显示"未开启 Issue 同步"而非同步按钮——这段需真实渲染确认。 |
| A7 | 关闭同步时零网络行为 | ✅ | 负向检索：全仓 `fetch(` 只出现 1 处（`src/sync.ts:136`），其三个调用点 `syncTask` / `importable` / `importIssues` 均以 `this.sync.enabled` 为前置；`src/index.ts` 的 5 个工具不引用 sync 模块。 |
| A8 | 手工改坏文件不会被覆盖 | ✅ | `test/store.test.mjs`：写入 `{ broken` 后 `read()` 抛 `BoardCorruptError`，且断言文件字节原封不动。 |

合计 31 项测试全部通过；`npm run build` 通过并断言四个产物齐全。

**剩余不确定性**：A6 的 UI 文案仍需肉眼确认；两个 0.1.1 修复（见 §9）也需要在重启后的真实 DSH 里再走一遍。

## 9. 0.1.1：首次真实运行暴露的两个缺陷

首次装进真实 DSH 后，用户报告面板显示 `transport failure for /api/taskBoard/board: HTTP 404`。排查过程与结论：

**排查证据**：动态 Cordis 探针在**运行中的进程内**读到 `taskBoard` 与已知可用的 `claudeCode` 两个远端服务，二者的 `typertRemote` 绑定形状完全一致（`{ serviceKey, namespace }` 均正确）；随后直接对 HTTP 端点发请求，`/api/taskBoard/board` 返回 200，而 `/api/totallyBogusNs/nope` 返回 404。**结论：路由是注册成功的，404 并非配置或接线错误。**

### 缺陷 1：面板一次失败即永久失败（这才是用户看到的症状的原因）

面板挂载时立刻发一次 `board()`。若这一次失败（页面跨 DSH 重启存活、或 tab 在宿主半边注册完成前就被选中，都会撞上），`board` 永远停在 `null`，错误横幅永远挂着——因为轮询只在**版本变化**时才重新加载，且 `catch {}` 把错误吞掉，**永远不会重试那次从未成功的加载**。

> 这一条是**确证的设计缺陷**；至于最初那次 404 的确切触发时刻，我没有复现，因此"跨重启的陈旧页面"只是最合理的解释，不是已证事实。但无论触发原因是什么，"一次瞬时失败即永久卡死"都必须修。

修复：轮询在 `board === null` 时重新尝试整次加载；错误横幅加「重试」按钮。

### 缺陷 2：会话解析不出来时，任务被静默写进 DSH 安装目录

真实 HTTP 调用暴露：传一个不存在的 sessionId，`board()` 返回的路径是 **`C:\Program Files\DSH Desktop\.dsh\tasks.json`**。原因是解析不出会话时会退到 `sandboxPolicy` 的**部署级** workspaceRoot，在打包安装下就是程序目录。

这是最恶劣的一类错误：看板显示为空、工作像是丢了、而且**没有任何报错**。修复：sessionId 指向一个不存在的会话时直接抛 `UnknownWorkspaceError`，不再猜。已存在但没有 cwd 的会话仍沿用 harness 自己的答案——那是它的裁决，不是我们的猜测。

附带发现：原先的 `load.test.mjs` 之所以通过，正是**依赖了这个错误的兜底**（stub 的 `sessions.get()` 恒返回 `undefined`）。测试在验证错误的行为。已改为区分"已知会话"与"未知会话"，并新增一条回归测试锁住"拒绝猜测"。

## 6. 风险与主动放弃的能力

- **风险：`.dsh/tasks.json` 被用户手工改坏。** 缓解：读取时 schema 校验，损坏则加载为只读并提示，不覆盖原文件。
- **风险：同步的双向冲突语义对用户不直观。** 缓解：默认关闭；冲突时显式提示 + undo，不做静默合并。
- **主动放弃：** 多人实时协同、任务依赖关系图、循环任务、提醒/通知。这些都会把单文件模型撑破，需要真正的服务端。
- **未验证边界：** GitLab 私有部署实例（自定义 baseUrl）在本机无凭据可测，将标注为未验证。

## 7. 交付边界

包目录：`C:\Users\Administrator\Desktop\dsh-workspace\space-开发-dsh-task-board`（独立包，不并入 `dsh-claude-code` 仓库）。

已接入本机 web profile：`~/.dsh/profiles/web/package.json` 的 `dependencies` 与 `dsh.profile.bundles` 各加一行 `dsh-task-board`，包体以 `file:` 链接到上面的目录。

## 8. 实施中发现的运维陷阱（已记入 README）

`~/.dsh/profiles` 目录**没有 `package.json`**，但所有插件都装在它下面的 `node_modules` 里。在该目录执行 `npm install <单个包>` 时，npm 会把这个无清单目录当成空项目，从而**把其余已装插件全部当作多余依赖删除**。本次实施踩中了这一点，一次删掉 542 个包（`dsh-claude-code` / `dsh-spec-loop` / `dsh-claude-driver` / `dsh-better-sidebar` / `dsh-mindseye` / `dsh-pocket` / 市场插件），已用一条包含全部包的 `npm install` 复原并逐个校验版本。

复原时两个包按 caret 范围升了版：`dsh-pocket` 1.9.2 → 1.14.5、`dsh-mindseye` 0.2.1 → 0.2.7。

这条与本决策无关，但会咬到下一个装插件的人，因此写进了 README 的安装小节作为警告。真正的修法是给 `~/.dsh/profiles` 补一个 `package.json` 清单——那是 DSH 部署侧的决策，不在本次改动范围内。
