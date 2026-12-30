# eval — 知识网络评测（专业版）

用规则生成用例，组成 Suite，再运行，检查知识网络的质量。需要专业版及以上，且以真人用户登录。

这里的“规则”是评测检查规则，不是交给 Agent 的业务规则。

| 用途 | 命令 |
|------|------|
| 是否可用 | `eval capabilities <kn>` |
| 读规则库 | `eval rules <kn>` |
| 改规则库 | `eval update-rules <kn> --body-file rule-library.json` |
| 试一条规则的适用条件 | `eval match-rule <kn> --body '{"kind":"objectType","applicability":{"all":[]}}'` |
| 可评测的资源 | `eval resources <kn> [--kind k] [--q s] [--limit n] [--offset n]` |
| 由规则生成用例 | `eval preview-rules <kn> --body-file f` → `eval save-rules <kn> --body-file f` |
| 组成 Suite | `eval create-suite <kn> --body-file f` |
| 运行 | `eval preview-run <kn> --body-file f` → `eval start-run <kn> --body-file f` |
| 看结果 | `eval list-runs <kn>`、`eval get-run <kn> <run-id>`、`eval run-cases <kn> <run-id> [--cursor c]` |

## 改规则库

`update-rules` 改规则定义；`save-rules` 只用规则生成用例，不改规则。

1. `openbkn --json eval rules <kn>` 读出规则库。
2. 修改 `rules` 数组，与读到的 `revision`、`checksum` 一起写进文件。
3. `openbkn --json eval update-rules <kn> --body-file <文件>`。

- 提交的数组整份替换已保存的规则。内置规则必须全部保留，排在最前且顺序不变，只能改 `enabled` 和 `preset`。
- 自定义规则排在后面，漏写即删除。必填：`id`（以 `custom-` 开头）、`origin: "custom"`、`generationMode: "manual"`、`kind`、`preset`（`required` 或 `standard`）、`title`、`group`、`description`、`appliesWhen`、`evidence`、`check`。
- 409 `EVAL_TEMPLATE_CONFLICT` 表示读取之后规则库被改过：重新读取再改。
- 需要知识网络的授权（`authorize`）权限。

完整字段运行 `openbkn eval <子命令> --help`。
