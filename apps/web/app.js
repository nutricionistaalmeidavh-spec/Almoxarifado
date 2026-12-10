import { createKeyboardBarcodeScanner, findProductByBarcode, scanBarcodePhoto } from './barcode.js';
import { mountPurchaseReceipts } from './receipt-ui.js';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

const $ = (selector) => document.querySelector(selector);
const money = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const number = new Intl.NumberFormat('pt-BR',{maximumFractionDigits:3});
const esc = (value) => String(value ?? '').replace(/[&<>"']/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token = sessionStorage.getItem('almox-token') || '';
let authMode = 'login';
let selectedInventoryId = null;
let editingProductId = null;
let latestRevision = null;
let polling = false;
let state = {dashboard:{},categories:[],suppliers:[],warehouses:[],products:[],balances:[],movements:[],inventories:[],purchaseRequests:[],purchaseOrders:[],receipts:[],costCenters:[],projects:[],departments:[],reservations:[],lots:[],serials:[],transitTransfers:[],priceHistory:[],users:[],user:null};

const PURCHASE_ERRORS_PT_BR = {
  QUOTE_REQUIRED: 'Registre uma cotação com o custo de cada produto para o fornecedor escolhido antes de aprovar ou gerar o pedido.',
  QUOTE_ITEMS_MISMATCH: 'A cotação precisa incluir todos os produtos e as quantidades da solicitação.',
  UNIT_COST_REQUIRED: 'Informe o custo unitário maior que zero para cada produto da cotação.',
  QUOTE_NOT_FOUND: 'A cotação selecionada não foi encontrada.',
  QUOTE_SUPPLIER_MISMATCH: 'A cotação informada pertence a outro fornecedor.',
  PURCHASE_NOT_APPROVED: 'Aprove a solicitação antes de gerar o pedido.',
  INVALID_PURCHASE_STATUS: 'Esta ação não está disponível para a situação atual da solicitação.',
  APPROVAL_REQUIRED: 'Esta compra exige aprovação adicional de acordo com as regras configuradas.',
  INVALID_INPUT: 'Verifique os campos obrigatórios e os valores informados.'
};
function localApiMessage(body,status){
  const code=typeof body?.error==='string'?body.error:'';
  if(PURCHASE_ERRORS_PT_BR[code])return PURCHASE_ERRORS_PT_BR[code];
  const raw=typeof body?.message==='string'?body.message:'';
  if(/^(não |falha |erro |informe |selecione |verifique |senha |usuário )/i.test(raw))return raw;
  return `Não foi possível concluir a operação. Verifique os dados ou contate o suporte (código: ${esc(code||status)}).`;
}

async function request(path, options = {}, { publicRequest = false } = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !(options.body instanceof Blob) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (!publicRequest && token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path,{...options,headers});
  const type = response.headers.get('content-type') || '';
  const body = type.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    if (response.status === 423 && !publicRequest) showLicense('Licença inativa ou expirada. Solicite a liberação à ArtiSys.');
    else if (response.status === 401 && !publicRequest) showAuth('login');
    throw new Error(localApiMessage(body,response.status));
  }
  return body;
}

function flash(message, error = false) {
  $('#message').innerHTML = `<div class="notice ${error?'error':''}">${error?'Erro: ':''}${esc(message)}</div>`;
  setTimeout(()=>{ $('#message').innerHTML=''; },3500);
}
function authMessage(message,error=false){$('#auth-message').innerHTML=`<div class="notice ${error?'error':''}">${esc(message)}</div>`;}
function table(headers, rows) {
  if (!rows?.length) return '<div class="empty">Nenhum registro.</div>';
  return `<table><thead><tr>${headers.map(([,label])=>`<th>${esc(label)}</th>`).join('')}</tr></thead><tbody>${rows.map((row)=>`<tr>${headers.map(([key])=>`<td>${row[key] && typeof row[key] === 'object' && Object.hasOwn(row[key], 'html') ? row[key].html : esc(row[key] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function product(id){return state.products.find((item)=>item.id===id);} function warehouse(id){return state.warehouses.find((item)=>item.id===id);} function supplier(id){return state.suppliers.find((item)=>item.id===id);}
function option(items,labelFn){return items.filter((x)=>x.active!==false).map((item)=>`<option value="${esc(item.id)}">${esc(labelFn(item))}</option>`).join('');}
function setOptions(selector, html, blank = true){const el=$(selector);if(el)el.innerHTML=(blank?'<option value="">—</option>':'')+html;}

function updatePurchaseGuidance(){
  const form=$('#purchase-action-form');
  const request=state.purchaseRequests.find(item=>item.id===form.elements.requestId.value);
  const action=form.elements.action.value;
  const supplierId=form.elements.supplierId.value;
  const costField=$('#purchase-unit-cost-field');
  const costs=$('#purchase-unit-cost-inputs');
  costField.hidden=action!=='quote';
  if(action==='quote'&&request){
    costs.innerHTML=request.items.map((item,index)=>`<label class="field">${esc(product(item.productId)?.name||item.productId)} — ${number.format(item.quantity)} unidade(s)<input name="unitCost_${index}" type="number" min="0.01" step="0.01" required placeholder="Custo unitário (R$)"></label>`).join('');
  }else costs.innerHTML='';
  const selectedQuote=request?.quotes?.find(quote=>quote.supplierId===supplierId);
  let guidance='Selecione uma solicitação de compra para continuar.';
  if(request){
    if(action==='quote')guidance=request.status==='APPROVED'?'Esta solicitação já estava aprovada. Registre a cotação para recuperá-la; será necessário aprovar novamente.':'Informe o custo de cada item e registre a cotação antes da aprovação.';
    if(action==='approve')guidance=request.quotes?.length?'Confirme a aprovação da solicitação com a cotação cadastrada.':'Registre primeiro uma cotação com os custos de todos os produtos.';
    if(action==='order')guidance=request.status!=='APPROVED'?'A solicitação precisa estar aprovada para gerar o pedido.':selectedQuote?'Cotação encontrada. Você pode gerar o pedido deste fornecedor.':'Não há cotação para este fornecedor. Escolha Registrar cotação e informe os custos antes de gerar o pedido.';
  }
  $('#purchase-guidance').textContent=guidance;
}
function refreshSelects(){
  const productOptions=option(state.products,(p)=>`${p.sku} — ${p.name}`); const warehouseOptions=option(state.warehouses,(w)=>w.name); const supplierOptions=option(state.suppliers,(s)=>s.name);
  for(const selector of ['#movement-product','#purchase-product','#reservation-product','#advanced-product','#lot-product','#serial-product','#transit-product','#cost-product'])setOptions(selector,productOptions,selector==='#cost-product'?false:true);
  for(const selector of ['#movement-warehouse','#movement-target','#inventory-warehouse','#purchase-warehouse','#reservation-warehouse','#advanced-warehouse','#lot-warehouse','#serial-warehouse','#transit-source','#transit-target'])setOptions(selector,warehouseOptions,selector==='#movement-target');
  setOptions('#product-category',option(state.categories,(c)=>c.name)); setOptions('#product-supplier',supplierOptions);
  const selectedSupplier=$('#purchase-supplier').value;
  setOptions('#purchase-supplier',supplierOptions);
  if([...$('#purchase-supplier').options].some(option=>option.value===selectedSupplier))$('#purchase-supplier').value=selectedSupplier;
  setOptions('#movement-cost-center',option(state.costCenters,(x)=>`${x.code} — ${x.name}`)); setOptions('#movement-project',option(state.projects,(x)=>`${x.code} — ${x.name}`)); setOptions('#movement-department',option(state.departments,(x)=>`${x.code} — ${x.name}`));
  setOptions('#serial-lot',option(state.lots,(x)=>`${x.code} — ${product(x.productId)?.name||x.productId}`));
  const previousRequest=$('#purchase-request').value;
  const availableRequests=state.purchaseRequests.filter(r=>['REQUESTED','QUOTED','APPROVED'].includes(r.status));
  setOptions('#purchase-request',availableRequests.map(r=>`<option value="${esc(r.id)}">${esc(({REQUESTED:'Solicitada',QUOTED:'Cotada',APPROVED:'Aprovada'})[r.status])} — ${esc(r.id.slice(0,8))}</option>`).join(''));
  if(availableRequests.some(r=>r.id===previousRequest))$('#purchase-request').value=previousRequest;
  updatePurchaseGuidance();
}

function render(){
  $('#metric-products').textContent=state.dashboard.products??0; $('#metric-units').textContent=number.format(state.dashboard.totalUnits??0); $('#metric-low').textContent=state.dashboard.lowStock??0; $('#metric-value').textContent=money.format(state.dashboard.totalValue??0);
  $('#current-user').textContent=state.user?`${state.user.name} · ${state.user.role}`:'';
  const systemNav=document.querySelector('[data-view="sistema"]'); if(systemNav) systemNav.hidden=state.user?.role!=='ADMIN';
  const movements=state.movements.map((m)=>({date:new Date(m.occurredAt).toLocaleString('pt-BR'),type:m.type,product:product(m.productId)?.name||m.productId,warehouse:warehouse(m.warehouseId)?.name||m.warehouseId,quantity:number.format(m.quantity),after:number.format(m.after),context:[state.costCenters.find(x=>x.id===m.costCenterId)?.name,state.projects.find(x=>x.id===m.projectId)?.name].filter(Boolean).join(' / ')}));
  $('#recent-movements').innerHTML=table([['date','Data'],['type','Tipo'],['product','Produto'],['quantity','Qtd.'],['after','Saldo']],movements.slice(0,5));
  $('#movements-table').innerHTML=table([['date','Data'],['type','Tipo'],['product','Produto'],['warehouse','Depósito'],['quantity','Qtd.'],['after','Saldo'],['context','Centro/obra']],movements);
  const totals=new Map(); for(const b of state.balances)totals.set(b.productId,(totals.get(b.productId)||0)+b.quantity);
  const canManageProducts=['ADMIN','ALMOXARIFE'].includes(state.user?.role);
  $('#products-table').innerHTML=table(
    [['sku','SKU'],['name','Produto'],['actions','Ações'],['status','Situação'],['barcode','Código'],['stock','Estoque'],['min','Mín.'],['target','Alvo'],['cost','Custo méd.']],
    state.products.map((p)=>({
      sku:p.sku,barcode:p.barcode||'',name:p.name,stock:number.format(totals.get(p.id)||0),
      min:number.format(p.minStock||0),target:number.format(p.targetStock||0),
      cost:money.format(p.avgCost??p.unitCost??0),
      status:p.active===false?'Inativo':'Ativo',
      actions:{html:canManageProducts?`<div class="product-actions" role="group" aria-label="Ações de ${esc(p.name)}"><button class="btn secondary" type="button" data-product-action="edit" data-id="${esc(p.id)}">Editar</button><button class="btn secondary" type="button" data-product-action="toggle" data-id="${esc(p.id)}">${p.active===false?'Reativar':'Desativar'}</button><button class="btn secondary product-delete" type="button" data-product-action="delete" data-id="${esc(p.id)}">Excluir</button></div>`:'—'}
    }))
  );
  $('#inventories-table').innerHTML=state.inventories.length?`<table><thead><tr><th>Início</th><th>Depósito</th><th>Status</th><th>Itens</th><th></th></tr></thead><tbody>${state.inventories.map((i)=>`<tr><td>${esc(new Date(i.startedAt).toLocaleString('pt-BR'))}</td><td>${esc(warehouse(i.warehouseId)?.name||i.warehouseId)}</td><td>${esc(i.status)}</td><td>${esc(i.productCount)}</td><td>${i.status==='OPEN'?`<button class="btn secondary open-inventory" data-id="${esc(i.id)}">Abrir</button>`:''}</td></tr>`).join('')}</tbody></table>`:'<div class="empty">Nenhum inventário.</div>';
  document.querySelectorAll('.open-inventory').forEach((b)=>b.addEventListener('click',()=>loadInventory(b.dataset.id)));
  $('#purchases-table').innerHTML=table([['request','Solicitação'],['status','Status'],['supplier','Fornecedor'],['total','Total'],['action','Ação']],state.purchaseOrders.map((o)=>({request:o.requestId.slice(0,8),status:o.status,supplier:supplier(o.supplierId)?.name||o.supplierId,total:money.format(o.total||0),action:{html:['ORDERED','PARTIALLY_RECEIVED'].includes(o.status)?`<button class="btn secondary receive-order" data-id="${esc(o.id)}">Conferir recebimento</button>`:''}})));
  document.querySelectorAll('.receive-order').forEach((b)=>b.addEventListener('click',()=>purchaseReceipts.open(b.dataset.id)));
  $('#cost-centers-table').innerHTML=table([['code','Código'],['name','Nome']],state.costCenters); $('#projects-table').innerHTML=table([['code','Código'],['name','Nome']],state.projects); $('#departments-table').innerHTML=table([['code','Código'],['name','Nome']],state.departments);
  const advancedRows=[...state.reservations.map((r)=>({kind:'Reserva',ref:r.reference||r.id.slice(0,8),product:product(r.productId)?.name||r.productId,status:r.status,action:{html:r.status==='ACTIVE'?`<button class="btn secondary reservation-consume" data-id="${esc(r.id)}">Consumir</button> <button class="btn secondary reservation-release" data-id="${esc(r.id)}">Liberar</button>`:''}})),...state.transitTransfers.map((t)=>({kind:'Trânsito',ref:t.id.slice(0,8),product:product(t.productId)?.name||t.productId,status:t.status,action:{html:t.status==='IN_TRANSIT'?`<button class="btn secondary transit-receive" data-id="${esc(t.id)}">Receber</button>`:''}}))];
  $('#advanced-table').innerHTML=table([['kind','Tipo'],['ref','Referência'],['product','Produto'],['status','Status'],['action','Ação']],advancedRows);
  document.querySelectorAll('.reservation-consume').forEach((b)=>b.addEventListener('click',()=>reservationAction(b.dataset.id,'consume'))); document.querySelectorAll('.reservation-release').forEach((b)=>b.addEventListener('click',()=>reservationAction(b.dataset.id,'release'))); document.querySelectorAll('.transit-receive').forEach((b)=>b.addEventListener('click',()=>receiveTransit(b.dataset.id)));
  const reportRows=[]; for(const p of state.products){const matches=state.balances.filter((b)=>b.productId===p.id);if(!matches.length)reportRows.push({sku:p.sku,product:p.name,warehouse:'-',quantity:'0',value:money.format(0)});for(const b of matches)reportRows.push({sku:p.sku,product:p.name,warehouse:warehouse(b.warehouseId)?.name||b.warehouseId,quantity:number.format(b.quantity),value:money.format(b.quantity*(p.avgCost??p.unitCost??0))});}
  $('#report-stock').innerHTML=table([['sku','SKU'],['product','Produto'],['warehouse','Depósito'],['quantity','Quantidade'],['value','Valor']],reportRows);
  $('#users-table').innerHTML=table([['name','Nome'],['login','Login'],['role','Perfil']],state.users||[]);
  if(state.user?.role==='ADMIN')for(const user of state.users||[]){if(user.active===false)continue;const button=document.createElement('button');button.type='button';button.className='btn secondary';button.textContent='Redefinir senha: '+user.login;button.addEventListener('click',()=>{const form=$('#password-reset-form');form.hidden=false;form.elements.userId.value=user.id;form.elements.password.value='';form.elements.password.focus();});$('#users-table').append(button);}
  refreshSelects();
}

async function reload(){state=await request('/api/bootstrap');latestRevision=state.revision;$('#connection-status').textContent='Servidor local conectado';render();}
function showLicense(message=''){token='';sessionStorage.removeItem('almox-token');$('#app-shell').hidden=true;$('#auth-screen').hidden=true;$('#license-screen').hidden=false;$('#license-message').textContent=message;}
function showAuth(mode='login'){$('#license-screen').hidden=true;authMode=mode;token='';sessionStorage.removeItem('almox-token');$('#app-shell').hidden=true;$('#auth-screen').hidden=false;$('#login-field').hidden=mode==='bootstrap';$('#forgot-password').hidden=mode==='bootstrap';$('#recovery-help').hidden=true;$('#auth-help').textContent=mode==='bootstrap'?'Primeiro acesso: defina a senha do administrador local.':'Entrar no sistema local';}
async function start(){try{const entitlement=await request('/api/license/status',{}, {publicRequest:true});if(entitlement.required&&!entitlement.active)return showLicense();$('#license-screen').hidden=true;const status=await request('/api/auth/status',{}, {publicRequest:true});if(status.needsBootstrap)return showAuth('bootstrap');if(!token)return showAuth('login');let me;try{me=await request('/api/auth/me');}catch{return showAuth('login');}state.user=me.user;$('#auth-screen').hidden=true;$('#app-shell').hidden=false;await reload();}catch(error){showLicense('Não foi possível verificar a licença local: '+error.message);}}

$('#license-form').addEventListener('submit',async(event)=>{event.preventDefault();const form=event.currentTarget;const body=Object.fromEntries(new FormData(form));const button=form.querySelector('button[type="submit"]');button.disabled=true;$('#license-message').textContent='Validando código...';try{await request('/api/license/activate',{method:'POST',body:JSON.stringify(body)},{publicRequest:true});await start();}catch(error){$('#license-message').textContent=error.message;}finally{button.disabled=false;}});

$('#forgot-password').addEventListener('click',()=>{$('#recovery-help').hidden=!$('#recovery-help').hidden;});
$('#password-reset-form').addEventListener('submit',async(e)=>{e.preventDefault();const form=e.currentTarget;const data=Object.fromEntries(new FormData(form));try{await request('/api/users/password',{method:'POST',body:JSON.stringify(data)});form.reset();form.hidden=true;if(data.userId===state.user?.id){showAuth('login');authMessage('Senha redefinida. Entre com a nova senha.');}else{await reload();flash('Senha redefinida.');}}catch(err){flash(err.message,true);}});
$('#auth-form').addEventListener('submit',async(e)=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));try{if(authMode==='bootstrap'){await request('/api/auth/bootstrap',{method:'POST',body:JSON.stringify({password:data.password})},{publicRequest:true});data.login='admin';}const session=await request('/api/auth/login',{method:'POST',body:JSON.stringify({login:data.login,password:data.password})},{publicRequest:true});token=session.token;sessionStorage.setItem('almox-token',token);state.user=session.user;$('#auth-screen').hidden=true;$('#app-shell').hidden=false;await reload();}catch(err){authMessage(err.message,true);}});
$('#logout').addEventListener('click',async()=>{try{await request('/api/auth/logout',{method:'POST'});}catch{}showAuth('login');});

function resetProductEditing(form=$('#product-form')){
  editingProductId=null;
  form.reset();
  form.elements.namedItem('unit').value='un';
  $('#product-save').textContent='Salvar produto';
  $('#product-cancel-edit').hidden=true;
}
async function submitCatalog(form,kind){
  const data=Object.fromEntries(new FormData(form));
  if(kind==='products')for(const key of ['minStock','targetStock','unitCost'])data[key]=Number(data[key]||0);
  const editing=kind==='products'&&editingProductId;
  const endpoint=editing?`/api/catalog/products/${encodeURIComponent(editingProductId)}`:`/api/catalog/${kind}`;
  const result=await request(endpoint,{method:editing?'PATCH':'POST',body:JSON.stringify(data)});
  state=result.bootstrap;
  if(kind==='products')resetProductEditing(form);
  else form.reset();
  render();
  flash(editing?'Material atualizado.':'Cadastro salvo.');
}
for(const [id,kind] of [['product-form','products'],['category-form','categories'],['supplier-form','suppliers'],['warehouse-form','warehouses']])$(`#${id}`).addEventListener('submit',(e)=>{e.preventDefault();submitCatalog(e.currentTarget,kind).catch((err)=>flash(err.message,true));});
$('#product-cancel-edit').addEventListener('click',()=>resetProductEditing());
$('#products-table').addEventListener('click',async(event)=>{
  const button=event.target.closest('button[data-product-action]');
  if(!button||!event.currentTarget.contains(button))return;
  const material=state.products.find(item=>item.id===button.dataset.id);
  if(!material)return flash('Material não encontrado.',true);
  const action=button.dataset.productAction;
  if(action==='edit'){
    editingProductId=material.id;
    const form=$('#product-form');
    for(const key of ['sku','barcode','name','unit','minStock','targetStock','unitCost','categoryId','supplierId']){
      const field=form.elements.namedItem(key);
      if(field)field.value=material[key]??'';
    }
    $('#product-save').textContent='Salvar alterações';
    $('#product-cancel-edit').hidden=false;
    form.scrollIntoView({behavior:'smooth',block:'start'});
    form.elements.namedItem('name').focus({preventScroll:true});
    return;
  }
  const endpoint=`/api/catalog/products/${encodeURIComponent(material.id)}`;
  if(action==='delete'&&!window.confirm(`Excluir permanentemente "${material.name}"? A exclusão somente será permitida sem saldo, histórico ou vínculos. Caso contrário, utilize Desativar.`))return;
  button.disabled=true;
  try{
    const result=await request(endpoint,action==='delete'?{method:'DELETE'}:{method:'PATCH',body:JSON.stringify({active:material.active===false})});
    state=result.bootstrap;
    if(editingProductId===material.id)resetProductEditing();
    render();
    flash(action==='delete'?'Material excluído.':material.active===false?'Material reativado.':'Material desativado.');
  }catch(error){flash(error.message,true);}
  finally{button.disabled=false;}
});


$('#movement-form').addEventListener('submit',async(e)=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));for(const key of ['costCenterId','projectId','departmentId'])if(!data[key])delete data[key];const payload={...data};if(data.type==='ADJUSTMENT')payload.newQuantity=Number(data.newQuantity);else payload.quantity=Number(data.quantity);try{const result=await request('/api/stock/movements',{method:'POST',body:JSON.stringify(payload)});state=result.bootstrap;render();flash('Movimentação registrada.');}catch(err){flash(err.message,true);}});
$('#inventory-start-form').addEventListener('submit',async(e)=>{e.preventDefault();try{const body=Object.fromEntries(new FormData(e.currentTarget));const result=await request('/api/inventories',{method:'POST',body:JSON.stringify(body)});state=result.bootstrap;render();await loadInventory(result.item.id);}catch(err){flash(err.message,true);}});
async function loadInventory(id){selectedInventoryId=id;const {items}=await request(`/api/inventories/${encodeURIComponent(id)}/counts`);$('#inventory-count-panel').hidden=false;$('#inventory-counts').innerHTML=`<table><thead><tr><th>Produto</th><th>Esperado</th><th>Final</th><th>Divergência</th><th></th></tr></thead><tbody>${items.map((item)=>`<tr><td>${esc(product(item.productId)?.name||item.productId)}</td><td>${number.format(item.expectedQuantity)}</td><td>${item.finalQuantity==null?'—':number.format(item.finalQuantity)}</td><td>${item.divergence==null?'—':number.format(item.divergence)}</td><td><form class="count-form" data-product="${esc(item.productId)}"><input name="quantity" type="number" min="0" step="0.001" required><button class="btn secondary">${item.countedQuantity==null?'Contar':'Recontar'}</button></form></td></tr>`).join('')}</tbody></table>`;document.querySelectorAll('.count-form').forEach((form)=>form.addEventListener('submit',async(e)=>{e.preventDefault();const current=items.find(x=>x.productId===form.dataset.product);const action=current.countedQuantity==null?'counts':'recount';const result=await request(`/api/inventories/${id}/${action}`,{method:'POST',body:JSON.stringify({productId:form.dataset.product,quantity:Number(new FormData(form).get('quantity'))})});state=result.bootstrap;render();await loadInventory(id);}));}
$('#close-inventory').addEventListener('click',async()=>{if(!selectedInventoryId)return;try{const result=await request(`/api/inventories/${selectedInventoryId}/close`,{method:'POST',body:'{}'});state=result.bootstrap;selectedInventoryId=null;$('#inventory-count-panel').hidden=true;render();}catch(err){flash(err.message,true);}});

$('#purchase-request-form').addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget));try{const result=await request('/api/purchases/requests',{method:'POST',body:JSON.stringify({warehouseId:d.warehouseId,items:[{productId:d.productId,quantity:Number(d.quantity)}],notes:d.notes})});state=result.bootstrap;render();flash('Solicitação criada.');}catch(err){flash(err.message,true);}});
$('#purchase-action-form').addEventListener('change',(e)=>{if(['requestId','supplierId','action'].includes(e.target.name))updatePurchaseGuidance();});
$('#purchase-action-form').addEventListener('submit',async(e)=>{
  e.preventDefault();
  const d=Object.fromEntries(new FormData(e.currentTarget));
  try{
    const current=state.purchaseRequests.find(r=>r.id===d.requestId);
    if(!current)throw new Error('Selecione uma solicitação de compra.');
    let result;
    if(d.action==='quote'){
      if(!d.supplierId)throw new Error('Selecione um fornecedor para registrar a cotação.');
      const items=current.items.map((item,index)=>({...item,unitCost:Number(d[`unitCost_${index}`])}));
      if(items.some(item=>!Number.isFinite(item.unitCost)||item.unitCost<=0))throw new Error('Informe o custo unitário maior que zero para cada produto.');
      result=await request(`/api/purchases/requests/${d.requestId}/quotes`,{method:'POST',body:JSON.stringify({supplierId:d.supplierId,items})});
    }else if(d.action==='approve'){
      result=await request(`/api/purchases/requests/${d.requestId}/approve`,{method:'POST',body:'{}'});
    }else{
      if(!d.supplierId)throw new Error('Selecione um fornecedor para gerar o pedido.');
      result=await request('/api/purchases/orders',{method:'POST',body:JSON.stringify({requestId:d.requestId,supplierId:d.supplierId})});
    }
    state=result.bootstrap;
    render();
    flash(d.action==='quote'?'Cotação registrada. Agora aprove a solicitação antes de gerar o pedido.':d.action==='approve'?'Solicitação aprovada. Selecione Gerar pedido para continuar.':'Pedido gerado com sucesso.');
  }catch(err){flash(err.message,true);}
});
const purchaseReceipts=mountPurchaseReceipts({getState:()=>state,request,onSaved:result=>{state=result.bootstrap;render();},notify:flash});

