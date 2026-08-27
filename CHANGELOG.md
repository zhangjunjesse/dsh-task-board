# Changelog

## 0.1.1

First published version. (0.1.0 existed only locally for a few hours and was
never released; the two fixes below came out of verifying it in a real DSH.)

### Features

- **工作区级任务看板**：任务存在工作区的 `.dsh/tasks.json`，同一工作区的所有会话
  （含之后新建的）读写同一份。共享是路径解析的自然结果，没有后台同步机制。
- **会话顶部「任务」标签页**：注册在 `conversation.view`，看板 / 列表双视图、
  右侧详情抽屉、拖拽改状态与排序、搜索与筛选、`N` `/` `1-4` `↑↓` `Esc` 快捷键。
- **5 个模型工具**：`task_list` / `task_get` / `task_create` / `task_update` /
  `task_delete`，让 AI 在对话中读写同一块看板。
- **多会话写入安全**：原子写（临时文件 + rename）+ 版本乐观锁。基于陈旧版本的
  写入被拒绝并告知，而不是静默覆盖。
- **可选 GitHub / GitLab issue 同步**：默认关闭，关闭时不发起任何网络请求；开启后
  逐任务手动绑定，双向同步，冲突按整条记录的最后修改时间决胜。
- **损坏文件不覆盖**：整体解析失败时面板转只读并说明原因，保留原文件字节。

### Fixes（首次真实运行中发现）

- **面板一次失败即永久失败**。挂载时的首次 `board()` 若失败（页面跨 DSH 重启存活、
  或 tab 在宿主半边注册完成前被选中），`board` 永远停在 `null`，错误横幅永远挂着：
  轮询只在版本**变化**时重载，从不重试那次从未成功的加载。现改为未加载成功时重试
  整次加载，并给错误横幅加「重试」按钮。
- **会话解析失败时把任务写进 DSH 安装目录**。当 `sessionId` 指向不存在的会话时，
  旧代码退到 `sandboxPolicy` 的**部署级**根目录——打包安装下即程序目录，实测返回
  `C:\Program Files\DSH Desktop\.dsh\tasks.json`。看板显示为空、工作像是丢了、
  且不报任何错。现改为直接抛 `UnknownWorkspaceError`，不再猜测。
  （原有的加载测试之所以通过，正是依赖了这个错误兜底；已修正并加回归测试。）
