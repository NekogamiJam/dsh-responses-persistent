# dsh-responses-persistent

[English](README.en-US.md) · [测试与兼容性](TESTING.zh-CN.md) · [GitHub Releases](https://github.com/NekogamiJam/dsh-responses-persistent/releases) · [MIT](LICENSE)

在「推理等级」里选择 **Persistent**，让模型在多次工具调用之间查看 UTC 时间和剩余预算。切回普通档位即可退出。

面向 DeepSeek Harness 桌面 Web 的标准模式和 pi-ai HTTP Responses。v0.4.3 新增对 DSH 0.4.0-rc.1 的验证，保留 0.3.0-rc.5 及 0.4.0-alpha.1 / alpha.2。版本门槛也允许后续 0.4.0 RC 和 0.4.x 正式版加载，但不代表这些版本已经通过测试。为 GPT-6.3 Astra 等模型增加 Persistent 选项；不增加 Provider，不读取 API 密钥配置，也不需要额外代理。

## 兼容性

所有 Responses 地址统一采用 **Codex 风格的客户端持续工作模式**，不是 OpenAI 服务端原生 Persistent。无需选择协议。

- Muze AI + GPT-6.3 Astra：已在 DSH 0.3.0-rc.1 实测多轮对话；rc.2 通过组件级离线检查，未实测完整桌面环境。未连续运行 12 小时。
- OpenAI 官方直连及其他线路：未经实测，可能拒绝 `reasoning.effort: "disabled"`。不会自动切换协议。使用前请确认线路支持上述参数。

## 安装和试用

1. 在 DSH 插件管理器中添加 `dsh-responses-persistent@0.4.3`，或执行 `dsh plugin add dsh-responses-persistent@0.4.3`。也可下载 [v0.4.3 安装包](https://github.com/NekogamiJam/dsh-responses-persistent/releases/download/v0.4.3/dsh-responses-persistent-0.4.3.tgz) 本地安装。升级无需重新添加档位。
2. 在「设置 → 模型」中编辑已保存的 OpenAI Responses 提供商。展开目标模型，启用推理等级，在「添加档位」右侧点击「添加 Persistent」，再保存。重新展开后看到 `Persistent / 24h` 即表示已保存。可删除该行并保存。新建线路请先原生保存一次，支持模型别名。
3. 新建普通会话，选择该模型，在「推理等级」内选 Persistent。模型按钮会显示 `GPT-6.3 Astra Persistent`。按会话、提供商、模型 ID、接口地址摘要匹配；显示档位不代表上游已确认。
4. 在 Muze AI 试用时可问：“调用一次 clock__curr_time，报告工具返回的 UTC 时间，然后结束；不要等待或修改文件。” 若出现重复 400，请立即停止重试，反馈脱敏错误，不要分享密钥或完整请求。
5. 恢复普通模式只需切回 Medium、Max 等。移除模型能力会清除对应会话选项。请等本轮结束再改设置或停用插件。

## 缓存前缀复用

本轮首次请求在输入末尾追加模式指令和时间。后续按原始输入前缀的 SHA-256 摘要回放已提交的提醒，不根据最新 user 消息重新排列。续期只追加；相同输入沿用已提交的时间标记。新轮次重算预算，以最新任务截止时间为准。跨轮只在同会话、同线路且历史匹配时复用，最多为 32 个会话保留轮间索引，超过 2048 个时间标记的索引不跨轮保留，不保留消息正文或媒体。

压缩、历史回退、模型切换、进程重启或其他插件改写历史可能让部分前缀无法复用。历史提醒会占用少量输入空间，插件不保证实际缓存命中率。

## 工作方式与限制

- **全部 Responses 接口**：采用 Codex CLI 0.177.4 兼容方案。请求 `reasoning: {effort: "disabled", context: "all_turns"}`，请求加密推理，加入开发者指令、UTC 期限和当前时间。不会发 `type: clock` 或 `reasoning.experimental.persistent`，不要求返回 `reasoning_deadline`。网关仍必须接受相应推理字段。不会自动回退到 Max，也不会主动重发计费请求。
- 以该轮首次主请求为起点，模型可见预算 24 小时；达到 12 小时后的下一次请求从当前时刻重新计算 24 小时。首个请求提供时间，在工具续接时按 1 秒间隔补充提醒，不起后台定时任务。参考 [Codex 时间逻辑](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/session/time_reminder.rs) 与 [默认配置](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/config/mod.rs)。
- 这是在 DSH 上的兼容实现，而非完整的 Codex 运行环境。工具历史由 pi-ai 处理，使用 DSH 标准函数 `clock__curr_time`、`clock__sleep` 代替 Codex 专有命名空间和运行环境。等待参数 `duration_ms` 为 1–43200000 整数，可被同会话新输入唤醒或取消。开发者提示按任务范围改写，不自动扩大用户授权。24h 不是强制运行时长，DSH、工具、网络或网关可能更早超时，使用量可能显著增加。
- 只增强选中会话的主模型请求，Host 包装 fetch 并按上下文、URL 和模型核验。配置仅保存模型路由和启用会话标识；活动预算限本轮，历史标记仅存内存。不支持 WebSocket、后台轮询、崩溃恢复或跨轮次恢复原始输出。上下文压缩可能改变历史。设置页依赖宿主原生界面结构，原生与插件保存分两步完成。

## 相关项目

[dsh-responses-media](https://github.com/NekogamiJam/dsh-responses-media) 为同类 Responses 模型补充音频和视频输入。两者互不依赖，可分别安装。

## 开发验证

源码目录执行 `npm run check` 和 `npm test`。在配置了 DSH_INSTALL_DIR 的本机 Electron Node 模式运行 `test/clock.test.js`、`test/host.mjs`；后者使用独立 Cordis 上下文、真实 PiAiAdapter 与 pi-ai HTTP 流函数，替换网络为内存 SSE。额外参数 `direct` 模拟官方地址，验证与其他地址的请求构造一致（不访问真实 API），`before` 或 `after` 仅用于开发时加载相邻的 Media 项目验证包装顺序；发布包不包含测试或 Media 依赖。