document.querySelectorAll('.management-form').forEach((form)=>form.addEventListener('submit',async(e)=>{e.preventDefault();try{const result=await request(`/api/management/${form.dataset.kind}`,{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))});state=result.bootstrap;render();form.reset();}catch(err){flash(err.message,true);}}));
$('#reservation-form').addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget));try{const result=await request('/api/advanced/reservations',{method:'POST',body:JSON.stringify({...d,quantity:Number(d.quantity)})});state=result.bootstrap;render();}catch(err){flash(err.message,true);}});
async function reservationAction(id,action){try{const result=await request(`/api/advanced/reservations/${id}/${action}`,{method:'POST',body:'{}'});state=result.bootstrap;render();}catch(err){flash(err.message,true);}}
$('#advanced-movement-form').addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget));try{const result=await request(`/api/advanced/${d.action}`,{method:'POST',body:JSON.stringify({...d,quantity:Number(d.quantity)})});state=result.bootstrap;render();}catch(err){flash(err.message,true);}});
$('#lot-form').addEventListener('submit',async(e)=>{e.preventDefault();try{const result=await request('/api/advanced/lots',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});state=result.bootstrap;render();e.currentTarget.reset();}catch(err){flash(err.message,true);}});
$('#serial-form').addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget));if(!d.lotId)delete d.lotId;try{const result=await request('/api/advanced/serials',{method:'POST',body:JSON.stringify(d)});state=result.bootstrap;render();e.currentTarget.reset();}catch(err){flash(err.message,true);}});
$('#transit-form').addEventListener('submit',async(e)=>{e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget));try{const result=await request('/api/advanced/transfers/dispatch',{method:'POST',body:JSON.stringify({...d,quantity:Number(d.quantity)})});state=result.bootstrap;render();}catch(err){flash(err.message,true);}});
async function receiveTransit(id){try{const result=await request(`/api/advanced/transfers/${id}/receive`,{method:'POST',body:'{}'});state=result.bootstrap;render();}catch(err){flash(err.message,true);}}

