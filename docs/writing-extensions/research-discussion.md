# Finance 研究争议合同

`research_report_compile` 的输入可省略 `discussion`。传入时把各阶段原始记录编入同一规范正文；省略时报告不含争议章节，也不产生相应缺口。普通 `reports_create` 不受影响。

`discussion` 是闭合对象，包含以下可省略阶段。阶段对象内对应集合也可省略：阶段不存在或为 `{}` 都表示未提供该阶段，产生资料缺口；有集合则按实际记录校验，不能用空集合冒充失败阶段。空论点集合单独说明未提供论点。

| 阶段 | 集合与上限 | 条目字段 |
| --- | --- | --- |
| `bullCase`、`bearCase` | `arguments`，每方最多 3 条 | `argumentId`、`statement`、`evidenceIds` |
| `bullResponse`、`bearResponse` | `responses`，每方最多 3 条 | `argumentId`、`disposition`、`rationale`、`evidenceIds` |
| `riskReview` | `assessments`，最多 6 条 | `argumentId`、`assessment`、`rationale`、`evidenceIds` |
| `adjudication` | `decisions`，最多 6 条 | `argumentId`、`disposition`、`rationale`、`evidenceIds` |

条目字段均必填。论点编号长度 1–80，论点及理由长度 1–1000，每条最多引用 10 个证据编号，编号长度 1–160。证据数组可以为空；提供的引用必须属于本次截止、证券及派生依赖检查后可用的证据集合。线上合同不接受显式 null、未知字段或超出数量/长度上限的结构。

回应的 `disposition` 为 `accepted`、`partially_accepted`、`rejected` 或 `unresolved`，且必须逐项回应对方原始论点。风险 `assessment` 为 `supported`、`weakened` 或 `unresolved`；裁决 `disposition` 为 `retained`、`revised`、`withdrawn` 或 `unresolved`。风险与裁决分别覆盖全部原始论点。编号重复、未知/错误方目标、遗漏处置及不可用证据进入业务可读的 `dataGaps`，不会删除原始记录；合法的明确未决本身不是结构错误。

各阶段由调用方分别提交原始输出，不能由裁决模型重新编造完整过程。编译器保证记录完整性与引用资格，不判断论证是否有说服力，也不验证预测方向。所有定性内容标为未核实；含数字或阈值的定性文字触发缺口检测，数值论断必须走 `claims/thresholds` 的校验路径。争议章节写入报告的 `content`，保存、读取、下载和监测报告绑定都使用同一正文。
