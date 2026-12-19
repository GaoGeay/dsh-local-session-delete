# DSH 本地对话删除

适用于 DeepSeek Harness `0.3.0-rc.4`。在侧栏对话的「⋯」菜单底部选择 **删除对话**。弹窗会显示对话名称和 ID，点击 **永久删除** 后移除这条对话的本地会话日志、投影缓存、工作区会话记录和归档、置顶状态。删除无法撤销。

## 安装

Windows 桌面版请先启动一次以初始化配置，随后从系统托盘退出 DSH。打开终端，将下文的包路径换成下载位置，使用随桌面版安装的 `dsh` 命令。

```powershell
dsh plugin --profile desktop add "C:\path\to\dsh-local-session-delete-1.1.0.tgz"
```

Web 版使用其运行时 profile。默认 profile 为 `web`。

```powershell
dsh plugin --profile web add "C:\path\to\dsh-local-session-delete-1.1.0.tgz"
```

安装后重启 DSH。归档对话可从侧栏的归档筛选进入，再用同一个菜单删除。

## 删除范围

- 一次确认对应菜单所在的那条对话。名称相同的对话通过会话 ID 区分。
- 支持删除已落盘会话与尚未落盘的新建空白会话；打开中的会话会通过 `AgentFactory` 句柄正常关闭并释放写锁后再清理。
- 有正在运行的轮次、子代理、后台任务或提醒时，等活动结束后再删除。另一个 DSH 进程占用日志时，关闭占用者后重试。
- 内容寻址附件由 DSH 跨会话共用。删除的范围是当前对话自身的本地记录，已导出、共享或复制到其他对话的内容由各自入口管理。
- 如果移除日志后的清理中断，插件会在下次启动时检查并继续该次删除。

## 卸载

```powershell
dsh plugin --profile desktop remove dsh-local-session-delete
```

Web 版在卸载命令中使用安装时的 profile。执行后重启 DSH。

## 更新日志

### 1.1.0 (`dsh 0.3.0-rc.4`)

- 升级 `engines.dsh` 至 `0.3.0-rc.4`，修复 `0.3.0-rc.4` 插件兼容性校验拒绝安装的问题。
- 适配 `0.3.0-rc.4` 的 `AgentLoop` 工厂注册变更（包装 `AgentFactory` 的 `createAgent` / `resume` / `createFromData` 捕获句柄 `dispose`），修复已打开会话无法被关闭删除的问题。
- 新增对尚未落盘的空白/挂起会话的删除支持，并在删除时同步清理 `JsonlSessionPersistence`、`WorkspaceRegistry` 和 `SessionStatusService` 的内存缓存。
- 适配 `0.3.0-rc.4` 的上下文菜单分区（`afterContent: true`），确保「删除对话」位于「归档」下方菜单最底部，并统一使用 `--dsw-*` 主题色与删除成功提示。

## 兼容性基线

删除入口使用 `0.3.0-rc.4` 的会话菜单、确认弹窗与提示条，服务端使用 DSH 自己的已认证连接、会话写锁和工作区登记服务。包内自带客户端代码，可直接安装。会话日志支持未压缩 JSONL 与 Zstandard 压缩格式。

[DeepSeek Harness 0.3.0-rc.4 发布记录](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.4)