$('#load-replenishment').addEventListener('click',async()=>{try{const {items}=await request('/api/costs/replenishment');$('#replenishment-table').innerHTML=table([['product','Produto'],['warehouse','Depósito'],['available','Disponível'],['min','Mínimo'],['suggested','Sugerido'],['cost','Custo estimado']],items.map(i=>({product:product(i.productId)?.name||i.productId,warehouse:warehouse(i.warehouseId)?.name||i.warehouseId,available:number.format(i.available),min:number.format(i.minStock),suggested:number.format(i.suggestedQuantity),cost:money.format(i.estimatedUnitCost||0)})));}catch(err){flash(err.message,true);}});
$('#load-cost-history').addEventListener('click',async()=>{try{const id=$('#cost-product').value;const {items}=await request(`/api/costs/history?productId=${encodeURIComponent(id)}`);$('#cost-history-table').innerHTML=table([['date','Data'],['supplier','Fornecedor'],['cost','Custo'],['avg','Custo médio']],items.map(i=>({date:new Date(i.occurredAt).toLocaleString('pt-BR'),supplier:supplier(i.supplierId)?.name||'',cost:money.format(i.unitCost),avg:money.format(i.avgCost)})));}catch(err){flash(err.message,true);}});

$('#create-backup').addEventListener('click',async()=>{try{await request('/api/backups',{method:'POST',body:'{}'});await loadBackups();flash('Backup criado.');}catch(err){flash(err.message,true);}});
async function loadBackups(){try{const {items}=await request('/api/backups');$('#backups-table').innerHTML=table([['name','Arquivo'],['modified','Data'],['action','']],items.map(i=>({name:i.name,modified:new Date(i.modifiedAt).toLocaleString('pt-BR'),action:{html:`<button class="btn secondary restore-backup" data-name="${esc(i.name)}">Restaurar</button>`}})));document.querySelectorAll('.restore-backup').forEach(b=>b.addEventListener('click',async()=>{if(!confirm('Restaurar este backup? Um backup de segurança será criado antes.'))return;const result=await request('/api/backups/restore',{method:'POST',body:JSON.stringify({name:b.dataset.name})});state=result.bootstrap;render();await loadBackups();}));}catch(err){if(state.user?.role==='ADMIN')flash(err.message,true);}}
async function downloadAuthenticated(path,name){const response=await fetch(path,{headers:{Authorization:`Bearer ${token}`}});if(!response.ok)throw new Error((await response.json()).message||'Falha no download');const blob=await response.blob();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
$('#export-backup').addEventListener('click',()=>downloadAuthenticated('/api/backup/export','almoxarifado-export.json').catch(err=>flash(err.message,true)));
$('#import-backup').addEventListener('change',async(e)=>{const file=e.target.files?.[0];if(!file)return;try{const payload=JSON.parse(await file.text());const result=await request('/api/backup/import',{method:'POST',body:JSON.stringify(payload)});state=result.bootstrap;render();await loadBackups();flash('Base importada.');}catch(err){flash(err.message,true);}e.target.value='';});
$('#user-form').addEventListener('submit',async(e)=>{e.preventDefault();try{await request('/api/users',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)))});await reload();e.currentTarget.reset();flash('Usuário criado.');}catch(err){flash(err.message,true);}});

