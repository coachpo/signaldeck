# 整理笔记

一次最多使用 20 条字面匹配，默认排除已整理的派生笔记。正文留空时仍按标题整理，不以命中代替相关性。

只有带依据的明确更正才算修订，其他冲突保持未决；只用原文中的日期，不按笔记 ID 或检索顺序断定先后。

关闭整理仍保存有检索来源的派生笔记；仅归档请选“保存原文”。

## 复用检索结果

需要复用只读笔记检索时，在 `find_notes` Agent 下设置：

```yaml
toolCache:
  example/notes/search:
    ttlSeconds: 60
    scope: resource
    key: release_input_resources
```

以上示例可能返回 60 秒内的旧检索结果。
