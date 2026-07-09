'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { expectedTemplateVariants } = require('../src/sample-template-service');
const { CONTRACT_VERSION } = require('../../utils/generated-sample-coordinate-contract');

const repositoryRoot = path.resolve(__dirname, '..', '..');
const publicRoot = path.join(repositoryRoot, 'server', 'public');
const overridesFile = path.join(repositoryRoot, 'utils', 'generated-sample-coordinate-overrides.json');
const overridesModuleFile = path.join(repositoryRoot, 'utils', 'generated-sample-coordinate-overrides.js');
const host = '127.0.0.1';
const port = Number(process.env.SAMPLE_COORDINATE_EDITOR_PORT || 4327);

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function round(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function json(response, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store'
  });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error('request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(new Error('invalid JSON'));
      }
    });
    request.on('error', reject);
  });
}

function loadOverrides() {
  const value = JSON.parse(fs.readFileSync(overridesFile, 'utf8'));
  if (value.schemaVersion !== 1 || value.coordinateContractVersion !== CONTRACT_VERSION) {
    throw new Error('manual coordinate override contract version mismatch');
  }
  if (!value.overrides || typeof value.overrides !== 'object' || Array.isArray(value.overrides)) {
    throw new Error('manual coordinate overrides are invalid');
  }
  return value;
}

function saveOverrides() {
  const jsonSource = `${JSON.stringify(overrideDocument, null, 2)}\n`;
  const moduleSource = `'use strict';\n\nmodule.exports = ${JSON.stringify(overrideDocument, null, 2)};\n`;
  for (const [file, source] of [[overridesFile, jsonSource], [overridesModuleFile, moduleSource]]) {
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, source);
    fs.renameSync(temp, file);
  }
}

const overrideDocument = loadOverrides();
const variants = expectedTemplateVariants().map((variant, index) => ({
  id: index,
  templateKey: variant.templateKey,
  variantKey: variant.variantKey,
  imagePath: variant.template.imagePath,
  page: variant.template.page,
  fields: variant.template.fields.map((field, fieldIndex) => ({
    id: `F${String(fieldIndex + 1).padStart(3, '0')}`,
    fieldPath: field.fieldPath,
    label: field.label || field.fieldPath,
    x: field.x,
    y: field.y,
    w: field.w,
    h: field.h,
    profile: field.coordinateProfile || ''
  }))
}));

function variantFor(input = {}) {
  return variants.find((variant) => (
    variant.templateKey === String(input.templateKey || '')
      && variant.variantKey === String(input.variantKey || '')
  ));
}

function rectValid(field, page) {
  const values = ['x', 'y', 'w', 'h'].map((key) => Number(field[key]));
  return values.every(Number.isFinite)
    && values[0] >= 0 && values[1] >= 0 && values[2] > 0 && values[3] > 0
    && values[0] + values[2] <= Number(page.width) + 0.001
    && values[1] + values[3] <= Number(page.height) + 0.001;
}

function overlaps(fields) {
  const result = [];
  for (let leftIndex = 0; leftIndex < fields.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < fields.length; rightIndex += 1) {
      const left = fields[leftIndex];
      const right = fields[rightIndex];
      const width = Math.max(0, Math.min(left.x + left.w, right.x + right.w) - Math.max(left.x, right.x));
      const height = Math.max(0, Math.min(left.y + left.h, right.y + right.h) - Math.max(left.y, right.y));
      if (width * height > 0.000001) result.push(`${left.fieldPath}|${right.fieldPath}`);
    }
  }
  return result;
}

