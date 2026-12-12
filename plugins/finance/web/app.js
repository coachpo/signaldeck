'use strict';
const $=id=>document.getElementById(id),size=15,drafts=new Map(),values=new Map(),queries=new Map(),unsavedInputs=new Map();
let tab='reports',expert=false,items=[],selected=null,offset=0,more=false,request=0,previewState=null,reportEditing=false,editor=null;
const sources={agent:'任务生成',compiled:'格式生成',uploaded:'文件上传',external:'手动创建'};
function notice(message,error=false){$('message').textContent=message;$('message').className='message'+(error?' error':'')}
async function api(path, method = 'GET', body, operation = method === 'GET' ? 'read' : method === 'DELETE' ? 'delete' : 'save') {
  let response, data;
  try {
    response = await window.SignalDeckUI.pluginFetch('api/' + path, {
      method,
      headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body),
    });
    if (response.status === 204) return null;
    data = await response.json();
  } catch {
    // A truncated success body cannot confirm a write. Preserve explicit
    // gateway rejection statuses even when the response is HTML.
    throw new FinanceUiError(financeError(response?.ok ? 0 : response?.status ?? 0, '', operation));
  }
  if (!response.ok) throw new FinanceUiError(financeError(response.status, data?.code, operation));
  return data;
}
// Only the latest workspace action owns the shared message. In particular,
// a late read must never replace a newer write's confirmation or failure.
let actionGeneration = 0, pendingWriteFailure = '';
function errorText(error) {
  return error instanceof FinanceUiError ? error.message : '工作区暂时无法完成此操作。请保留草稿并稍后重试。';
}
function run(fn, { restoring = false } = {}) {
  return async (...args) => {
    const action = ++actionGeneration;
    // A deferred browser or host return is not a new command. Hand the write
    // outcome to that read only; a subsequent user action owns its own notice.
    const failure = restoring ? pendingWriteFailure : '';
    pendingWriteFailure = '';
    notice(failure, !!failure);
    try {
      await fn(...args);
    } catch (error) {
      if (action !== actionGeneration) return;
      notice(failure + errorText(error), true);
    }
  };
}
let writing = false, historyPending = false, navigationGeneration = 0;
// Keep a write bound to the selected object and submitted draft until it settles.
function mutation(fn) {
  return run(async (...args) => {
    if (writing) return;
    writing = true;
    ++navigationGeneration;
    syncState();
    $('workspace').disabled = true;
    $('workspace').setAttribute('aria-busy', 'true');
    notice('正在处理，请稍候…');
    let destination;
    try {
      destination = await fn(...args);
    } catch (error) {
      pendingWriteFailure = errorText(error);
      notice(pendingWriteFailure, true);
    } finally {
      writing = false;
      syncState();
      // The bridge queues its deferred return in syncState. A later manual
      // navigation must not pick up a failure from an unrelated command.
      if (pendingWriteFailure) queueMicrotask(() => { pendingWriteFailure = ''; });
      $('workspace').disabled = false;
      $('workspace').removeAttribute('aria-busy');
      if ($('message').textContent === '正在处理，请稍候…') notice('');
      if (historyPending) {
        historyPending = false;
        void restoreLocation();
      } else if (destination) {
        // The embedded bridge applies the host's deferred location when busy clears.
        const revision = navigationGeneration;
        queueMicrotask(() => {
          if (revision === navigationGeneration) {
            window.SignalDeckUI.navigate(destination.path, !!destination.replace, false);
          }
        });
      }
    }
  });
}
function hasUnsavedWork() {
  return unsavedInputs.size > 0 || [...drafts.values()].some(draft => draft.name || draft.content);
}
function syncState() { shell.setState(hasUnsavedWork(), writing); }
function identity(){return tab+':'+(selected?.id??'new')}
function remember(){if(!$('author').hidden){const draft={name:$('name').value,content:editorContent()};if(selected&&draft.name===selected.name&&draft.content===selected.content)drafts.delete(identity());else drafts.set(identity(),draft);}if(!$('using').hidden)values.set(identity(),{...(values.get(identity())||{}),...inputValues()});queueMicrotask(syncState)}
const {renderMarkdown,confirmDelete}=window.SignalDeckUI;
function editorContent(){return tab==='templates'&&editor?editor.serialize($('content').value):$('content').value}
function content(){return expert&&tab==='templates'?editorContent():selected?.content||''}
let previewRequest = 0;
function invalidate() {
  ++previewRequest;
  previewState = null;
  $('generation-help').textContent = '';
  $('generate').disabled = true;
  $('preview').hidden = true;
  $('diagnostics').replaceChildren();
  $('diagnostics').className = '';
}
const fields=templateFields;
function inputValues(){return Object.fromEntries([...$('inputs').querySelectorAll('[data-input]')].map(el=>[el.dataset.input,el.value]))}
function setInputDirty(key, name, dirty) {
  // Generated values stay available for reuse. Removing the last edited field
  // must not turn these unchanged values into a refresh warning.
  const changed = unsavedInputs.get(key) || new Set();
  if (dirty) changed.add(name);
  else changed.delete(name);
  if (changed.size) unsavedInputs.set(key, changed);
  else unsavedInputs.delete(key);
}
function retainTrialFields(key, definitions) {
  const saved = values.get(key);
  if (!saved) return;
  const retained = new Set(definitions.map(field => field.name));
  for (const name of Object.keys(saved)) {
    if (retained.has(name)) continue;
    delete saved[name];
    setInputDirty(key, name, false);
  }
}
function renderInputs() {
  const key = identity(), saved = values.get(key) || {};
  $('inputs').replaceChildren();
  for (const field of fields(content())) {
    const label = document.createElement('label'), input = document.createElement('textarea');
    input.id = 'input-' + field.name;
    input.dataset.input = field.name;
    input.required = field.required;
    input.value = Object.hasOwn(saved, field.name) ? saved[field.name] : '';
    input.rows = 2;
    input.className = 'business-input';
    label.htmlFor = input.id;
    label.textContent = field.label + (field.required ? '（必填）' : '（可选）');
    input.oninput = () => {
      setInputDirty(key, field.name, !!input.value);
      values.set(key, { ...values.get(key), ...inputValues() });
      invalidate();
    };
    $('inputs').append(label, input);
  }
  if (!$('inputs').children.length) {
    const p = document.createElement('p');
    p.textContent = '此格式无需填写业务信息。';
    $('inputs').append(p);
  }
}
function renderList(){const list=$('list');list.replaceChildren();for(const item of items){const button=document.createElement('button');button.className='entry'+(selected?.id===item.id?' active':'');const title=document.createElement('strong'),meta=document.createElement('small');title.textContent=reportName(item);meta.textContent=(sources[item.source]||'报告格式')+' · '+new Date(item.createdAt).toLocaleString();button.append(title,meta);button.onclick=()=>{++navigationGeneration;remember();selected=item;reportEditing=false;invalidate();show();if(tab==='reports')window.SignalDeckUI.navigate('/?report='+encodeURIComponent(item.slug),false,false)};list.append(button)}if(!items.length)list.textContent='没有符合条件的内容。';$('previous').disabled=offset===0;$('next').disabled=!more;$('page').textContent='第 '+(offset/size+1)+' 页'}
async function load() {
  const ticket = ++request;
  let rows;
  try {
    if (tab === 'reports') {
      const params = new URLSearchParams({limit: String(size + 1), offset: String(offset), sort: $('sort').value});
      for (const [name, id] of [['q', 'search'], ['source', 'source'], ['ticker', 'ticker'], ['tag', 'tag'], ['reviewType', 'review-type']]) {
        if ($(id).value) params.set(name, $(id).value);
      }
      rows = await api('reports?' + params);
    } else {
      rows = await api('templates');
      const query = $('search').value.toLowerCase();
      rows = rows.filter(x => (x.name + ' ' + x.content).toLowerCase().includes(query));
      rows.sort((a, b) => $('sort').value === 'name' ? a.name.localeCompare(b.name) : $('sort').value === 'oldest' ? a.id - b.id : b.id - a.id);
      rows = rows.slice(offset, offset + size + 1);
    }
  } catch (error) {
    if (ticket === request) throw error;
    return;
  }
  if (ticket !== request) return;
  more = rows.length > size;
  items = rows.slice(0, size);
  renderList();
}
function show(){for(const id of ['reading','using','author'])$(id).hidden=true;$('blank').hidden=!!selected||(expert&&drafts.has(identity()));$('new').hidden=!expert;$('new').textContent=tab==='templates'?'新建格式':'新建报告';$('upload').hidden=!(expert&&tab==='reports');for(const id of ['source','ticker','tag','review-type'])$(id).hidden=tab!=='reports';document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===tab)));if(!selected&&!drafts.has(identity()))return;
if(tab==='reports'&&!reportEditing&&selected){$('reading').hidden=false;$('report-title').textContent=reportName(selected);renderMarkdown($('report-body'),selected.content);$('report-meta').textContent=(sources[selected.source]||'已保存报告')+' · 创建 '+new Date(selected.createdAt).toLocaleString()+' · 更新 '+new Date(selected.updatedAt).toLocaleString();renderProvenance(selected);const missing=selected.content.match(/\[(?:Missing|Unknown|Invalid|Circular)[^\]]*\]/g)||[];$('report-missing').hidden=!missing.length;$('report-missing').textContent='这份报告中仍有未完成的引用，相关内容尚不能确认。请核对正文并重新选择所需来源。';$('edit-report').hidden=!expert||selected.source==='agent';$('delete-report').hidden=!expert||selected.source==='agent';
}else if(expert){$('author').hidden=false;const draft=drafts.get(identity())||selected||{name:'',content:''};$('name').value=draft.name;editor=tab==='templates'?new FormatDocument(draft.content):null;$('content').value=editor?editor.visible:draft.content;if(editor)renderFieldControls();$('name').readOnly=tab==='reports'&&!!selected;$('name').maxLength=tab==='reports'?200:100;$('author-title').textContent=tab==='templates'?'制作报告格式':'编辑报告';$('delete').hidden=!selected||tab!=='templates';$('author-preview').hidden=tab!=='templates';document.querySelector('#author aside').hidden=tab!=='templates';$('draft-note').textContent='切换模式和条目会保留本页草稿。刷新或关闭前请先保存。';if(tab==='templates'){$('using').hidden=false;$('format-title').textContent='试用这个格式';renderInputs()}
}else if(selected){$('using').hidden=false;$('format-title').textContent=selected.name;renderInputs()}else{$('blank').hidden=false;$('blank').textContent='有一份未保存的专家草稿。切回专家模式继续制作。'}renderList()}
const shell=window.SignalDeckUI.mountShell({title:'报告',expertDisabled:()=>writing,onExpertChange(next){remember();expert=next;reportEditing=false;invalidate();show()}});
expert=shell.expert;
show();
function enterTab(next) {
  remember();
  queries.set(tab, $('search').value);
  if (tab !== next) {
    tab = next;
    $('search').value = queries.get(tab) || '';
  }
  // Report and template IDs are independent. Retire the previous navigation
  // and its selectable rows before awaiting either the list or a deep link.
  ++navigationGeneration;
  ++request;
  selected = null;
  reportEditing = false;
  items = [];
  offset = 0;
  more = false;
  invalidate();
  void refreshReferences();
  renderList();
  show();
}
for (const button of document.querySelectorAll('[data-tab]')) button.onclick = run(async () => {
  enterTab(button.dataset.tab);
  window.SignalDeckUI.navigate('/?tab=' + tab, false, false);
  await load();
});
$('filters').onsubmit = run(async event => {
  event.preventDefault();
  offset = 0;
  if (tab === 'templates') void refreshReferences();
  await load();
});
$('previous').onclick=run(async()=>{offset=Math.max(0,offset-size);await load()});$('next').onclick=run(async()=>{offset+=size;await load()});
$('new').onclick=()=>{++navigationGeneration;remember();selected=null;reportEditing=true;drafts.set(identity(),drafts.get(identity())||{name:'',content:''});invalidate();show()};$('name').oninput=remember;$('content').oninput=()=>{remember();values.set(identity(),{...(values.get(identity())||{}),...inputValues()});invalidate();renderInputs()};
async function preview() {
  if (!$('use-form').reportValidity()) return;
  // List queries own the shared notice, not the current template's preview.
  invalidate();
  const ticket = previewRequest, revision = navigationGeneration;
  const source = content(), inputs = inputValues();
  $('generation-help').textContent = '正在生成预览，请稍候…';
  let result;
  try {
    result = await api('templates/compile', 'POST', { content: source, inputs }, 'read');
  } catch (error) {
    if (ticket !== previewRequest || revision !== navigationGeneration) return;
    $('diagnostics').className = 'warning';
    $('diagnostics').textContent = error instanceof FinanceUiError ? error.message : '预览暂时无法读取，请重试。';
    return;
  } finally {
    if (ticket === previewRequest) $('generation-help').textContent = '';
  }
  if (ticket !== previewRequest || revision !== navigationGeneration ||
      source !== content() || JSON.stringify(inputs) !== JSON.stringify(inputValues())) return;
  const errors = result.compiled.match(/\[(?:Missing|Unknown|Invalid|Circular)[^\]]*\]/g) || [];
  renderMarkdown($('preview'), result.compiled.replace(/\[(?:Missing|Unknown|Invalid|Circular)[^\]]*\]/g, marker => '【' + compileIssue(marker, source) + '】'));
  $('preview').hidden = false;
  $('diagnostics').className = errors.length ? 'warning' : '';
  $('diagnostics').textContent = errors.length ? [...new Set(errors.map(marker => compileIssue(marker, source)))].join(' ') : '预览已更新，请核对正文。';
  previewState = { source, inputs, compiled: result.compiled };
  $('generate').disabled = errors.length > 0 || !selected || source !== selected.content;
  $('generation-help').textContent = errors.length ? '请先解决上方问题。' : !selected || source !== selected.content ? '请先保存这个格式，再预览并生成报告。' : '确认预览后，生成报告会保存一份新结果。';
}
$('use-form').onsubmit=run(async e=>{e.preventDefault();await preview()});$('author-preview').onclick=run(preview);
async function displayWriteResult(message) {
  // A list refresh is a separate read. Never leave the old editor bound to
  // a committed upload, or describe a confirmed write as an uncertain one.
  reportEditing = false;
  invalidate();
  items = [];
  more = false;
  renderList();
  show();
  try {
    await load();
    notice(message);
  } catch (error) {
    if (!(error instanceof FinanceUiError)) throw error;
    notice(message + '列表暂时无法刷新，请重新查询。', true);
  }
}
$('generate').onclick = mutation(async () => {
  if (!previewState || !selected) return;
  const state = previewState;
  $('generate').disabled = true;
  try {
    const report = await api('reports/compile/' + selected.id, 'POST', {
      inputs: state.inputs, expectedContent: state.source, expectedCompiled: state.compiled,
    });
    // Ordinary mode only submitted the saved fields, not draft-only inputs.
    for (const name of Object.keys(state.inputs)) setInputDirty(identity(), name, false);
    enterTab('reports');
    selected = report;
    await displayWriteResult('报告已生成并保存。');
    return { path: '/?report=' + encodeURIComponent(report.slug) };
  } catch (error) {
    invalidate();
    throw error;
  }
});
$('author').onsubmit = mutation(async event => {
  event.preventDefault();
  const body = selected && tab === 'reports'
    ? { content: editorContent() }
    : { name: $('name').value, content: editorContent() };
  const old = identity();
  const path = selected ? tab + '/' + encodeURIComponent(tab === 'reports' ? selected.slug : selected.id) : tab;
  const result = await api(path, selected ? 'PATCH' : 'POST', body);
  drafts.delete(old);
  selected = result;
  const saved = identity();
  if (old !== saved) {
    // Saving a format assigns its ID but does not publish the trial inputs.
    // Move both the values and the warning before another format reuses "new".
    if (values.has(old)) values.set(saved, values.get(old));
    values.delete(old);
    if (unsavedInputs.has(old)) unsavedInputs.set(saved, unsavedInputs.get(old));
    unsavedInputs.delete(old);
  }
  if (tab === 'templates') retainTrialFields(saved, fields(result.content));
  await displayWriteResult('已保存。');
});
$('edit-report').onclick=()=>{reportEditing=true;show()};
const remove = mutation(async () => {
  await api(tab + '/' + encodeURIComponent(tab === 'reports' ? selected.slug : selected.id), 'DELETE');
  const removed = identity();
  drafts.delete(removed);
  values.delete(removed);
  unsavedInputs.delete(removed);
  selected = null;
  await displayWriteResult('已删除。');
  if (tab === 'reports') return { path: '/?tab=reports', replace: true };
});
async function confirmRemoval(){
  if(writing||!selected)return;
  const target=selected,currentTab=tab;
  const confirmed=await confirmDelete({title:'删除“'+reportName(target)+'”？',description:'此操作无法撤销。'});
  if(confirmed&&selected===target&&tab===currentTab)await remove();
}
$('delete').onclick=run(confirmRemoval);$('delete-report').onclick=run(confirmRemoval);
$('download').onclick = run(async () => {
  if (!selected) return;
  const { slug } = selected;
  const response = await window.SignalDeckUI.pluginFetch('api/reports/' + encodeURIComponent(slug) + '/download');
  if (!response.ok) throw new FinanceUiError('下载暂时不可用，请稍后重试。');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = slug + '.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
});
function insert(text){const el=$('content');el.setRangeText(text,el.selectionStart,el.selectionEnd,'end');el.dispatchEvent(new Event('input'));el.focus()}
function renderProvenance(report) {
  $('provenance-summary').textContent = report.source === 'agent'
    ? '这份报告由任务生成并保存，保留当时的原始结果。请结合正文中的资料来源核对结论。'
    : report.source === 'compiled' ? '这份报告由已保存的格式生成。引用内容以生成时的结果为准。'
    : report.source === 'uploaded' ? '这份报告来自上传的文件，正文保留原文。' : '这份报告由人工创建并保存。';
  $('provenance').replaceChildren(...reportFacts(report).flatMap(([label, value]) => {
    const name = document.createElement('dt'), detail = document.createElement('dd');
    name.textContent = label; detail.textContent = value; return [name, detail];
  }));
}
function renderReferenceControls() {
  const kind = $('reference-kind').value;
  $('reference-filter').hidden = !['ticker', 'tag'].includes(kind);
  $('reference-report').hidden = kind !== 'specific';
  $('insert-reference').disabled = kind === 'specific' && !$('placeholder').value;
  $('reference-position').hidden = kind !== 'position';
  $('reference-part').hidden = ['all', 'inputs'].includes(kind);
  $('reference-value').placeholder = kind === 'ticker' ? '证券代码' : '标签文字';
}
function renderFieldControls() {
  if (!editor) return;
  $('field-list').replaceChildren();
  $('reference-input').replaceChildren(new Option('使用上方文字', ''));
  for (const [index, field] of editor.fields.entries()) {
    const row = document.createElement('div'); row.className = 'field-control';
    const label = document.createElement('label'), name = document.createElement('input');
    name.value = field.label; name.maxLength = 80; label.textContent = `填写项 ${index + 1} 的名称`; label.append(name);
    const requiredLabel = document.createElement('label'), required = document.createElement('input');
    required.type = 'checkbox'; required.checked = field.required; requiredLabel.append(required, ' 每次都要填写');
    const update = run(async () => {
      const value = name.value.trim();
      if (!value || /[|\n<>]/.test(value)) throw new FinanceUiError('请填写简短的名称，使用文字、数字或常用标点。');
      let raw = editorContent();
      const declaration = `<!-- input: ${field.name} | ${value} | ${required.checked ? 'required' : 'optional'} -->`;
      const previous = [...raw.matchAll(declarationPattern)].find(match => match[1] === field.name);
      raw = previous ? raw.replace(previous[0], declaration) : declaration + '\n' + raw;
      editor = new FormatDocument(raw); $('content').value = editor.visible;
      remember(); invalidate(); renderInputs(); renderFieldControls();
    });
    name.onchange = update; required.onchange = update;
    const add = document.createElement('button'); add.type = 'button'; add.textContent = '再次加入正文';
    add.onclick = () => insert(editor.token(`{{inputs.${field.name}}}`, field.label));
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '移除填写项';
    remove.onclick = run(async () => {
      const raw = mapProse(editorContent(), text => text.replace(declarationPattern, (match, name) => name === field.name ? '' : match)
        .replace(new RegExp('\\{\\{\\s*inputs\\.' + field.name + '\\s*\\}\\}', 'g'), ''));
      if (templateFields(raw).some(item => item.name === field.name)) throw new FinanceUiError('这项信息仍用于报告引用或正文代码，请先调整相应内容再移除。');
      editor = new FormatDocument(raw); $('content').value = editor.visible;
      remember();
      retainTrialFields(identity(), [...editor.fields, ...fields(selected?.content ?? '')]);
      invalidate(); renderInputs(); renderFieldControls();
    });
    row.append(label, requiredLabel, add, remove); $('field-list').append(row);
    $('reference-input').append(new Option(field.label, field.name));
  }
  renderReferenceControls();
}
$('insert-field').onclick = run(async () => {
  const label = $('field-label').value.trim();
  if (!label || /[|\n<>]/.test(label)) throw new FinanceUiError('请填写简短的名称，使用文字、数字或常用标点。');
  if (!editor) return;
  insert(editor.addField(label, $('field-required').checked, fields(selected?.content ?? '')));
  $('field-label').value = '';
  renderFieldControls();
});
$('reference-kind').onchange=renderReferenceControls;
$('insert-reference').onclick=run(async()=>{if(!editor)return;const kind=$('reference-kind').value,part=$('reference-field').value;let path='reports';if(kind==='inputs')path='inputs';else if(kind==='latest')path+='.'+'latest';else if(kind==='specific'){if(!$('placeholder').value)throw new FinanceUiError('请先选择一份已有报告。');path+='.'+$('placeholder').value}else if(kind==='position'){const position=Number($('reference-number').value);if(!Number.isInteger(position)||position<1)throw new FinanceUiError('请填写从 1 开始的先后位置。');path+='['+(position-1)+']'}else if(kind==='ticker'||kind==='tag'){const field=$('reference-input').value,value=$('reference-value').value.trim();if(!field&&!value)throw new FinanceUiError('请填写筛选文字，或选择一项本次填写的信息。');if(!field&&/["\n]/.test(value))throw new FinanceUiError('筛选文字不能包含引号或换行。');const argument=field?'inputs.'+field:JSON.stringify(value);path+=kind==='ticker'?'.latest('+argument+')':'.by_tag('+argument+').latest'}if(!['all','inputs'].includes(kind)&&part)path+='.'+part;insert(editor.token('{{'+path+'}}',referenceLabel(path,editor.fields)))});
// Choosing the same file again fires no change event, so clear the choice before uploading to keep a retry possible.
$('upload').onclick = () => $('file').click();
$('file').onchange = mutation(async () => {
  const file = $('file').files[0];
  if (!file) return;
  const form = new FormData();
  form.append('file', file);
  $('file').value = '';
  remember();
  selected = await api('reports/upload', 'POST', form, 'upload');
  await displayWriteResult('报告已上传。');
  return { path: '/?report=' + encodeURIComponent(selected.slug) };
});
window.addEventListener('beforeunload', event => {
  remember();
  if (hasUnsavedWork()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
let referenceRequest = 0, selectedReportName;
$('placeholder').onchange = () => {
  selectedReportName = $('placeholder').value;
  renderReferenceControls();
};
async function refreshReferences() {
  // The catalog belongs to a visit to the templates tab, not a particular
  // editor. Retire both the request and its choices before a new visit or query.
  const ticket = ++referenceRequest;
  const select = $('placeholder');
  if (!select.disabled && !$('reference-report').hidden && select.value) selectedReportName = select.value;
  reportLabels.clear();
  select.replaceChildren();
  select.disabled = true;
  if (tab !== 'templates') return;
  select.append(new Option('正在读取报告…', ''));
  renderReferenceControls();
  let tree;
  try {
    tree = await api('templates/placeholders');
  } catch {
    if (ticket === referenceRequest) select.replaceChildren(new Option('报告暂不可用，请重新查询。', ''));
    return;
  }
  if (ticket !== referenceRequest) return;
  select.replaceChildren();
  for (const report of tree.reports) {
    reportLabels.set(report.name, report.label);
    if (exactReportName(report.name)) select.append(new Option(report.label, report.name));
  }
  // Only a new, successful catalog can restore a choice. A missing name leaves
  // the selection empty until the user picks a replacement, even after a retry.
  if (selectedReportName !== undefined) {
    select.value = selectedReportName;
    selectedReportName = select.value;
  }
  if (select.options.length) {
    select.disabled = false;
  } else {
    select.append(new Option('暂无可引用的报告。', ''));
  }
  if (editor && !$('author').hidden) {
    const body = $('content');
    const { selectionStart, selectionEnd, selectionDirection, scrollTop } = body;
    const labeled = editor.resolveReportLabels(body.value, selectionStart, selectionEnd);
    if (labeled.value !== body.value) {
      body.value = labeled.value;
      body.setSelectionRange(labeled.start, labeled.end, selectionDirection);
      body.scrollTop = scrollTop;
    }
  }
  renderReferenceControls();
}

const restoreLocation = run(async () => {
  const params = new URLSearchParams(location.search);
  const slug = params.get('report'), reportId = params.get('reportId');
  enterTab(!slug && !reportId && params.get('tab') === 'templates' ? 'templates' : 'reports');
  const revision = navigationGeneration;
  try {
    if (slug || reportId) {
      const result = await api(slug ? 'reports/' + encodeURIComponent(slug) : 'reports/by-id/' + encodeURIComponent(reportId));
      if (revision !== navigationGeneration) return;
      selected = result;
      show();
    }
    await load();
    syncState();
  } catch (error) {
    if (revision === navigationGeneration) throw error;
  }
}, { restoring: true });
// The browser's own history buttons are outside the disabled workspace.
window.addEventListener('popstate', () => {
  if (writing) historyPending = true;
  else void restoreLocation();
});
document.addEventListener('input',()=>queueMicrotask(syncState));
document.addEventListener('click',()=>queueMicrotask(syncState));
restoreLocation();
