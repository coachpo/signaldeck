# Notes 来源与检索合同

[Notes 写入声明](../../plugins/notes/notes_plugin/main.py)省略来源类别时记为 `unclassified`，不得从内容反推。只有 `derived` 可带非空引用；插件验证每项来源均是授权集合内已存在的不可变笔记，缺失或跨集合时整次拒绝。引用存在不代表模型读过或核实了其内容。来源、笔记和操作回执的事务边界见[数据模型](../data-model.md#插件业务数据)。

MCP 检索默认包含整理结果，`includeDerived=false` 仍保留原始与未分类笔记。顶层 `sourceNoteIds` 精确标识本次返回的笔记，工作流应将其映射到派生笔记的来源，不让模型编造 ID。