function saveVariant(input = {}) {
  const variant = variantFor(input);
  if (!variant) throw Object.assign(new Error('unknown variant'), { status: 404 });
  const fields = Array.isArray(input.fields) ? input.fields : [];
  const expectedPaths = variant.fields.map((field) => field.fieldPath);
  const suppliedPaths = fields.map((field) => String(field.fieldPath || ''));
  if (fields.length !== expectedPaths.length || new Set(suppliedPaths).size !== expectedPaths.length
    || expectedPaths.some((fieldPath) => !suppliedPaths.includes(fieldPath))) {
    throw Object.assign(new Error('variant fields must be complete and unique'), { status: 400 });
  }
  const normalized = expectedPaths.map((fieldPath) => {
    const inputField = fields.find((field) => field.fieldPath === fieldPath);
    return {
      fieldPath,
      x: round(inputField.x), y: round(inputField.y), w: round(inputField.w), h: round(inputField.h)
    };
  });
  if (normalized.some((field) => !rectValid(field, variant.page))) {
    throw Object.assign(new Error('coordinate is outside the declared page'), { status: 400 });
  }
  const collisions = overlaps(normalized);
  if (collisions.length) {
    throw Object.assign(new Error(`coordinate overlap: ${collisions.join(', ')}`), { status: 409, collisions });
  }
  overrideDocument.overrides[variant.templateKey] ||= {};
  overrideDocument.overrides[variant.templateKey][variant.variantKey] = Object.fromEntries(normalized.map((field) => [
    field.fieldPath,
    { x: field.x, y: field.y, w: field.w, h: field.h }
  ]));
  overrideDocument.updatedAt = new Date().toISOString();
  overrideDocument.updatedBy = 'manual_coordinate_editor';
  saveOverrides();
  const nextByPath = new Map(normalized.map((field) => [field.fieldPath, field]));
  variant.fields = variant.fields.map((field) => ({ ...field, ...nextByPath.get(field.fieldPath), profile: `${field.profile}:manual` }));
  return { ok: true, variantKey: variant.variantKey, fieldCount: normalized.length, updatedAt: overrideDocument.updatedAt };
}

function resetVariant(input = {}) {
  const variant = variantFor(input);
  if (!variant) throw Object.assign(new Error('unknown variant'), { status: 404 });
  if (overrideDocument.overrides[variant.templateKey]) {
    delete overrideDocument.overrides[variant.templateKey][variant.variantKey];
    if (!Object.keys(overrideDocument.overrides[variant.templateKey]).length) delete overrideDocument.overrides[variant.templateKey];
  }
  overrideDocument.updatedAt = new Date().toISOString();
  overrideDocument.updatedBy = 'manual_coordinate_editor';
  saveOverrides();
  return { ok: true, restartRequired: true };
}

