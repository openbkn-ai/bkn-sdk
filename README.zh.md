# @openbkn/bkn-sdk

🌐 **官网：**[openbkn.ai](https://openbkn.ai)

BKN（Business Knowledge Network）平台的统一 TypeScript SDK + CLI。一套工具、两个入口：
可 import 的 SDK 与 `openbkn` 命令行——共享同一套领域逻辑。面向 BKN 平台的
统一命令行工具，运维面收进 `openbkn admin` 子命令。纯后端，无 Web UI。

> 状态：预发布。各域的读命令已实现并在真实平台上验证；部分写操作与 BKN Trace
> 引擎仍在进行中（见 `docs/exec-plans/tech-debt-tracker.md`）。

## 安装

```bash
npm install -g @openbkn/bkn-sdk   # CLI：openbkn
# 或作为库
npm install @openbkn/bkn-sdk
```

需要 Node ≥ 22.19.0。

## 版本配套

SDK 与同一版本号的平台配套使用。首次发送业务请求前，SDK 会读取平台的 health 接口，比较双方的基础版本，
忽略 RC 与 build 后缀：SDK `0.2.1` 可连接平台 `0.2.1`、`0.2.1-rc.2` 或 `0.2.1-<build>`，
不能连接 `0.2.0` 或 `0.2.2`。1.0 之前，不同 patch 版本不视为兼容，也不承诺更宽的兼容范围。

1. **查平台版本。** `openbkn platform info` 会显示平台版本，未登录、版本不匹配时也能用；
   也可以看 `GET /api/bkn-backend/v1/health` 返回的 `ServerVersion`。
2. **安装同一基础版本的 SDK。** 平台报 `0.2.1-<build>` 时：`npm install -g @openbkn/bkn-sdk@0.2.1`。
   每个平台正式版在 npm 上都有同版本号的 SDK。`latest` 标签是最新正式版，`rc` 是下一个版本的候选版，
   与同一基础版本的平台 RC 配套。
3. **重新登录。** 登录分两步：先认证，再检查平台版本。版本不匹配时登录失败，
   报 `Login was not saved`，不保存任何凭据。

从开发分支或改过的源码构建的平台，报的是它将要发布的版本，这个版本可能还没有对应的 SDK。
这种组合不在支持范围内：请使用同一源码版本的 SDK，或把平台升级到正式版。
已经验证过所需操作的，可以用 `--skip-version-check`（CLI）或 `BKN_SKIP_VERSION_CHECK=1`（CLI 和库）照常发送请求，
但没有任何兼容性保证；默认检查始终开启。不要通过修改平台上报的版本号来绕过检查。

## CLI

```bash
# 登录（附着 token；OAuth 流程待实现）
openbkn auth login https://你的平台 --token "$TOKEN"

# 知识网络
openbkn bkn list
openbkn bkn get <kn-id> --stats
openbkn bkn search <kn-id> "客户流失"
openbkn bkn object-type list <kn-id>

# 数据平台
openbkn resource list --type table
openbkn vega catalog list
openbkn vega index-capabilities --json   # 可用全文索引分析器与检查时间
openbkn model llm list

# 运维（嵌套）
openbkn admin org list
openbkn admin role list

# 任意端点的原始透传
openbkn call /api/bkn-backend/v1/knowledge-networks --timeout 90
# 每个非空行对应一条响应，按顺序处理。仅接受 /api/ 路径，可选 method 和字符串 data。失败后继续处理后续行，存在失败时退出码为 1。
echo '{"url":"/api/bkn-backend/v1/health"}' | openbkn call --batch

# 返回 MCP 工具结果及其已校验的 BKN Trace Receipt
openbkn --json context tool-call <kn-id> <tool-name> --args '{"k":"v"}' --receipt

# 全局参数：--base-url --token --user --json/--compact -k/--insecure
#           --conversation-id/--interaction-id（BKN Trace 关联，等价 env：BKN_CONVERSATION_ID/BKN_INTERACTION_ID）
#           --new-conversation（这条命令不沿用记住的 conversation）
openbkn --help        # 分组命令树
```

`managed-v2` 部署上，命令会接着上一条开的 conversation，跨命令的一件事因此落在同一个线程里。
`openbkn context conversation` 显示当前生效的是哪个、来自哪一层；`--forget` 丢掉它。
显式 `--token` / `BKN_TOKEN` 不参与（那里的身份是 token 本身，不是存下来的用户）——
这类脚本用 `BKN_CONVERSATION_ID` 把多条命令串起来。
既有脚本可以单独提供 `--interaction-id` / `BKN_INTERACTION_ID`。SDK 会走自动 lifecycle handshake；
一旦建立权威上下文，孤立 ID 不会再作为业务 header 透传，也不会在本地伪造对应的 Conversation ID；以返回的
Receipt 确认权威业务上下文。

`context tool-call --receipt` 必须带 `--json` 或 `--compact`，输出 `{ value, bkn_receipt }`（
`--compact` 即单行形式）。这是显式选择；默认命令输出和 SDK 的 `context.toolCall()` 仍只返回
业务值。Receipt 仅证明其已通过本次调用的字段校验，不是 bearer credential；需要授权证据时，
应在当前身份下运行 `openbkn trace receipts get <receipt-id>` 回读确认。
不要用 `value` 是否为 `null` 判断结果是否可用；应检查 `bkn_receipt.receipt_status`。`pending` 表示
业务值不可消费，应使用 `receipt_id` 回读，而不是重试业务工具。0.1.5 平台上 `completed` 回执只带
`receipt_status`、`evidence_durability`、`observed_evidence_refs`、`business_refs`（有 `partial_reasons` 时一并带上），
没有 `receipt_id`；需要回读完整记录时，用 `openbkn trace interactions operations <interaction-id>` 找到该次调用的
`receipt_id`，再执行 `openbkn trace receipts get`。`pending` 与终态重放回执仍带身份字段。

Token 按平台/用户存于 `~/.bkn/`（可用 `BKN_CONFIG_DIR` 覆盖）。

配置全文索引前，可用 `vega index-capabilities` 查询部署支持的分析器 ID。这是公开的
Vega 只读接口，不修改配置或触发构建。`openbkn bkn object-metric validate <kn-id> --body-file metric.json`
校验未保存的对象指标 V1 定义，输出
`{ valid, issues, output_shape }`；即使 HTTP 返回 200，只要 `valid` 为 `false`，CLI 退出码就是 1。
`object-metric list` 每次只返回一页；用 `--offset`、`--limit` 和响应中的 `total_count`
查找后续页的指标 ID。

### 在自己的智能体里用 Workshop 应用（企业版）

对 Claude Code、WorkBuddy 或 Codex 说一句话即可，本人在浏览器里登录：

```bash
npx -y "@openbkn/bkn-sdk@0.3.1-0 - 0.3.1" app connect https://你的平台   # 证书自签时加 -k
```

版本范围的意思是取 0.3.1；0.3.1 发布之前取它最新的候选版。两处都写平台的版本号。

它写一份技能和一个连接，都叫 `openbkn-my-work`，里面没有登录信息。从下一次对话起，问到应用管的
事情，就会找到对应的任务并显示卡片。`app list` 看接入了哪些，重新运行 `app connect` 即更新，
`app disconnect` 取走。只有本人能在卡片里确认，没有代为确认的命令。

### 对象指标开发

定义规范随 SDK 包公开发布，可离线读取，无需登录 Professional 平台。

```bash
openbkn bkn object-metric schema --json
openbkn bkn object-metric example atomic --json > metric.json
openbkn bkn object-metric capabilities --json
```

用实际对象类 ID、属性和已发布的指标依赖替换示例值，并从 capabilities 的
`registry_versions` 获取注册表版本。示例中的 `ontology_version: current`
与平台项目生成的指标一致。校验、预览、试算、创建草稿、保存校验及发布步骤见
[对象指标定义指南](schemas/object-metrics-v1/README.md)。TypeScript SDK 导出
`ObjectMetricDefinitionV1`、`getObjectMetricAuthoringSchema` 和
`getObjectMetricExample`，结构校验与平台语义、权限校验均需要执行。

## SDK

```ts
import { createClient } from "@openbkn/bkn-sdk";

const bkn = createClient({ baseUrl: "https://你的平台", token: process.env.BKN_TOKEN });

const networks = await bkn.kn.list({ limit: 10 });
const task = await bkn.vega.build({ resource_id: "r-1", mode: "batch" }, { wait: true });
const raw = await bkn.call("/api/...", { method: "GET" });
```

`bkn.kn.objectMetricValidate(knId, definition)` 返回已导出的
`ObjectMetricValidationResult`（`{ valid, issues, output_shape }`）。校验未通过仍是
正常返回的结果；HTTP 错误或不符合契约的响应会抛错。
对象类没有数据属性时，读取结果可省略 `data_properties`；
SDK 保留缺省，本地校验与 push 完整性检查也支持该情况。

import 本包无副作用；`createClient` 显式解析配置。

### 在浏览器中使用

`@openbkn/bkn-sdk/browser` 是同一个客户端的网页版：单个自包含的 ES 模块，不含 Node 内置模块和 `undici`。网页没有本地登录信息，也没有环境变量，由调用方提供平台地址和身份：

```ts
import { createClient } from "@openbkn/bkn-sdk/browser";

// baseUrl 默认取页面自己的源；token 可以是字符串，也可以是同步返回
// 当前令牌的函数，每次请求时读取，会话续期或换用户时不用额外处理。
const bkn = createClient({ token: () => session.accessToken });
const networks = await bkn.kn.list({ limit: 10 });

// 不能接触令牌的页面（例如隔离框架中的组件）传入转发请求的 fetch，不传 token，
// 由持有会话的一方带上身份。
const framed = createClient({ baseUrl, fetch: forwardToHost });
```

平台不开放跨域访问，所以页面要和平台同域；部署在其他域名下的网页应用经自己的后端访问平台。版本检查与 Node 中相同。读写本地文件的方法（`kn.pull`、`skills.download` 等）在浏览器中调用会报错。没有 `insecure` 选项，证书校验由浏览器负责。

### 平台版本号与产品版本

`openbkn platform info`（以及 `bkn.platform.info()`）说明当前连的是哪个平台：版本、是否与本 SDK 匹配、产品版本（edition，即社区版、专业版或企业版）、授权状态和能力清单。它不受版本预检拦截，所以平台版本不匹配时也能用；读不到的部分（令牌被拒、旧平台、health 不可达）返回 `undefined` 并附 `versionError` / `editionError` 原因，不会抛错。CLI 命令未登录也能运行，此时产品版本显示为未知；`createClient` 仍要求令牌。

```ts
const info = await bkn.platform.info();
info.platformVersion; info.compatible;          // 来自 GET /api/bkn-backend/v1/health
info.edition; info.licensed; info.capabilities; // 来自 GET /api/safe/v1/capabilities
```

只依据 `edition` 与 `capabilities` 做判断；`features` 是授权文件的原始清单，仅供显示。

### 模型调用

`chat` 和 `chatStream` 均支持模型名称或数字注册 ID。原有调用方式继续有效，
最后一个可选参数可配置生成参数和请求控制。

```typescript
import { createClient, type ChatOptions } from "@openbkn/bkn-sdk";

const bkn = createClient();
const options: ChatOptions = { temperature: 0, maxTokens: 128, timeoutMs: 60_000 };
const messages = [{ role: "user", content: "简短打个招呼。" }];
const reply = await bkn.models.llm.chat("模型名称或ID", messages, options);
const text = await bkn.models.llm.chatStream("模型名称或ID", messages,
  (delta) => process.stdout.write(delta), {
    ...options,
    onChunk: (chunk) => { /* 在这里接收工具调用增量和用量等结构化事件 */ },
  });
```

参数使用 camelCase，还支持 `topP`、`topK`、`maxCompletionTokens`、
`presencePenalty`、`frequencyPenalty`、`responseFormat`、`tools`、`toolChoice`、
`stop`、`cache` 和 `system`。消息支持结构化或 null 内容，以及 OpenAI 的
`tool_calls` / `tool_call_id` 字段，并保留 `name`、`refusal`、`reasoning_content`
等返回消息的扩展字段。角色支持后端的 user/assistant/system/tool。
SDK 不会自动执行模型返回的工具调用。
`signal` 用于取消请求，推理超时默认 30 秒。空 data 保活事件会被忽略；流式错误、畸形事件或在 `[DONE]`
前中断都会让 Promise 失败；此前已输出的文本仅为部分结果。
`ModelStreamError.code` 保留服务返回的错误码，`onChunk` 提供完整结构化事件，
原有返回值仍为拼接后的文本。

CLI 使用 `--options '{"temperature":0,"maxTokens":128,"timeoutMs":60000}'`
或 `--options-file <path>` 传入相同参数，`--stream` 输出文本流。

模型 list/get 及小模型默认值读取会把 `adapter_code` 和凭据字段替换为
`<redacted>`，保护 SDK 和 CLI 输出。这些元数据不是可直接复用的编辑请求体，
修改配置时应显式提供凭据；通用 `call` 仍为原始接口透传。

### 服务端账号登录

Node.js 服务如果需要自行建立账号会话，而不是复用此前 CLI 登录的会话，可使用异步的
`createAuthenticatedClient`。SDK 仅在内存中保存 OAuth 会话并自动刷新，不会将账号密码或
token 写入 `~/.bkn/`；只有应用明确需要把刷新后的凭证保存到自己的密钥管理系统时，才配置
`onTokenRefresh`。

```ts
import { createAuthenticatedClient } from "@openbkn/bkn-sdk";

const bkn = await createAuthenticatedClient({
  baseUrl: process.env.BKN_BASE_URL!,
  auth: {
    username: process.env.BKN_USERNAME!,
    password: process.env.BKN_PASSWORD!,
  },
});

const networks = await bkn.kn.list({ limit: 10 });
```

首次向某个平台发送业务请求前，SDK 会检查平台的基础版本是否与自己一致；不一致时停止请求，
错误信息里给出两边的版本和应安装的 SDK。详见[版本配套](#版本配套)。

Vega 和本体查询等动态数据响应中，超出 JavaScript 安全整数范围的值可能是原生 `bigint`。
序列化这类结果时，请使用导出的 `stringifyBigIntJSON()`，不要使用原生
`JSON.stringify()`。

## 开发

```bash
npm install
npm run lint     # biome + tsc --noEmit
npm test         # vitest（单测）
npm run build    # tsup → dist/（库 + openbkn bin）
```

## 帮助系统

每个命令、子命令、孙命令都带分组 `--help`，列出各自的参数与位置参数，
整棵命令树可端到端发现。`openbkn help all` 输出全深度的逐动作签名清单。

## Agent 技能

`skills/openbkn/` 是一个 Agent 技能（面向 Claude Code / [skills.sh](https://skills.sh)
生态），让 AI 用自然语言驱动 `openbkn` CLI。它包含一份 `SKILL.md`（触发意图、
`allowed-tools: Bash(openbkn *)`、命令组地图、示例与注意事项），`references/` 下
按领域划分的速查表（auth、appkey、notification、app、bkn、model、vega、resource、context、mcp、
skill、toolbox、function、osdk、trace、admin、call），以及两篇操作指南
（建知识网络、排障）。

第二个技能 `skills/create-bkn/` 引导 AI **编写** BKN 定义目录（`network.bkn` +
按类型分目录的 `value_types/` / `object_types/` / `relation_types/` /
`action_types/` / `concept_groups/` 文件，默认遵循 BKN 3.0 规范，也可写 2.x），`references/` 下附格式规范、模板和
完整示例。它与 `openbkn` 技能配合：产出的目录再由 `openbkn bkn validate` / `push`
校验和导入。

第三个技能 `skills/create-skill/` 引导 AI 为执行工厂**编写 Skill 包**——一份
`SKILL.md`，声明它用到某个知识网络的哪些指标、函数、行动和 MCP 工具，以及 Agent
该如何调用——并用 `bkn-osdk` 编写沙箱函数、注册成工具。`assets/` 与 `references/`
下有模板和一个端到端验证过的示例。

这些技能都不在 npm 包里，需要单独安装：

```bash
# 全局安装技能，然后用自然语言提问：
npx skills add openbkn-ai/bkn-sdk@openbkn -g -y        # 操作平台
npx skills add openbkn-ai/bkn-sdk@create-bkn -g -y     # 编写 .bkn 文件
npx skills add openbkn-ai/bkn-sdk@create-skill -g -y   # 编写 Skill 包 / 函数工具

#   "列出所有知识网络"
#   "从 Vega catalog vcat-1 建一个名为 customers 的知识网络并构建索引"
#   "帮我建一个描述订单域的 BKN 知识网络文件"
```

`openbkn` 技能假定已安装 `openbkn` CLI（`npm i -g @openbkn/bkn-sdk`）并已登录
（`openbkn auth login`）。确切参数始终以实时 `openbkn <group> <sub> --help` 为准。

## 许可证

BKN SDK 是 OpenBKN 项目的一部分，采用 **Apache License, Version 2.0**。
见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

## 质量评测（专业版及以上）

`client.evals.forNetwork(knId).request(operation, input, options)` 提供当前质量评测
管理接口，操作名见导出的 `EVAL_OPERATIONS`，覆盖用例、测试集、规则配置与应用、
日/周/月运行计划、结果及对比。动态业务响应为 `unknown`，由调用方按需校验。

`client.evals.participant` 提供 `listSuites`、`startRun`、`nextCase`、`submitResult`、
`getProgress` 五个外部参评调用；参评端不读取管理定义或标准答案，也不自行判分。
外部参评使用独立的 Eval MCP 入口 `/api/bkn-backend/v1/eval/mcp/`，业务工具仍通过知识网络 MCP 调用。
这与 Trace 的 `evalSetBuild` 样本整理功能相互独立。完整流程见
[Eval 接入说明](docs/product-specs/eval.md)。


## 知识网络版本、事件与文档（专业版及以上）

`bkn.kn.versions(knId)` 读取版本状态、发布或重置草稿。`bkn.kn.draft(knId)` 提供显式草稿写入，更新和删除需携带定义修订号。
列表和详情可用 `knVersion` 读取草稿或历史版本，事件与规则检查通过 `bkn.kn.events(knId)` 访问。
`bkn.kn.businessRules(knId)` 和 `bkn.kn.businessTerms(knId)` 创建和维护随知识网络交给 Agent 的业务规则与术语表。
`bkn.kn.drafting(knId)` 让模型起草规则、术语、指标和处理输入，只返回建议，不保存。
专业版及以上可用 `bkn.project.list()` 查看项目，用
`bkn.project.create({ name })` 创建项目，用
`bkn.project.forProject(projectId)` 读取和管理已有项目。该入口覆盖来源配置、构建进度、
文件抽取、候选草稿、本轮验证、发布和助手历史。指定数据源范围构建使用
`startScopedWorkflow`，标准构建使用 `startWorkflow`。任务进度通过
`listTasks`、`getTaskProgress` 和 `getTask` 查询，问题处理和重试由调用方显式发起。
项目助手的流式执行使用 `startAssistantExecution`，操作方案由
`prepareAssistantPlan` 生成并通过 `executeAssistantPlan` 确认执行。
验证与发布使用当前项目的
`round` 和 `draft_revision`。调用 `publish` 前先读取 `getDelivery()`，核对发布
资格和验证提示，再提交版本说明。发布结果待定时，先查看交付状态，再调用
`retryPublication` 重试已记录的请求。

文件构建可用 `openbkn project create <name>` 新建项目，通过
`openbkn project configure <project-id> --body-file config.json` 提交完整配置。
配置会替换原有来源和需求。文件列表放在 `config.files` 中，每项包含名称、
知识库 ID、文件 ID 和内容版本。用 `openbkn project get <project-id> --json`
读取当前轮次、草稿修订和文件列表。构建选择文件示例如下。

```json
{"round":1,"draft_revision":0,"file_refs":[{"base_id":5,"file_id":12,"content_version_id":"37"}]}
```

`openbkn project build <project-id> --body-file selection.json` 只构建选中的文件版本。
只抽取概念时使用 `extract`。通过 `progress`、`tasks`、`issues` 查询进度和问题，
再用 `draft`、`records`、`links` 核对草稿。按最新轮次和修订执行 `validate`，
用 `delivery` 查看结果。完整命令见 `openbkn project --help`。

在支持原文读取的服务上，使用 `openbkn project file-text <project-id> --body-file file.json`
读取一份固定版本的文件，可用 `block_ids` 指定原文段落。继续读取时沿用相同范围，
将返回的 `next_offset` 作为 `offset`。文件处理中用 `workflow` 返回的执行 ID
调用 `stop`，重试时用 `tasks` 返回的任务 ID 调用 `retry`。

`bkn.project.modelExtractions(projectId)` 已标记为旧版方法，适用于 v0.2.x 服务。
新版项目接入使用 `extractFileConcepts`、`buildFileModel` 和 `buildFileInstances`，
并传入文件的固定内容版本。概念抽取返回已受理的构建流程，完成后读取概念和任务状态。
文件用途由 `changeFilePurposes` 接收明确确认的用途及当前项目更新时间。
`bkn.knowledgeBase` 可列出知识库、文档、连接及来源。

**0.3.0 预发布版迁移说明。** 已使用早期 0.3.0 开发构建的调用方需处理
`extractFileConcepts` 返回的工作流，使用 `changeFilePurposes` 替代已退役的
`suggestFilePurposes`，选择抽取工作流时将 `file_extraction` 设置为
`"concepts"` 或 `"instances"`。以上项目构建方法均在 0.2.2 正式版发布后引入。

企业版及以上可通过 `bkn.workshop.listNetworkAnalyses(knId, { kind: ["graph"] })`
列出图谱探索画布，并通过 `getAnalysis`、`createAnalysis`、`updateAnalysis`、
`copyAnalysis` 等接口进行管理。更新画布时传入已读取的修订号，并根据需要显式保留
不可见节点和聚合组。

创建知识网络时可设置 `mcpIgnoreLocalIndex: true`，使 MCP 的精确实例查询回源。
CLI 入口为 `openbkn bkn create <name> --mcp-ignore-local-index true`。
