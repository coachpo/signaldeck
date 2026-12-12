import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const context = vm.createContext({});
vm.runInContext(await readFile(new URL('../web/authoring.js', import.meta.url), 'utf8'), context);
const original = '<!-- input: company | 公司名称 | required -->\n# {{inputs.company}}\nUser source: `{{inputs.keep}}`\n```js\nconst value = "{{inputs.example}}";\n```\n';
context.original = original;
assert.equal(vm.runInContext('new FormatDocument(original).serialize(new FormatDocument(original).visible)', context), original);
const edited = vm.runInContext('(() => { const doc = new FormatDocument(original); return doc.serialize(doc.visible + "追加正文"); })()', context);
assert.equal(edited, original + '追加正文');
assert.match(vm.runInContext('new FormatDocument(original).visible', context), /`\{\{inputs.keep\}\}`/);
const field = vm.runInContext('(() => { const doc = new FormatDocument("# 摘要\\n"); return doc.serialize(doc.visible + doc.addField("本周进展", true)); })()', context);
assert.match(field, /<!-- input: field_1 \| 本周进展 \| required -->/);
assert.match(field, /\{\{inputs.field_1\}\}/);
const FormatDocument = vm.runInContext('FormatDocument', context);
const reportLabels = vm.runInContext('reportLabels', context);
reportLabels.set('latest notes', 'latest notes');
const fixedAndDynamic = '{{reports.latest notes.content}} + {{reports.latest.content}}';
const refs = new FormatDocument(fixedAndDynamic);
assert.equal(refs.visible, '⟦《latest notes》正文⟧ + ⟦最新报告正文⟧');
assert.equal(refs.serialize(refs.visible + '!'), fixedAndDynamic + '!');
const stored = '<!-- input: note | 提醒 | optional -->\n{{ reports.first.content }} + {{reports.second.name}}\n';
const draft = new FormatDocument(stored);
const unchanged = new FormatDocument(stored);
const typed = draft.visible + '⟦《甲》正文⟧ `' + draft.visible.trim() + '`';
reportLabels.set('first', '甲');
reportLabels.set('second', '乙');
const revised = draft.resolveReportLabels(typed, 0, typed.length);
const initial = unchanged.resolveReportLabels(unchanged.visible, 0, 0);
assert.equal(unchanged.serialize(initial.value), stored);
assert.match(revised.value, /^⟦《甲》正文 2⟧ \+ ⟦《乙》名称⟧/);
assert.equal(draft.serialize(revised.value), stored + '⟦《甲》正文⟧ `⟦指定报告正文⟧ + ⟦指定报告名称⟧`');
const unconfirmed = '暂时未能确认操作结果。草稿已保留，请先查看列表确认是否已保存，再决定是否重试。';
for (const [status, code, operation, message] of [
  [503, 'private failure', 'save', unconfirmed],
  [0, '', 'save', unconfirmed],
  [400, 'duplicate_template_name', 'save', '已有同名格式，请换一个名称后保存。'],
  [400, 'private rejection', 'save', '未能保存，草稿已保留。请检查内容后重试。'],
  [502, '', 'read', '报告工作区暂时无法读取。请稍后重试。'],
  [413, '', 'upload', '文件过大，请缩小文件后重新上传。'],
  [503, '', 'delete', '暂时未能确认是否已删除。请先查看列表确认，再决定是否重试。'],
]) assert.equal(vm.runInContext(`financeError(${status}, ${JSON.stringify(code)}, ${JSON.stringify(operation)})`, context), message);
console.log('Readable format editing preserves original text and code; failures name their outcome.');
