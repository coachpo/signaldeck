# Notes 来源与检索合同

`example/notes/create` 的闭合输入可选 `sourceKind: original|derived` 和 `sourceNoteIds`；省略类别记为 `unclassified`，不按标题或正文推断。来源 ID 为不重复、最多 50 个、每个 1–200 字符的字符串，只有 derived 可带非空引用。插件在当前 `notes-workspace` 授权 collection 内核实每个 ID 都指向已存在的不可变笔记，缺失或跨集合引用使整次写入被拒绝；这种确认只表示引用在授权集合中权威存在，不表示模型读过或核实了来源内容。笔记、来源旁表与操作回执同一事务提交，失败不留下部分写入；存储见[数据模型](../data-model.md#插件业务数据)。

笔记输出包含 `sourceKind: original|derived|unclassified` 和 `sourceNoteIds`。search 的可选 `includeDerived` 省略时为 true；显式 false 只排除 derived，保留 original 和 unclassified 笔记。search 的顶层 `sourceNoteIds` 恰好对应本次返回的笔记，工作流可把这些已确认引用显式映射给派生笔记，不让模型编造 ID。
