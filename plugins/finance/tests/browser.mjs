import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(path.join(root, 'frontend/package.json'));
const { chromium } = require('@playwright/test');
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
const base = process.env.FINANCE_TEST_URL;
const artifactDir = path.join(root, 'output/playwright/finance-ux');
async function holdMutation(method, pattern, reply) {
  let release;
  let observed;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { observed = resolve; });
  let intercepted;
  const handler = route => {
    if (route.request().method() !== method) return route.continue();
    intercepted = (async () => {
      const delivery = reply ?? { response: await route.fetch() };
      observed();
      await gate;
      await route.fulfill(delivery);
    })();
    return intercepted;
  };
  await page.route(pattern, handler);
  return { started, release, dispose: async () => {
    await intercepted;
    await page.unroute(pattern, handler);
  } };
}
async function assertMutationLocked() {
  for (const selector of ['#mode', '[data-tab="reports"]', '[data-tab="templates"]', '#new', '#name', '#content', '#delete', '#upload', '#file'])
    assert.equal(await page.locator(selector).isDisabled(), true, selector + ' must retain the active operation and draft');
  assert.match(await page.locator('#message').innerText(), /正在处理/);
}
async function assertRefreshKeepsWork(selector, value) {
  const pendingDialog = page.waitForEvent('dialog', { timeout: 5000 });
  const reload = page.reload({ timeout: 1000 }).catch(error => error);
  const dialog = await pendingDialog;
  assert.equal(dialog.type(), 'beforeunload');
  await dialog.dismiss();
  await reload;
  assert.equal(await page.locator(selector).inputValue(), value);
}

async function checkTrialInputsAcrossModes(formats, canLeave) {
  const saved = await page.request.post(base + 'api/templates', { data: {
    name: '跨模式试填', content: '<!-- input: field_1 | 证券代码 | required -->\n{{inputs.field_1}}',
  } });
  assert.equal(saved.status(), 201);
  const open = async () => {
    await formats.click();
    await page.getByRole('button', { name: /跨模式试填/ }).click();
  };
  const generate = async () => {
    await page.getByRole('button', { name: '预览报告', exact: true }).click();
    await page.getByRole('button', { name: '生成报告', exact: true }).click();
    await page.getByText('报告已生成并保存。', { exact: true }).waitFor();
    return page.locator('#report-body').innerText();
  };
  const mode = page.getByRole('switch', { name: '专家模式' });
  const ticker = page.getByLabel('证券代码（必填）', { exact: true });
  const department = page.getByLabel('研究部门（必填）', { exact: true });
  await open();
  await page.getByRole('button', { name: '移除填写项', exact: true }).click();
  await page.getByLabel('新填写项的名称', { exact: true }).fill('研究部门');
  await page.getByRole('button', { name: '添加到正文', exact: true }).click();
  await department.fill('独立研究组');
  await mode.click();
  const oldInput = await ticker.inputValue();
  await ticker.fill('EXAMPLE');
  assert.equal(await generate(), 'EXAMPLE');
  await mode.click();
  await open();
  const restored = await department.inputValue();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已保存。', { exact: true }).waitFor();
  assert.deepEqual({ oldInput, restored, canLeave: await canLeave() },
    { oldInput: '', restored: '独立研究组', canLeave: false },
    'generating the saved format must neither reuse nor acknowledge a replacement field in its draft');
  assert.equal(await generate(), '独立研究组');
  assert.equal(await canLeave(), true);
}

async function checkSpecificReports(formats) {
  const reserved = ['latest', 'latest("EXAMPLE")', '季度.摘要', '旧}}档案', '换\n行'];
  for (const name of [...reserved, 'latest notes', '最新的另一份']) {
    const saved = await page.request.post(base + 'api/reports', { data: { name, content: '正文：' + name } });
    assert.equal(saved.status(), 201);
    assert.equal((await saved.json()).name, name);
  }
  await formats.click();
  await page.getByRole('button', { name: '新建格式', exact: true }).click();
  const kind = page.getByLabel('选择内容', { exact: true });
  const add = page.getByRole('button', { name: '加入正文', exact: true });
  await kind.selectOption({ label: '指定报告' });
  const choices = page.getByLabel('选择报告', { exact: true });
  await choices.selectOption({ label: 'latest notes' });
  const names = await choices.locator('option:enabled').evaluateAll(options => options.map(o => o.value));
  assert.deepEqual(reserved.filter(name => names.includes(name)), [], 'only names that compile as exact references can be inserted');
  await add.click();
  assert.equal(await page.locator('#content').inputValue(), '⟦《latest notes》正文⟧');
  await kind.selectOption({ label: '最新报告' });
  await add.click();
  await page.getByRole('button', { name: '预览草稿', exact: true }).click();
  await page.getByText('预览已更新，请核对正文。', { exact: true }).waitFor();
  assert.equal(await page.locator('#preview').innerText(), '正文：latest notes正文：最新的另一份');
  await page.getByLabel('名称', { exact: true }).fill('指定与最新');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已保存。', { exact: true }).waitFor();
}

