# subagent-direct-questions

[![npm](https://img.shields.io/npm/v/dsh-subagent-direct-questions)](https://www.npmjs.com/package/dsh-subagent-direct-questions)

让子 agent 的 `ask_user_question` 直接弹到主会话，并在题干上标明是哪个子 agent 在问。

DSH 原生会拒绝委托身份的提问（错误码 `DELEGATED_CALLER`），且没有配置开关。本插件在运行时把请求改挂到 `parentSession` 链顶端的顶层 agent，于是问题卡片出现在你正在看的那个会话里，答案仍沿原路径返回给子 agent 的那次工具调用，不会影响父 agent 运行。

## 问题现场

子 agent 调 `ask_user_question` 时拿到：

```
Error: human interaction is unavailable while the calling agent is owned by another live agent; include the unresolved question or decision in the child agent's final result
```

这不是提示词问题，是写死的判断，两处：

- `@deepseek-ai/dsh-user-questions` 的 `UserQuestionService.assertLiveRoot()`：
  `agent.session.header.origin === 'subagent'` 就抛 `DELEGATED_CALLER`。
  `ask()`、`askTimed()`、`attachWait()`、`answer()` 四个入口都会过这道检查。
- `@deepseek-ai/dsh-subagent` 在创建子会话时把 `origin` 写成 `subagent`，同时写入 `parentSession` 指向父会话。

服务本身 `static Config = z.object({})`，base 组合里 `user-questions` 那一行也没有 `config`，工具侧 `dsh-tool-ask-user` 的 config 只有 `mode` / `timeout`——所以“允许子 agent 提问”没有配置可改。

## 它做了什么

插件不注册新工具、不改 tool schema，只在 `ctx.userQuestions` 实例上包一层 `ask()` / `askTimed()`：

1. 请求带 `agent` 且该 agent 的 `session.header.origin === 'subagent'` 时，沿 `parentSession` 链向上找到仍在线（`ctx.agents.get()` 能取到）的最顶层 agent。
2. 用顶层 agent 身份重新发起同一个请求。`assertLiveRoot()` 看到的是普通会话，检查通过，问题按顶层会话的 scope 进入 Web answerer。
3. 题干加上来源标签，例如：

   ```
   【子 agent「ask-test」提问】选哪个方案？
   ```

   名字取自 `ctx.subagents.namesOf(agent).self`（多级委托是 `a/b` 这样的路径）；取不到时退化为 `【子 agent 提问】`。只改题干文本，`id` / 选项 / 多选标记都不动，答案仍按 id 配对。
4. 你作答后，答案沿原路径返回给子 agent 的那次工具调用，子 agent 继续工作。

多级委托（子 agent 再派子 agent）会一路走到最顶层。父会话已不在线、或父链成环时，插件原样放行，交回 DSH 原生报错。

## 对父 agent 的影响

提问只发生在 UI 层：请求走的是 `user-questions/request` 这条 scope waterfall，不会往父会话写任何消息，父 agent 的模型看不到这道问题，也不会因此被打断——它只是在等自己的 `subagent` 工具调用返回。

唯一可见的副作用是：问题挂在父会话的 scope 上时，父会话的 `session/wait` 会短暂报告 `pendingInput: 'question'`，这是给外部编排 / SDK 客户端看的状态，不是发给模型的消息。

## 安装

在 DSH 0.2.2-rc.5 上验证。安装走 pnpm，Desktop 版自带；装完有 HMR 的环境立即生效，
否则重启 DSH 后生效。

**1. 从 npm 安装**

**Plugins** 页面 → 添加插件，填入：

```
dsh-subagent-direct-questions
```

或者让 agent 调 `plugin_manager`：

```
plugin_manager(action: "install_bundle", target: "dsh-subagent-direct-questions")
```

版本范围、`engines.dsh` 兼容性、依赖脚本权限都会在安装前检查；装错版本会被回滚。

包页面：[npmjs.com/package/dsh-subagent-direct-questions](https://www.npmjs.com/package/dsh-subagent-direct-questions)
（当前 `0.1.0`）。

**2. 从 GitHub 安装**

仓库里没有构建脚本，不需要额外的 build 步骤。

```
github:wsz040826-sys/subagent-direct-questions
```

安装器会先用 `git ls-remote` 探一次仓库，再用 pnpm 装进 profile；也可以装成 pin 到某个
commit 的固定版本：

```
github:wsz040826-sys/subagent-direct-questions#<commit-sha>
```

**3. 本地目录**

```bash
git clone https://github.com/wsz040826-sys/subagent-direct-questions.git E:/dsh-plugins/subagent-direct-questions
```

然后在 **Plugins** 里选中这个目录安装（`install_bundle` 的 `target` 填绝对路径）。
本地目录以 link 方式接入：改完代码不用重装，下一次 profile 重装配时生效。

**停用与卸载**：**Plugins** 页面里关掉或移除即可。只把下面配置里的 `enabled` 改成 `false`
是停用插件，包仍然留在 profile 里。

## 配置

```yaml
- id: subagent-direct-questions
  name: dsh-subagent-direct-questions
  config:
    enabled: true   # 总开关；false 即退回原生行为
```

## 边界与代价

- 这是对核心不变量的**运行时拦截**，不是官方支持路径；DSH 升级后若 `ask` / `askTimed` 改名或实例不可写，插件会打日志并静默退出，退回原生报错，不会让会话崩掉。
- 只覆盖本进程里的委托（`subagent` / `subagent_fork` 的默认 in-process 后端）。out-of-process 子 agent 的提问发生在另一个进程，本插件不覆盖。
- 同一个服务也被 `@deepseek-ai/dsh-cua` 用于应用审批，因此子 agent 触发的应用审批同样会改挂到主会话。只想放行提问、不放行审批需要额外区分调用方（当前没做，开发者本人使用的是“完全权限”）。
- 问题卡片挂在顶层会话，答案不会出现在子会话的对话记录里；子会话只保留那次工具调用的结果。
- timed 模式下等待表按顶层 agent 记录，客户端 `attachWait` 用同一身份对齐；超时后“稍后补答”的可达性仍以顶层会话为准。

## 测试

```bash
node --test tests/*.test.mjs
```

纯逻辑在 `lib/pure.js`：改挂判定、多级链、父链缺失、成环、题干标签，都不依赖 Cordis，
宿主升级后可单独回归；`tests/apply.test.mjs` 用假 ctx 验证包裹、还原与重复 apply。

## License

[MIT](LICENSE)

---

如果这个插件对你有帮助，欢迎 Star ⭐