function selectScannedProduct(code){const p=findProductByBarcode(state.products,code);$('#scan-result').textContent=p?`${p.sku} — ${p.name}`:`Código ${code} não encontrado.`;if(p)$('#movement-product').value=p.id;}
$('#quick-barcode').addEventListener('keydown',(e)=>{if(e.key==='Enter'){e.preventDefault();selectScannedProduct(e.currentTarget.value.trim());e.currentTarget.select();}});const keyboardScanner=createKeyboardBarcodeScanner({onCode:selectScannedProduct});document.addEventListener('keydown',(e)=>{if(!['INPUT','TEXTAREA','SELECT'].includes(e.target?.tagName))keyboardScanner.handle(e);});$('#barcode-photo').addEventListener('change',async(e)=>{try{selectScannedProduct(await scanBarcodePhoto(e.currentTarget.files?.[0]));}catch(err){flash(err.message,true);}e.currentTarget.value='';});
function printable(title,html){const win=window.open('','_blank','noopener,noreferrer');if(!win)return flash('Permita pop-ups para imprimir.',true);win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{font-family:Arial;padding:24px}table{width:100%;border-collapse:collapse}th,td{padding:8px;border-bottom:1px solid #ddd;text-align:left}</style></head><body><h1>${esc(title)}</h1>${html}</body></html>`);win.document.close();setTimeout(()=>win.print(),100);}
$('#download-stock').addEventListener('click',()=>downloadAuthenticated('/api/reports/stock.csv','estoque.csv').catch(err=>flash(err.message,true)));$('#download-movements').addEventListener('click',()=>downloadAuthenticated('/api/reports/movements.csv','movimentacoes.csv').catch(err=>flash(err.message,true)));$('#print-stock').addEventListener('click',()=>printable('Posição de estoque',$('#report-stock').innerHTML));$('#print-labels').addEventListener('click',async()=>{try{const{items}=await request('/api/reports/labels');printable('Etiquetas',items.map(i=>`<div><strong>${esc(i.name)}</strong> — ${esc(i.barcode)}</div>`).join(''));}catch(err){flash(err.message,true);}});

document.querySelectorAll('.nav button').forEach((button)=>button.addEventListener('click',()=>{document.querySelectorAll('.nav button').forEach((b)=>b.classList.toggle('active',b===button));document.querySelectorAll('.view').forEach((v)=>v.classList.remove('active'));$(`#view-${button.dataset.view}`).classList.add('active');$('#page-title').textContent=button.textContent;if(button.dataset.view==='sistema')loadBackups();}));
window.addEventListener('almox-data-imported',()=>reload().catch(error=>flash(error.message,true)));
setInterval(async()=>{
  if(polling||!token||document.hidden)return;
  polling=true;
  try{
    const result=await request('/api/changes');
    if(result.revision!=null&&latestRevision!==null&&result.revision!==latestRevision){
      const focused=document.activeElement;
      if(focused&&['INPUT','TEXTAREA','SELECT'].includes(focused.tagName)){
        $('#connection-status').textContent='Novos dados disponíveis; atualize após concluir o formulário';
      }else await reload();
    }
  }catch{}finally{polling=false;}
},15000);
start();

async function loadNetworkAccess(){
  const feedback=$('#network-feedback'), links=$('#network-links'), button=$('#network-refresh');
  links.replaceChildren();
  if(state.user?.role!=='ADMIN'){feedback.textContent='Solicite o endereço ao administrador do sistema.';return;}
  if(!['localhost','127.0.0.1','[::1]'].includes(location.hostname)){feedback.textContent='Abra esta aba no computador principal para copiar o endereço.';return;}
  feedback.textContent='Procurando endereços na rede…';button.disabled=true;
  try{
    const result=await request('/api/network/access');
    if(!result.links.length){feedback.textContent='Nenhum endereço de rede privada encontrado. Conecte este PC ao Wi-Fi ou cabo da empresa e tente novamente.';return;}
    feedback.textContent='Endereço encontrado. Abra-o no outro aparelho para confirmar a conexão.';
    for(const item of result.links){
      const section=document.createElement('div');section.className='panel stack';
      const label=document.createElement('label');label.textContent=item.name;
      const field=document.createElement('input');field.type='text';field.readOnly=true;field.value=item.url;field.setAttribute('aria-label','Endereço de acesso');
      const copy=document.createElement('button');copy.type='button';copy.className='btn secondary';copy.textContent='Copiar link';
      copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(item.url);feedback.textContent='Link copiado! Envie para o outro computador.';}catch{field.focus();field.select();if(document.execCommand('copy'))feedback.textContent='Link copiado!';else feedback.textContent='Endereço selecionado. Pressione Ctrl+C para copiar.';}});
      section.append(label,field,copy);
      if(item.qr){const image=document.createElement('img');image.src=item.qr;image.alt='QR Code do endereço de acesso';image.width=144;image.height=144;section.append(image);}
      links.append(section);
    }
  }catch(error){feedback.textContent=error.message;}finally{button.disabled=false;}
}
$('#network-refresh').addEventListener('click',loadNetworkAccess);
document.querySelector('[data-settings-target="network"]').addEventListener('click',loadNetworkAccess);