await mkdir(artifactDir, { recursive: true });
try {
  await page.goto(base);
  await page.getByRole('button', {name:'切换外观'}).click();
  await page.getByRole('menuitem', {name:'深色',exact:true}).click();
  await page.reload();
  assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),true);
  await page.screenshot({path:path.join(artifactDir,'dark-workspace.png'),fullPage:true});
  await page.getByRole('button', {name:'切换外观'}).click();
  await page.getByRole('menuitem', {name:'浅色',exact:true}).click();
  await page.waitForFunction(()=>!document.documentElement.classList.contains('dark'));
  await page.getByRole('button', { name: /任务生成结果/ }).click();
  assert.equal(await page.getByRole('heading', { name: '任务生成结果', exact: true }).count(), 1);
  assert.doesNotMatch(await page.locator('body').innerText(), /browser-private|createdBy|来源与技术证据/);
  await page.screenshot({ path: path.join(artifactDir, 'report-source.png'), fullPage: true });
  const formats = page.getByRole('button', { name: '使用已有格式', exact: true });
  const rejectList = route => route.fulfill({ status: 503, body: '' });
  await page.route('**/api/templates', rejectList);
  try {
    await formats.click();
    await page.getByText('报告工作区暂时无法读取。请稍后重试。', { exact: true }).waitFor();
    assert.equal(await page.locator('#list .entry').count(), 0, 'reports cannot be selected as formats after a failed tab switch');
    assert.equal(await page.locator('#next').isDisabled(), true);
    assert.equal(await page.locator('#reading').isVisible(), false);
  } finally { await page.unroute('**/api/templates', rejectList); }
  await page.getByRole('button', { name: '历史报告', exact: true }).click();
  await page.getByRole('button', { name: /任务生成结果/ }).waitFor();
  const pendingList = await holdMutation('GET', '**/api/templates');
  try {
    await formats.click();
    await pendingList.started;
    assert.equal(await page.locator('#list .entry').count(), 0, 'reports cannot be selected as formats while waiting');
    pendingList.release();
    await page.getByRole('button', { name: /研究格式/ }).waitFor();
  } finally { pendingList.release(); await pendingList.dispose(); }
  await page.getByRole('button', { name: /研究格式/ }).click();
  await page.getByRole('button', { name: '预览报告', exact: true }).click();
  assert.equal(await page.getByLabel('公司名称（必填）').evaluate(el => el.validity.valueMissing), true);
  assert.equal(await page.locator('#preview').isVisible(), false);
  await page.getByLabel('公司名称（必填）').fill('Example Company');
  await assertRefreshKeepsWork('#input-company', 'Example Company');
  await page.getByRole('button', { name: '预览报告', exact: true }).click();
  await page.getByRole('button', { name: '生成报告', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.getElementById('generate').disabled);
  assert.match(await page.locator('#preview').innerText(), /Example Company/);
  assert.doesNotMatch(await page.locator('#preview').innerText(), /Missing input/);
  await page.getByRole('switch', { name: '专家模式' }).click();
  assert.doesNotMatch(await page.getByRole('textbox', { name: '报告正文', exact: true }).inputValue(), /inputs\.|<!--/);
  assert.ok((await page.locator('#author').boundingBox()).y < (await page.locator('#using').boundingBox()).y);
  await page.getByRole('textbox', { name: '报告正文', exact: true }).fill('# ⟦公司名称⟧\n草稿 ⟦补充说明⟧');
  await page.getByRole('switch', { name: '专家模式' }).click();
  assert.equal(await page.getByLabel('公司名称（必填）').inputValue(), 'Example Company');
  await page.getByRole('switch', { name: '专家模式' }).click();
  assert.match(await page.getByRole('textbox', { name: '报告正文', exact: true }).inputValue(), /草稿/);
  const draftContent = await page.getByRole('textbox', { name: '报告正文', exact: true }).inputValue();
  await page.getByRole('textbox', { name: '报告正文', exact: true }).fill(draftContent + '\n{{unknown.field}}');
  await page.getByRole('button', { name: '预览草稿', exact: true }).click();
  await page.getByText('有一处引用无法使用。请从“引用已有内容”重新选择后预览。', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '生成报告', exact: true }).isDisabled(), true);
  await page.getByRole('textbox', { name: '报告正文', exact: true }).fill(draftContent);

  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.locator('main').evaluate(el=>el.parentElement.scrollTo(0,0));
    await page.screenshot({ path: path.join(artifactDir, `author-${width}.png`), fullPage: true });
  }
  const pendingSave = await holdMutation('PATCH', '**/api/templates/*');
  let expectedDraft = await page.locator('#content').inputValue();
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await pendingSave.started;
    // A slow successful response must never overwrite edits made after submission.
    if (!await page.locator('#content').isDisabled()) {
      expectedDraft += '\nChanged while saving';
      await page.locator('#content').fill(expectedDraft);
    }
    pendingSave.release();
    await page.getByText('已保存。', { exact: true }).waitFor();
    assert.equal(await page.locator('#content').inputValue(), expectedDraft, 'a save response must not discard newer draft content');
  } finally { pendingSave.release(); await pendingSave.dispose(); }
  // Exercise the same operation boundary with a mode/tab switch available nearby.
  const secondSave = await holdMutation('PATCH', '**/api/templates/*');
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await secondSave.started;
    await assertMutationLocked();
    secondSave.release();
    await page.getByText('已保存。', { exact: true }).waitFor();
  } finally { secondSave.release(); await secondSave.dispose(); }
  assert.equal(await page.locator('#mode').isDisabled(), false);
  const failSave = async route => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Controlled temporary failure' }) })
    : route.continue();
  await page.route('**/api/templates/*', failSave);
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByText('暂时未能确认操作结果。草稿已保留，请先查看列表确认是否已保存，再决定是否重试。', { exact: true }).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /Controlled temporary failure/);
    assert.equal(await page.locator('#mode').isDisabled(), false);
    assert.equal(await page.locator('#content').inputValue(), expectedDraft);
  } finally { await page.unroute('**/api/templates/*', failSave); }
  await page.getByRole('switch', { name: '专家模式' }).click();
  await page.getByRole('button', { name: '预览报告', exact: true }).click();
  await page.waitForFunction(() => !document.getElementById('generate').disabled);
  const expected = await page.locator('#preview').innerText();
  const pendingGeneration = await holdMutation('POST', '**/api/reports/compile/*');
  try {
    await page.getByRole('button', { name: '生成报告', exact: true }).click();
    await pendingGeneration.started;
    await assertMutationLocked();
    pendingGeneration.release();
    await page.getByText('报告已生成并保存。', { exact: true }).waitFor();
  } finally { pendingGeneration.release(); await pendingGeneration.dispose(); }

  assert.equal(await page.locator('#report-body').innerText(), expected);
  const deepLink = page.url();
  assert.match(deepLink, /\?report=/);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载 Markdown', exact: true }).click();
  const download = await downloadPromise;
  assert.match(await readFile(await download.path(), 'utf8'), /Example Company/);
  const reportId = await page.evaluate(() => selected.id);
  const slug = new URL(deepLink).searchParams.get('report');
  const originalMarkdown = await readFile(await download.path(), 'utf8');
  for (const clearSelection of [false, true]) {
    if (clearSelection) await page.goto(deepLink);
    const pending = await holdMutation('GET', '**/api/reports/' + slug + '/download');
    try {
      await page.getByRole('button', { name: '下载 Markdown', exact: true }).click();
      await pending.started;
      if (clearSelection) {
        await formats.click();
        await page.getByRole('button', { name: /研究格式/ }).waitFor();
      } else {
        await page.getByRole('button', { name: /Report 18/ }).click();
        assert.equal(await page.locator('#report-body').innerText(), 'Historical evidence');
      }
      const received = page.waitForEvent('download');
      pending.release();
      const file = await received;
      assert.equal(file.suggestedFilename(), slug + '.md', 'a delayed download keeps the requested report name');
      assert.equal(await readFile(await file.path(), 'utf8'), originalMarkdown);
    } finally { pending.release(); await pending.dispose(); }
  }
  const pendingLink = await holdMutation('GET', '**/api/reports/by-id/' + reportId);
  try {
    await page.goto(base + '?reportId=' + reportId);
    await pendingLink.started;
    await formats.click();
    await page.getByRole('button', { name: /研究格式/ }).click();
    const finished = page.waitForResponse(response => response.url().endsWith('/api/reports/by-id/' + reportId));
    pendingLink.release();
    await (await finished).finished();
    await page.getByRole('switch', { name: '专家模式' }).click();
    assert.equal(await page.getByLabel('名称', { exact: true }).inputValue(), '研究格式');
    await page.getByRole('switch', { name: '专家模式' }).click();
  } finally { pendingLink.release(); await pendingLink.dispose(); }
  await page.goto(base + '?reportId=' + reportId);
  await page.locator('#reading').waitFor({state:'visible'});
  assert.equal(await page.locator('#report-body').innerText(), expected);
  await page.reload();
  await page.locator("#reading").waitFor({state:"visible"});
  assert.equal(await page.getByRole('switch', {name:'专家模式'}).isChecked(),false, 'ordinary preference must survive reload');
  assert.equal(await page.locator('#report-body').innerText(), expected);
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(artifactDir, `report-${width}.png`), fullPage: true });
  }
  await page.getByLabel('搜索全部报告或格式').fill('Report');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('#list .entry').length === 15);
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.getByText('第 2 页', { exact: true }).waitFor();
  assert.equal(await page.locator('#list .entry').count(), 4);
  await page.locator('#mode').click();
  await formats.click();
  await page.getByRole('button', { name: /研究格式/ }).waitFor();
  await page.getByRole('button', { name: '历史报告', exact: true }).click();
  await page.getByRole('button', { name: /Report 18/ }).click();
  await page.getByRole('button', { name: '编辑报告', exact: true }).click();
  await page.locator('#content').fill('Edited historical evidence');
  const pendingEdit = await holdMutation('PATCH', '**/api/reports/*');
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await pendingEdit.started;
    await page.evaluate(() => history.go(-2));
    await page.waitForURL(url => url.searchParams.get('tab') === 'templates');
    assert.equal(await page.locator('#author').isVisible(), true, 'back must wait for the pending report write');
    assert.equal(await page.locator('#name').inputValue(), 'Report 18');
    pendingEdit.release();
    await page.getByRole('button', { name: /研究格式/ }).waitFor();
    await page.waitForFunction(() => !document.getElementById('workspace').disabled);
    assert.equal(await page.locator('#author').isVisible(), false, 'a report response cannot become a template editor');
    await page.getByRole('button', { name: /研究格式/ }).click();
    assert.equal(await page.locator('#name').inputValue(), '研究格式');
    await page.getByRole('button', { name: '历史报告', exact: true }).click();
    await page.getByRole('button', { name: /Report 18/ }).click();
    assert.equal(await page.locator('#report-body').innerText(), 'Edited historical evidence');
  } finally { pendingEdit.release(); await pendingEdit.dispose(); }
  await page.getByRole('button', { name: '编辑报告', exact: true }).click();
  await page.locator('#content').fill('Unsaved edit for Report 18');
  const reportList = /\/api\/reports\?/;
  const uncertainEdit = await holdMutation('PATCH', '**/api/reports/*', { status: 503, body: '' });
  const delayedReturn = await holdMutation('GET', reportList, { status: 503, body: '' });
  try {
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await uncertainEdit.started;
    await page.evaluate(() => history.back());
    await page.waitForURL(url => url.searchParams.get('tab') === 'reports');
    await assertMutationLocked();
    uncertainEdit.release();
    await delayedReturn.started;
    assert.equal(await page.locator('#author').isVisible(), false);
    assert.match(await page.locator('#message').innerText(), /未能确认操作结果.*先查看列表/, 'back must not swallow a lost write receipt');

    await page.route(reportList, route => route.fulfill({ status: 403, body: '' }), { times: 1 });
    await page.getByRole('button', { name: '查询', exact: true }).click();
    const denied = '当前无法访问报告工作区。请检查连接设置后重试。';
    await page.getByText(denied, { exact: true }).waitFor();
    const lateRead = page.waitForResponse(response => reportList.test(response.url()));
    delayedReturn.release();
    await (await lateRead).finished();
    assert.equal(await page.locator('#message').innerText(), denied, 'the late return cannot replace a newer query result');
  } finally {
    uncertainEdit.release(); delayedReturn.release();
    await uncertainEdit.dispose(); await delayedReturn.dispose();
  }
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByRole('button', { name: /Report 18/ }).click();
  await page.getByRole('button', { name: '编辑报告', exact: true }).click();
  assert.equal(await page.locator('#content').inputValue(), 'Unsaved edit for Report 18');
  await page.route(reportList, rejectList);
  try {
    await page.locator('#file').setInputFiles({
      name: 'separate-upload.md', mimeType: 'text/markdown', buffer: Buffer.from('Independent uploaded content'),
    });
    await page.locator('#message.error').waitFor();
    assert.equal(await page.locator('#author').isVisible(), false, 'a successful upload must retire the previous editor even when the list fails');
    assert.match(await page.locator('#message').innerText(), /报告已上传.*重新查询/);
    assert.equal(await page.locator('#report-body').innerText(), 'Independent uploaded content');
    const slug = new URL(page.url()).searchParams.get('report');
    const uploaded = await page.request.get(base + 'api/reports/' + encodeURIComponent(slug));
    assert.equal((await uploaded.json()).content, 'Independent uploaded content');
    assert.equal(await page.locator('#list .entry').count(), 0);
  } finally { await page.unroute(reportList, rejectList); }
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByRole('button', { name: /Report 18/ }).click();
  await page.getByRole('button', { name: '编辑报告', exact: true }).click();
  assert.equal(await page.locator('#content').inputValue(), 'Unsaved edit for Report 18');
  await page.locator('#content').fill('Edited historical evidence');
  // A file path, unlike an in-memory file, gets Chromium's own handling of choosing the same file again.
  const oversized = path.join(artifactDir, 'oversized.md');
  await writeFile(oversized, '# Oversized\n');
  const rejectUpload = route => route.fulfill({ status: 413, contentType: 'text/html', body: '<html><head><title>413 Request Entity Too Large</title></head></html>' });
  await page.route('**/api/reports/upload', rejectUpload);
  try {
    for (const attempt of ['first', 'same file again']) {
      const sent = page.waitForRequest(request => request.url().endsWith('/api/reports/upload')).catch(() => assert.fail(attempt + ' choice must upload'));
      await page.locator('#file').setInputFiles(oversized);
      await sent;
      await page.getByText('文件过大，请缩小文件后重新上传。', { exact: true }).waitFor();
    }
  } finally { await page.unroute('**/api/reports/upload', rejectUpload); }
  const pendingUpload = await holdMutation('POST', '**/api/reports/upload');
  try {
    await page.locator('#file').setInputFiles({ name: '苹果公司季度研究.md', mimeType: 'text/markdown', buffer: Buffer.from('# Uploaded after waiting\n\n- First item\n- **Bold item**\n\n| Name | Value |\n| --- | --- |\n| Example | 42 |\n\n```js\nconst result = 42;\n```') });
    await pendingUpload.started;
    await assertMutationLocked();
    pendingUpload.release();
    await page.getByText('报告已上传。', { exact: true }).waitFor();
    assert.equal(await page.locator('#report-title').innerText(), '苹果公司季度研究');
    assert.match(await page.locator('#report-body').innerText(), /Uploaded after waiting/);
  } finally { pendingUpload.release(); await pendingUpload.dispose(); }
  await page.locator('#report-body ul li').first().waitFor();
  assert.equal(await page.locator('#report-body ul li').count(), 2);
  assert.equal(await page.locator('#report-body strong').innerText(), 'Bold item');
  assert.equal(await page.locator('#report-body table tbody td').last().innerText(), '42');
  assert.match(await page.locator('#report-body pre code').innerText(), /const result = 42;/);
  const loseDelete = route => route.request().method() === 'DELETE'
    ? route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' })
    : route.continue();
  await page.route('**/api/reports/*', loseDelete);
  try {
    await page.getByRole('button', { name: '删除报告', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
    await page.getByText('暂时未能确认是否已删除。请先查看列表确认，再决定是否重试。', { exact: true }).waitFor();
  } finally { await page.unroute('**/api/reports/*', loseDelete); }
  let deleteRequests=0;
  const countDelete=request=>{if(request.method()==='DELETE')deleteRequests++};
  page.on('request',countDelete);
  await page.getByRole('button', { name: '删除报告', exact: true }).click();
  await page.getByRole('alertdialog').waitFor();
  assert.equal(await page.locator('#workspace').isDisabled(), false, 'confirmation must precede mutation locking');
  await page.getByRole('alertdialog').getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('alertdialog').waitFor({state:'hidden'});
  assert.equal(deleteRequests,0,'cancelling confirmation must not write');
  assert.equal(await page.locator('#reading').isVisible(),true);
  const pendingDelete = await holdMutation('DELETE', '**/api/reports/*');
  try {
    await page.getByRole('button', { name: '删除报告', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
    await pendingDelete.started;
    await assertMutationLocked();
    pendingDelete.release();
    await page.getByText('已删除。', { exact: true }).waitFor();
  } finally { pendingDelete.release(); await pendingDelete.dispose(); }
  assert.equal(deleteRequests,1,'confirmed deletion must send exactly one request');
  assert.equal(new URL(page.url()).searchParams.has('report'), false);
  page.off('request',countDelete);
  assert.equal(await page.locator('#mode').isDisabled(), false);
  // Make a reusable format using only the visible business controls.
  await page.getByRole('button', { name: '使用已有格式', exact: true }).click();
  await page.getByRole('button', { name: '新建格式', exact: true }).click();
  await page.getByLabel('名称', { exact: true }).fill('研究格式');
  await page.getByRole('textbox', { name: '报告正文', exact: true }).fill('# 本周进展\n');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已有同名格式，请换一个名称后保存。', { exact: true }).waitFor();
  assert.equal(await page.locator('#content').inputValue(), '# 本周进展\n');
  assert.equal(await page.locator('#mode').isDisabled(), false);
  await page.getByLabel('名称', { exact: true }).fill('每周工作总结');
  assert.equal(await page.getByLabel('搜索全部报告或格式').inputValue(), '');
  await assertRefreshKeepsWork('#content', '# 本周进展\n');
  await page.getByLabel('新填写项的名称', { exact: true }).fill('本周完成的工作');
  await page.getByRole('button', { name: '添加到正文', exact: true }).click();
  assert.match(await page.locator('#content').inputValue(), /⟦本周完成的工作⟧/);
  assert.doesNotMatch(await page.locator('#content').inputValue(), /inputs\.|field_\d|<!--/);
  await page.getByLabel('选择内容', { exact: true }).selectOption({ label: '指定报告' });
  await page.getByLabel('选择报告', { exact: true }).selectOption({ label: 'Report 00' });
  await page.getByRole('button', { name: '加入正文', exact: true }).click();
  assert.match(await page.locator('#content').inputValue(), /《Report 00》正文/);
  await page.getByLabel('新填写项的名称', { exact: true }).fill('临时填写项');
  await page.getByRole('button', { name: '添加到正文', exact: true }).click();
  await page.locator('.field-control').nth(1).getByRole('button', { name: '移除填写项', exact: true }).click();
  assert.doesNotMatch(await page.locator('#content').inputValue(), /临时填写项/);
  await page.getByLabel('本周完成的工作（必填）').fill('完成体验走查');
  await page.getByRole('switch', { name: '专家模式' }).click();
  await page.getByRole('switch', { name: '专家模式' }).click();
  assert.equal(await page.getByLabel('本周完成的工作（必填）').inputValue(), '完成体验走查');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已保存。', { exact: true }).waitFor();
  const canLeave = () => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  assert.equal(await canLeave(), false, 'saving a format does not save its trial inputs as a report');
  const failPreview = route => route.fulfill({ status: 502, contentType: 'text/html', body: 'Bad gateway' });
  await page.route('**/api/templates/compile', failPreview);
  try {
    await page.getByRole('button', { name: '预览报告', exact: true }).click();
    await page.getByText('报告工作区暂时无法读取。请稍后重试。', { exact: true }).waitFor();
  } finally { await page.unroute('**/api/templates/compile', failPreview); }
  await page.getByRole('button', { name: '预览报告', exact: true }).click();
  await page.waitForFunction(() => !document.getElementById('generate').disabled);
  assert.match(await page.locator('#preview').innerText(), /完成体验走查/);
  await page.screenshot({ path: path.join(artifactDir, 'business-format.png'), fullPage: true });
  // A list query does not change the selected template or its preview input.
  const updatedPreview = await holdMutation('POST', '**/api/templates/compile', {
    status: 200, json: { compiled: '[Unknown report: Report 00]' },
  });
  try {
    await page.getByRole('button', { name: '预览报告', exact: true }).click();
    await updatedPreview.started;
    const disabledWhileChecking = await page.locator('#generate').isDisabled();
    const listRead = page.waitForResponse(response => response.url().endsWith('/api/templates'));
    await page.getByRole('button', { name: '查询', exact: true }).click();
    await listRead;
    const received = page.waitForResponse(response => response.url().endsWith('/api/templates/compile'));
    updatedPreview.release();
    await (await received).finished();
    assert.equal(disabledWhileChecking, true, 'the previous preview cannot authorize generation during a recheck');
    await page.locator('#diagnostics').filter({ hasText: '引用的报告已不可用' }).waitFor();
    assert.equal(await page.locator('#generate').isDisabled(), true);
    assert.doesNotMatch(await page.locator('#preview').innerText(), /完成体验走查/);
  } finally { updatedPreview.release(); await updatedPreview.dispose(); }
  await page.getByRole('button', { name: '预览报告', exact: true }).click();
  await page.waitForFunction(() => !document.getElementById('generate').disabled);
  assert.match(await page.locator('#preview').innerText(), /完成体验走查/);
  await page.getByRole('button', { name: '生成报告', exact: true }).click();
  await page.getByText('报告已生成并保存。', { exact: true }).waitFor();
  assert.match(await page.locator('#report-body').innerText(), /完成体验走查/);
  const firstReportClean = await canLeave();
  await formats.click();
  await page.getByRole('button', { name: '新建格式', exact: true }).click();
  await page.getByLabel('新填写项的名称', { exact: true }).fill('另一份格式的公司');
  await page.getByRole('button', { name: '添加到正文', exact: true }).click();
  const company = page.getByLabel('另一份格式的公司（必填）');
  assert.deepEqual({ firstReportClean, nextInput: await company.inputValue() },
    { firstReportClean: true, nextInput: '' }, 'a new format must not inherit the previous report input or its refresh warning');
  await company.fill('独立公司');
  await page.getByLabel('名称', { exact: true }).fill('研究格式');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已有同名格式，请换一个名称后保存。', { exact: true }).waitFor();
  assert.equal(await company.inputValue(), '独立公司');
  assert.equal(await canLeave(), false);
  await page.getByLabel('名称', { exact: true }).fill('独立公司跟踪');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已保存。', { exact: true }).waitFor();
  assert.equal(await company.inputValue(), '独立公司');
  assert.equal(await canLeave(), false);
  await page.getByRole('button', { name: '预览报告', exact: true }).click();
  await page.getByRole('button', { name: '生成报告', exact: true }).click();
  await page.getByText('报告已生成并保存。', { exact: true }).waitFor();
  assert.equal(await page.locator('#report-body').innerText(), '独立公司');
  assert.equal(await canLeave(), true);
  await formats.click();
  await page.getByRole('button', { name: /独立公司跟踪/ }).click();
  assert.equal(await company.inputValue(), '独立公司');
  await page.getByLabel('新填写项的名称', { exact: true }).fill('待移除证券');
  await page.getByRole('button', { name: '添加到正文', exact: true }).click();
  const ticker = page.getByLabel('待移除证券（必填）');
  await ticker.fill('EXAMPLE');
  const beforeReference = await page.locator('#content').inputValue();
  await page.getByLabel('选择内容', { exact: true }).selectOption({ label: '某证券的最新报告' });
  await page.getByLabel('或使用本次填写的信息', { exact: true }).selectOption({ label: '待移除证券' });
  await page.getByRole('button', { name: '加入正文', exact: true }).click();
  const removeTicker = page.locator('.field-control').nth(1).getByRole('button', { name: '移除填写项', exact: true });
  await removeTicker.click();
  await page.getByText('这项信息仍用于报告引用或正文代码，请先调整相应内容再移除。', { exact: true }).waitFor();
  assert.equal(await ticker.inputValue(), 'EXAMPLE', 'a refused field removal must preserve its trial input');
  await page.locator('#content').fill(beforeReference);
  await removeTicker.click();
  assert.equal(await ticker.count(), 0);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByText('已保存。', { exact: true }).waitFor();
  const removedClean = await canLeave();
  await page.getByLabel('新填写项的名称', { exact: true }).fill('新填写的部门');
  await page.getByRole('button', { name: '添加到正文', exact: true }).click();
  assert.equal(await page.getByLabel('新填写的部门（必填）').inputValue(), '', 'reusing a removed field slot must not restore its old value');
  assert.equal(removedClean, true, 'removing the only unsaved input must not mark the generated company name dirty');
  assert.equal(await company.inputValue(), '独立公司');
  await company.fill('尚未生成的输入');
  assert.equal(await company.inputValue(), '尚未生成的输入');
  await page.getByRole('switch', { name: '专家模式' }).click();
  assert.equal(await company.inputValue(), '尚未生成的输入');
  await page.getByRole('switch', { name: '专家模式' }).click();
  assert.equal(await company.inputValue(), '尚未生成的输入');
  const deleteFormat = async () => {
    await page.getByRole('button', { name: '删除格式', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
  };
  await page.route('**/api/templates/*', loseDelete);
  try {
    await deleteFormat();
    await page.getByText('暂时未能确认是否已删除。请先查看列表确认，再决定是否重试。', { exact: true }).waitFor();
    assert.equal(await company.inputValue(), '尚未生成的输入');
    assert.equal(await canLeave(), false);
  } finally { await page.unroute('**/api/templates/*', loseDelete); }
  await deleteFormat();
  await page.getByText('已删除。', { exact: true }).waitFor();
  assert.equal(await canLeave(), true, 'a confirmed deletion must retire its unsaved trial inputs');
  await checkTrialInputsAcrossModes(formats, canLeave);
  await checkSpecificReports(formats);
  await page.goto(base + '?report=not_found');
  await page.locator('#message.error').waitFor();
  assert.equal(await page.locator('#reading').isVisible(), false);
  // Use the real embedded bridge. The host can move while a write is in flight.
  await page.evaluate(() => {
    window.navigations = [];
    const frame = document.createElement('iframe');
    frame.src = '/?embedded=1';
    window.addEventListener('message', event => {
      if (event.source === frame.contentWindow && event.data.type === 'navigate') {
        window.navigations.push(event.data.path);
      }
    });
    document.body.append(frame);
  });
  const embedded = page.frameLocator('iframe');
  await embedded.getByRole('button', { name: /每周工作总结|任务生成结果/ }).first().waitFor();
  const upload = await holdMutation('POST', '**/api/reports/upload');
  try {
    await embedded.locator('#file').setInputFiles({
      name: 'embedded-upload.md', mimeType: 'text/markdown', buffer: Buffer.from('A new upload'),
    });
    await upload.started;
    await page.evaluate(() => {
      const child = document.querySelector('iframe').contentWindow;
      child.dispatchEvent(new MessageEvent('message', {
        origin: location.origin, source: window,
        data: { protocol: 'signaldeck.pluginUi/1', type: 'location', path: '/?tab=templates' },
      }));
    });
    upload.release();
    await embedded.getByRole('button', { name: /研究格式/ }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.navigations), [], 'late upload must not redirect the host');
  } finally { upload.release(); await upload.dispose(); }
  await page.route(reportList, route => route.fulfill({ contentType: 'application/json', body: '[' }));
  try {
    await page.locator('#file').setInputFiles({
      name: 'confirmed-upload.md', mimeType: 'text/markdown', buffer: Buffer.from('Confirmed upload'),
    });
    await page.locator('#message.error').filter({ hasNotText: '找不到这份内容' }).waitFor();
    assert.match(await page.locator('#message').innerText(), /报告已上传.*重新查询/);
    assert.equal(await page.locator('#report-body').innerText(), 'Confirmed upload');
  } finally { await page.unroute(reportList); }
  const coldTemplates = await holdMutation('GET', '**/api/templates');
  try {
    await page.goto(base + '?tab=templates&sdExpert=true');
    await coldTemplates.started;
    await page.getByRole('button', { name: '新建格式', exact: true }).click();
    await page.locator('#content').fill('Cold draft');
    coldTemplates.release();
    await page.getByRole('button', { name: /研究格式/ }).waitFor();
    await page.getByLabel('选择内容', { exact: true }).selectOption({ label: '指定报告' });
    await page.getByLabel('选择报告', { exact: true }).selectOption({ label: 'Report 00' }, { timeout: 5000 });
    assert.equal(await page.locator('#content').inputValue(), 'Cold draft');
  } finally { coldTemplates.release(); await coldTemplates.dispose(); }

  const historyTab = page.getByRole('button', { name: '历史报告', exact: true });
  const references = '**/api/templates/placeholders';
  const choices = page.getByLabel('选择报告', { exact: true });
  const insertReference = page.getByRole('button', { name: '加入正文', exact: true });
  async function releaseCatalog(pending) {
    const finished = page.waitForResponse(response => response.url().endsWith('/api/templates/placeholders'));
    pending.release();
    await (await finished).finished();
  }

  await historyTab.click();
  const lateError = await holdMutation('GET', references, { status: 503, body: '' });
  try {
    await formats.click();
    await lateError.started;
    await historyTab.click();
    await page.locator('#file').setInputFiles({
      name: 'catalog-check.md', mimeType: 'text/markdown', buffer: Buffer.from('Catalog check'),
    });
    await page.getByText('报告已上传。', { exact: true }).waitFor();
    await releaseCatalog(lateError);
    assert.equal(await page.locator('#message').innerText(), '报告已上传。', 'an old catalog error cannot replace the upload receipt');
    assert.equal(await page.locator('#report-body').innerText(), 'Catalog check');
  } finally { lateError.release(); await lateError.dispose(); }

  await formats.click();
  await choices.selectOption({ label: 'catalog-check' });
  await historyTab.click();
  // The pending list contains a report that will no longer exist when the reply arrives.
  const staleCatalog = await holdMutation('GET', references);
  try {
    await formats.click();
    await staleCatalog.started;
    await historyTab.click();
    await page.getByRole('button', { name: /catalog-check/ }).click();
    await page.getByRole('button', { name: '删除报告', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '删除', exact: true }).click();
    await page.getByText('已删除。', { exact: true }).waitFor();
    await releaseCatalog(staleCatalog);
  } finally { staleCatalog.release(); await staleCatalog.dispose(); }

  const failedCatalog = await holdMutation('GET', references, { status: 503, body: '' });
  try {
    await formats.click();
    await failedCatalog.started;
    await page.getByLabel('选择内容', { exact: true }).selectOption({ label: '指定报告' });
    assert.equal(await choices.isDisabled(), true);
    assert.equal(await choices.locator('option[value="catalog-check"]').count(), 0);
    assert.equal(await insertReference.isDisabled(), true);
    await releaseCatalog(failedCatalog);
    await choices.locator('option').filter({ hasText: '重新查询' }).waitFor({ state: 'attached' });
    assert.equal(await choices.isDisabled(), true);
    assert.equal(await insertReference.isDisabled(), true);
    assert.equal(await page.locator('#content').inputValue(), 'Cold draft');
  } finally { failedCatalog.release(); await failedCatalog.dispose(); }
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.waitForFunction(() => !document.getElementById('placeholder').disabled);
  assert.equal(await choices.inputValue(), '', 'do not silently substitute another report for the deleted choice');
  assert.equal(await insertReference.isDisabled(), true);
  await choices.selectOption({ label: 'Report 00' });
  assert.equal(await choices.locator('option[value="catalog-check"]').count(), 0);
  await insertReference.click();
  assert.match(await page.locator('#content').inputValue(), /Cold draft.*《Report 00》正文/);
  await choices.selectOption({ label: 'Report 01' });
  await insertReference.click();
  const namedDraft = await page.locator('#content').inputValue();
  assert.match(namedDraft, /《Report 00》正文.*《Report 01》正文/);
  await historyTab.click();
  const delayedLabels = await holdMutation('GET', references);
  try {
    await formats.click();
    await delayedLabels.started;
    assert.equal(await choices.isDisabled(), true);
    const body = page.locator('#content');
    await body.fill((await body.inputValue()) + ' retained words');
    await body.evaluate(el => el.setSelectionRange(el.value.indexOf('retained'), el.value.length, 'backward'));
    await releaseCatalog(delayedLabels);
    await page.waitForFunction(() => !document.getElementById('placeholder').disabled);
    assert.equal(await body.inputValue(), namedDraft + ' retained words');
    assert.deepEqual(await body.evaluate(el => [
      el.value.slice(el.selectionStart, el.selectionEnd), el.selectionDirection,
    ]), ['retained words', 'backward']);
    assert.equal(await choices.inputValue(), 'Report 01', 'retain a choice that is still in the refreshed catalog');
    await insertReference.click();
    assert.equal(await body.inputValue(), namedDraft + ' ⟦《Report 01》正文⟧');
  } finally { delayedLabels.release(); await delayedLabels.dispose(); }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ status: 'passed', deepLink, screenshots: artifactDir, checks: ['ordinary form', 'optional field', 'preview/generation', 'draft roundtrip', 'deep link reload', 'download', 'history page 2', '404', 'four viewport widths', 'delayed save/generate/upload/delete', 'save failure unlock', 'duplicate format name', 'preview failure', 'non-ASCII upload name', 'oversized upload', 'same-file upload retry', 'unconfirmed delete', 'shared Markdown lists/tables/bold/code', 'delete cancel/confirm', 'theme preference reload'] }));
} finally { await browser.close(); }