const html = String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>样票坐标拉框校准</title><style>
*{box-sizing:border-box}body{margin:0;background:#f4f6f8;color:#172033;font:14px/1.4 system-ui,"Microsoft YaHei",sans-serif}
header{height:58px;background:#102a56;color:#fff;display:flex;align-items:center;padding:0 18px;gap:18px}header b{font-size:19px}header span{color:#c9d8f2}
.app{display:grid;grid-template-columns:330px 1fr;height:calc(100vh - 58px)}aside{background:#fff;border-right:1px solid #d8dee8;padding:14px;overflow:auto}
label{display:block;font-weight:700;margin:8px 0 5px}select,input,button{font:inherit}select,input{width:100%;border:1px solid #bdc7d6;border-radius:5px;padding:7px;background:#fff}
.toolbar{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}.toolbar button{padding:8px;border:0;border-radius:5px;background:#0b6bdc;color:#fff;cursor:pointer}.toolbar button.secondary{background:#687386}.toolbar button:disabled{background:#aeb6c2;cursor:not-allowed}
.coords{display:grid;grid-template-columns:repeat(2,1fr);gap:6px}.coords label{font-size:12px;margin:0}.fields{margin-top:12px;border-top:1px solid #e2e7ef;padding-top:8px}.field{padding:7px;border-radius:5px;cursor:pointer}.field:hover{background:#eef5ff}.field.active{background:#dbeafe;color:#0b4aa2}.field small{display:block;color:#687386;word-break:break-all}
main{min-width:0;overflow:auto;padding:16px}.notice{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;background:#fff7dd;border:1px solid #f1cc6b;border-radius:6px;padding:9px 12px}.status.bad{color:#b42318}.status.good{color:#147a43}
.stage-wrap{min-width:760px;background:#cbd5e1;padding:18px;border-radius:8px;box-shadow:inset 0 0 0 1px #aeb9c8}.stage{position:relative;width:min(1180px,calc(100vw - 390px));margin:auto;background:#fff;overflow:hidden;touch-action:none}.stage img{position:absolute;inset:0;width:100%;height:100%;display:block}.box{position:absolute;border:2px solid #ef4444;background:#ef444422;cursor:move;min-width:5px;min-height:5px}.box.active{border-color:#006be6;background:#006be633;z-index:4}.box.invalid{border-color:#b42318;background:#b4231844}.box em{position:absolute;left:0;top:0;background:#991b1b;color:#fff;font:700 10px/14px sans-serif;padding:0 2px;font-style:normal}.box.active em{background:#0057b8}.handle{position:absolute;width:11px;height:11px;right:-6px;bottom:-6px;border:1px solid #fff;background:#006be6;cursor:nwse-resize}
.hint{margin:10px auto 0;max-width:1180px;color:#526174}.dirty{color:#b54708;font-weight:700}
</style></head><body>
<header><b>样票坐标拉框校准</b><span>只校准当前 AI 运行底图，不代表税局官方 1:1 证据</span></header>
<div class="app"><aside>
<label>票面变体（36）</label><select id="variant"></select>
<div class="toolbar"><button id="save">保存当前变体</button><button id="reset" class="secondary">撤销本变体覆盖</button></div>
<label>当前字段</label><div id="selected">请点击一个框</div>
<div class="coords"><label>X(mm)<input id="x" type="number" step="0.1"></label><label>Y(mm)<input id="y" type="number" step="0.1"></label><label>宽(mm)<input id="w" type="number" step="0.1"></label><label>高(mm)<input id="h" type="number" step="0.1"></label></div>
<div class="fields" id="fields"></div>
</aside><main><div class="notice"><span>拖动框移动；拖右下角调整大小；方向键微调 0.2mm，Shift + 方向键 1mm。</span><b id="status" class="status"></b></div>
<div class="stage-wrap"><div id="stage" class="stage"><img id="background"></div></div><div class="hint">页面按声明毫米比例拉伸显示，与小程序运行时一致。红色底条属于当前 AI 候选图，请勿把字段框放入底条。</div>
</main></div><script>
const $=id=>document.getElementById(id);let state,variant,selected=null,dirty=false,drag=null;
const mm=n=>Math.round(n*1000)/1000;
async function load(){state=await fetch('/api/state').then(r=>r.json());$('variant').innerHTML=state.variants.map((v,i)=>'<option value="'+i+'">'+String(i+1).padStart(2,'0')+' · '+escapeHtml(v.templateKey)+' · '+escapeHtml(v.variantKey)+'</option>').join('');showVariant(0)}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function showVariant(index){variant=structuredClone(state.variants[index]);selected=null;dirty=false;$('stage').style.aspectRatio=variant.page.width+' / '+variant.page.height;$('background').src='/asset?index='+index;$('fields').innerHTML=variant.fields.map((f,i)=>'<div class="field" data-i="'+i+'"><b>'+f.id+' · '+escapeHtml(f.label)+'</b><small>'+escapeHtml(f.fieldPath)+'</small></div>').join('');[...$('fields').children].forEach((el,i)=>el.onclick=()=>select(i));render();validate()}
function render(){const old=[...$('stage').querySelectorAll('.box')];old.forEach(n=>n.remove());variant.fields.forEach((f,i)=>{const b=document.createElement('div');b.className='box'+(i===selected?' active':'');b.dataset.i=i;b.style.left=f.x/variant.page.width*100+'%';b.style.top=f.y/variant.page.height*100+'%';b.style.width=f.w/variant.page.width*100+'%';b.style.height=f.h/variant.page.height*100+'%';b.innerHTML='<em>'+f.id+'</em><i class="handle"></i>';b.onpointerdown=e=>startDrag(e,i,e.target.classList.contains('handle')?'resize':'move');b.onclick=e=>{e.stopPropagation();select(i)};$('stage').appendChild(b)});updateInputs();}
function select(i){selected=i;[...document.querySelectorAll('.field')].forEach((n,j)=>n.classList.toggle('active',i===j));render();}
function updateInputs(){if(selected==null){$('selected').textContent='请点击一个框';['x','y','w','h'].forEach(k=>$(k).value='');return}const f=variant.fields[selected];$('selected').innerHTML='<b>'+f.id+' · '+escapeHtml(f.label)+'</b><small style="display:block;word-break:break-all">'+escapeHtml(f.fieldPath)+'</small>';['x','y','w','h'].forEach(k=>$(k).value=f[k])}
function startDrag(e,i,mode){e.preventDefault();select(i);const r=$('stage').getBoundingClientRect(),f=variant.fields[i];drag={i,mode,x:e.clientX,y:e.clientY,start:{...f},r};window.addEventListener('pointermove',move);window.addEventListener('pointerup',end,{once:true})}
function move(e){if(!drag)return;const f=variant.fields[drag.i],dx=(e.clientX-drag.x)/drag.r.width*variant.page.width,dy=(e.clientY-drag.y)/drag.r.height*variant.page.height;if(drag.mode==='move'){f.x=mm(Math.max(0,Math.min(variant.page.width-f.w,drag.start.x+dx)));f.y=mm(Math.max(0,Math.min(variant.page.height-f.h,drag.start.y+dy)))}else{f.w=mm(Math.max(.5,Math.min(variant.page.width-f.x,drag.start.w+dx)));f.h=mm(Math.max(.5,Math.min(variant.page.height-f.y,drag.start.h+dy)))}dirty=true;render();validate()}
function end(){drag=null;window.removeEventListener('pointermove',move)}
function collision(a,b){return Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y))>.000001}
function validate(){const bad=new Set;variant.fields.forEach((a,i)=>variant.fields.slice(i+1).forEach((b,j)=>{if(collision(a,b)){bad.add(i);bad.add(i+1+j)}}));[...document.querySelectorAll('.box')].forEach((n,i)=>n.classList.toggle('invalid',bad.has(i)));$('save').disabled=bad.size>0;$('status').textContent=bad.size?'有 '+bad.size+' 个框互相遮挡，不能保存':(dirty?'未保存':'坐标有效');$('status').className='status '+(bad.size?'bad':'good')+(dirty?' dirty':'');return bad.size===0}
async function save(){if(!validate())return;const response=await fetch('/api/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({templateKey:variant.templateKey,variantKey:variant.variantKey,fields:variant.fields.map(({fieldPath,x,y,w,h})=>({fieldPath,x,y,w,h}))})});const out=await response.json();if(!response.ok){alert(out.error||'保存失败');return}dirty=false;state.variants[$('variant').selectedIndex]=structuredClone(variant);validate();$('status').textContent='已保存 '+out.fieldCount+' 个框'}
async function reset(){if(!confirm('撤销这个变体已保存的手工覆盖？需要重启编辑器后看到基础坐标。'))return;const response=await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({templateKey:variant.templateKey,variantKey:variant.variantKey})});const out=await response.json();if(!response.ok){alert(out.error||'撤销失败');return}alert('已撤销。请关闭并重新启动编辑器。')}
$('variant').onchange=e=>{if(dirty&&!confirm('当前变体未保存，仍要切换？')){e.target.value=state.variants.findIndex(v=>v.variantKey===variant.variantKey);return}showVariant(Number(e.target.value))};$('save').onclick=save;$('reset').onclick=reset;$('stage').onclick=()=>select(null);
['x','y','w','h'].forEach(k=>$(k).oninput=e=>{if(selected==null)return;variant.fields[selected][k]=mm(Number(e.target.value));dirty=true;render();validate()});
window.onkeydown=e=>{if(selected==null||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const step=e.shiftKey?1:.2,f=variant.fields[selected];if(e.key==='ArrowLeft')f.x=Math.max(0,mm(f.x-step));if(e.key==='ArrowRight')f.x=Math.min(variant.page.width-f.w,mm(f.x+step));if(e.key==='ArrowUp')f.y=Math.max(0,mm(f.y-step));if(e.key==='ArrowDown')f.y=Math.min(variant.page.height-f.h,mm(f.y+step));dirty=true;render();validate()};
window.onbeforeunload=()=>dirty?'当前坐标尚未保存':undefined;load();
</script></body></html>`;

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${host}:${port}`);
    if (request.method === 'GET' && url.pathname === '/') {
      const body = Buffer.from(html);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
      response.end(body);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/healthz') return json(response, 200, { ok: true });
    if (request.method === 'GET' && url.pathname === '/api/state') {
      return json(response, 200, { contractVersion: CONTRACT_VERSION, variants });
    }
    if (request.method === 'GET' && url.pathname === '/asset') {
      const variant = variants[Number(url.searchParams.get('index'))];
      if (!variant) return json(response, 404, { error: 'unknown variant' });
      const filePath = path.resolve(publicRoot, variant.imagePath.replace(/^[/\\]+/, ''));
      if (!inside(publicRoot, filePath) || !fs.existsSync(filePath)) return json(response, 404, { error: 'asset missing' });
      response.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      fs.createReadStream(filePath).pipe(response);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/save') return json(response, 200, saveVariant(await readBody(request)));
    if (request.method === 'POST' && url.pathname === '/api/reset') return json(response, 200, resetVariant(await readBody(request)));
    json(response, 404, { error: 'not found' });
  } catch (error) {
    json(response, Number(error.status || 500), { error: error.message, collisions: error.collisions || [] });
  }
});

server.listen(port, host, () => {
  console.log(`Sample coordinate editor: http://${host}:${port}`);
});
