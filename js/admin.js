/* ================================================================
   Real Molinos 3 — Vistas de Administrador
   ================================================================ */

function escH(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

/* 'Mes Año' derivado de una fecha 'YYYY-MM-DD' — usado como valor de
   compatibilidad para payments.month en flujos donde el mes ya no se le pide
   al usuario (Cuota extraordinaria). Reutiliza _MONTH_NAMES (global, definido
   en app.js, cargado antes que este archivo). */
function _monthLabelFromDate(dateStr) {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? new Date(+m[1], +m[2]-1, +m[3]) : new Date(dateStr);
  return `${_MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}

/* DB.residents sin las cuentas de revisión de Google Play — usar esto (no
   DB.residents directo) en toda tabla, select o conteo que vea el admin. */
function visibleResidents() {
  return DB.residents.filter(r => !HIDDEN_REVIEW_EMAILS.includes(String(r.email||'').toLowerCase()));
}

/* ── DASHBOARD ─────────────────────────────────────────────── */
/* Filtro de fecha compartido por Dashboard e Ingresos/Egresos:
   from/to vacíos = sin límite en ese extremo. */
function inDateRange(dateStr, from, to) {
  if (!dateStr) return false;
  if (from && dateStr < from) return false;
  if (to   && dateStr > to)   return false;
  return true;
}

function txLedgerDate(p) {
  return p.approvedDate||p.approved_date||p.paymentDate||p.payment_date||p.sentDate||p.sent_date||'';
}

/* Remanente = balance acumulado (ingresos − egresos aprobados) de TODO lo
   anterior a `beforeDate` (exclusivo, 'YYYY-MM-DD'). Se calcula en Postgres
   (fn_remanente) en vez de sumar sobre DB.payments completo en memoria —
   evita que Finanzas/Reportes dependan de tener cargado TODO el histórico
   de pagos para sacar un solo número. */
async function calcRemanente(beforeDate) {
  if (!beforeDate) return 0;
  const client = window.SUPABASE?.client?.();
  if (!client) return 0;
  const { data, error } = await client.rpc('fn_remanente', { p_before_date: beforeDate });
  if (error) { console.error('fn_remanente failed', error); return 0; }
  return Number(data) || 0;
}

function firstDayOfCurrentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-01`;
}

/* Pobla un <select> de meses ('YYYY-MM') a partir de las fechas presentes
   en `ledger`, más reciente primero — se usa en Dashboard e Ingresos/Egresos. */
function populateMonthFilter(selectId, ledger, dateFn) {
  const sel = document.getElementById(selectId);
  if (!sel || sel.children.length > 1) return;
  const months = [...new Set(ledger.map(p=>String(dateFn(p)).slice(0,7)).filter(m=>/^\d{4}-\d{2}$/.test(m)))].sort().reverse();
  months.forEach(m=>{
    const [y,mo] = m.split('-');
    const label = new Date(+y,+mo-1,1).toLocaleDateString('es-MX',{month:'long',year:'numeric'});
    const o = document.createElement('option'); o.value=m; o.textContent=label.charAt(0).toUpperCase()+label.slice(1);
    sel.appendChild(o);
  });
}

function renderDashboard() {
  checkAndApplyLateFees().catch(e => console.warn('late-fee check', e));
  const month = document.getElementById('dashMonth')?.value || '';
  const hasFilter = !!month;

  const approvedAll = DB.payments.filter(p=>p.status==='approved');
  const approved    = hasFilter
    ? approvedAll.filter(p => String(p.approvedDate||p.approved_date||p.sentDate||p.sent_date||'').startsWith(month))
    : approvedAll;
  const totalIncome    = approved.filter(p=>p.type==='income').reduce((s,p)=>s+Number(p.amount||0),0);
  const totalExpense   = approved.filter(p=>p.type==='expense').reduce((s,p)=>s+Number(p.amount||0),0);
  const balance        = totalIncome - totalExpense;

  const approvedResidentsList = visibleResidents().filter(r=>r.status==='approved');
  const nonExemptRes   = approvedResidentsList.filter(r=>!r.exento_mantenimiento).length;
  const exemptCount    = approvedResidentsList.filter(r=>r.exento_mantenimiento).length;

  const currentMonthLabel = `${MONTHS_ES[new Date().getMonth()]} ${new Date().getFullYear()}`;
  const currentYearNum = new Date().getFullYear();
  const maintPaidCount = new Set(
    DB.payments.filter(p =>
      p.status==='approved' &&
      (p.category==='Mantenimiento' || !p.category) &&
      paymentCoversMonth(p, currentMonthLabel, currentYearNum)
    ).map(p => p.residentId || p.resident_id)
  ).size;

  populateMonthFilter('dashMonth', approvedAll, p=>p.approvedDate||p.approved_date||p.sentDate||p.sent_date||'');

  const area = document.getElementById('metricsArea');
  if (area) area.innerHTML = `
    <div class="metric"><div class="metric-label">Balance${hasFilter?' (filtrado)':' total'}</div><div class="metric-value" style="color:${balance>=0?'var(--navy)':'var(--c-red)'}">${fmt(balance)}</div></div>
    <div class="metric"><div class="metric-label">Ingresos${hasFilter?' (filtrado)':' totales'}</div><div class="metric-value">${fmt(totalIncome)}</div></div>
    <div class="metric"><div class="metric-label">Egresos${hasFilter?' (filtrado)':' totales'}</div><div class="metric-value">${fmt(totalExpense)}</div></div>
    <div class="metric"><div class="metric-label">Mantenimientos pagados</div><div class="metric-value">${maintPaidCount}/${nonExemptRes}</div><div class="metric-change">${exemptCount} exento(s)</div></div>`;

  renderCharts();

  const all = DB.payments
    .filter(p => !hasFilter || String(p.approvedDate||p.approved_date||p.sentDate||p.sent_date||'').startsWith(month))
    .map(p=>{
      const isResident = !!(p.residentId||p.resident_id);
      const descBase = p.description || (isResident ? (p.category==='Extraordinaria' ? 'Cuota extraordinaria' : 'Pago '+(p.month||''))+' — Depto '+(p.depto||'') : '—');
      const desc = p.provider ? `${p.provider} — ${descBase}` : descBase;
      const date = p.approvedDate||p.approved_date||p.sentDate||p.sent_date;
      const dispType = p.status==='pending' ? 'payment' : (p.status==='rejected' ? 'payment' : p.type);
      return { date, desc, type:dispType, amount:p.amount, status:p.status };
    });
  all.sort((a,b)=>new Date(b.date)-new Date(a.date));
  const ra = document.getElementById('recentActivity');
  if (ra) ra.innerHTML = all.slice(0,8).map(r=>`<tr>
    <td>${fmtDate(r.date)}</td><td>${r.desc}</td>
    <td><span class="badge ${r.type==='income'?'badge-income':r.type==='expense'?'badge-expense':'badge-pending'}">${r.type==='income'?'Ingreso':r.type==='expense'?'Egreso':'Pago'}</span></td>
    <td style="font-weight:500;color:${r.type==='income'?'var(--navy)':r.type==='payment'?'var(--slate)':'var(--c-red)'}">${r.type==='income'?'+':r.type==='payment'?'':'−'}${fmt(r.amount)}</td>
    <td><span class="badge ${r.status==='approved'?'badge-approved':r.status==='pending'?'badge-pending':'badge-rejected'}">${r.status==='approved'?'Aprobado':r.status==='pending'?'Pendiente':'Rechazado'}</span></td>
  </tr>`).join('');
}

function renderCharts() {
  const approved = DB.payments.filter(p=>p.status==='approved');
  const txDate = p => p.approvedDate||p.approved_date||'';
  const allMonthNames = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];

  const years = [...new Set(approved.map(p=>String(txDate(p)).slice(0,4)).filter(y=>/^\d{4}$/.test(y)))];
  const currentYear = String(new Date().getFullYear());
  if (!years.includes(currentYear)) years.push(currentYear);
  years.sort();

  function halfHasData(year, half) {
    const startMonth = half === 1 ? 0 : 6;
    return approved.some(p => {
      const m = String(txDate(p)).match(/^(\d{4})-(\d{2})/);
      if (!m || m[1] !== year) return false;
      const monthIdx = Number(m[2]) - 1;
      return monthIdx >= startMonth && monthIdx < startMonth + 6;
    });
  }

  const options = [];
  years.forEach(y => {
    [1, 2].forEach(half => {
      if (halfHasData(y, half)) {
        options.push({
          value: `${y}-${half}`,
          label: half === 1 ? `${y} (Ene-Jun)` : `${y} (Jul-Dic)`,
        });
      }
    });
  });
  // Siempre incluir el semestre actual aunque no tenga datos, para que el
  // filtro nunca quede vacío en un dashboard recién estrenado.
  const today = new Date();
  const currentHalf = today.getMonth() < 6 ? 1 : 2;
  const currentValue = `${currentYear}-${currentHalf}`;
  if (!options.some(o => o.value === currentValue)) {
    options.push({ value: currentValue, label: currentHalf === 1 ? `${currentYear} (Ene-Jun)` : `${currentYear} (Jul-Dic)` });
  }
  options.sort((a, b) => a.value.localeCompare(b.value));

  const yearSel = document.getElementById('chartFlowYear');
  if (yearSel && yearSel.children.length === 0) {
    options.forEach(o => { const opt = document.createElement('option'); opt.value = o.value; opt.textContent = o.label; yearSel.appendChild(opt); });
    yearSel.value = currentValue;
  }
  const [selYear, selHalf] = (yearSel?.value || currentValue).split('-');
  const startIdx = selHalf === '1' ? 0 : 6;

  const monthNames = allMonthNames.slice(startIdx, startIdx + 6);
  const mKeys = monthNames.map((_,i)=>`${selYear}-${String(startIdx+i+1).padStart(2,'0')}`);
  const incomes  = mKeys.map(m=>approved.filter(p=>p.type==='income' &&String(txDate(p)).startsWith(m)).reduce((s,p)=>s+Number(p.amount||0),0));
  const expenses = mKeys.map(m=>approved.filter(p=>p.type==='expense'&&String(txDate(p)).startsWith(m)).reduce((s,p)=>s+Number(p.amount||0),0));
  if (chartFlow) chartFlow.destroy();
  const ctx1 = document.getElementById('chartFlow');
  if (ctx1) chartFlow = new Chart(ctx1, {
    type:'bar',
    data:{labels:monthNames, datasets:[
      {label:'Ingresos', data:incomes,  backgroundColor:'rgba(200,154,43,0.3)', borderColor:'var(--gold)', borderWidth:2, borderRadius:4},
      {label:'Egresos',  data:expenses, backgroundColor:'rgba(139,32,32,0.2)',  borderColor:'var(--c-red)',  borderWidth:2, borderRadius:4}
    ]},
    options:{responsive:true, maintainAspectRatio:false,
      plugins:{legend:{labels:{font:{size:11}, color:'#3F4750'}}},
      scales:{x:{grid:{display:false}}, y:{grid:{color:'rgba(0,0,0,0.04)'}, ticks:{callback:v=>'$'+(v/1000).toFixed(0)+'k'}}}
    }
  });
}

/* ── RESIDENTS ─────────────────────────────────────────────── */
function renderResidents() {
  const search  = (document.getElementById('searchResident')?.value||'').toLowerCase();
  const pending = visibleResidents().filter(r=>r.status==='pending');
  const all     = visibleResidents().filter(r=>(r.name||'').toLowerCase().includes(search)||String(r.depto||'').toLowerCase().includes(search));
  const pb = document.getElementById('pendingBadge');
  if (pb) pb.textContent = pending.length;

  document.getElementById('tblPendingResidents').innerHTML = pending.map(r=>`<tr>
    <td style="font-weight:500">${r.name}</td><td><strong>${r.depto||'—'}</strong></td>
    <td>${r.email||'—'}</td><td>${r.phone||'—'}</td><td>${r.createdAt||r.created_at?fmtDate(r.createdAt||r.created_at):'—'}</td>
    <td style="display:flex;gap:6px">
      <button class="btn btn-success btn-sm" onclick="approveResident('${r.id}')">✓ Autorizar</button>
      <button class="btn btn-danger btn-sm"  onclick="rejectResident('${r.id}')">✕ Rechazar</button>
    </td></tr>`).join('')||'<tr><td colspan="6" style="text-align:center;color:var(--mist);padding:1.5rem">Sin solicitudes pendientes ✓</td></tr>';

  document.getElementById('tblAllResidents').innerHTML = all.map(r=>`<tr>
    <td style="font-weight:500">${r.name}</td><td><strong>${r.depto||'—'}</strong></td>
    <td><span class="badge ${r.status==='approved'?'badge-approved':r.status==='pending'?'badge-pending':'badge-rejected'}">${r.status==='approved'?'Autorizado':r.status==='pending'?'Pendiente':'Rechazado'}</span></td>
    <td>${r.email||'—'}</td><td>${r.phone||'—'}</td>
    <td style="display:flex;gap:6px">
      <button class="btn btn-secondary btn-sm" onclick="editResidentModal('${r.id}')">Editar</button>
      <button class="btn btn-danger btn-sm"    onclick="deleteResident('${r.id}')">Eliminar</button>
    </td></tr>`).join('')||'<tr><td colspan="6" style="text-align:center;color:var(--mist);padding:1.5rem">Sin resultados</td></tr>';
  updatePendingCounts();
}

async function approveResident(id) {
  const r = DB.residents.find(r=>r.id===id);
  if (!r) return;
  try {
    await window.SUPABASE.update('users', id, { depto_status: 'approved' });
    // "Confirm email" sigue activado en Supabase Auth a propósito — la
    // confirmación de correo siempre la hace el administrador, al mismo
    // tiempo que autoriza el depto, no se confirma sola al registrarse.
    const client = window.SUPABASE?.client?.();
    if (client) {
      const { error: confirmError } = await client.rpc('confirm_user_email', { p_user_id: id });
      if (confirmError) console.warn('No se pudo confirmar el correo automáticamente', confirmError);
    }
    r.status = 'approved';
    const u = DB.users.find(u=>u.id===id);
    if (u) { u.depto_status='approved'; u.deptoStatus='approved'; }
    renderResidents();
    showToast('✓ Residente '+r.name+' autorizado — Depto '+r.depto);
  } catch(e) {
    console.error('Supabase approve failed', e);
    showToast('Error al guardar en Supabase: '+(e?.message||e),'error');
  }
}

async function rejectResident(id) {
  const r = DB.residents.find(r=>r.id===id);
  if (!r) return;
  try {
    await window.SUPABASE.update('users', id, { depto_status: 'rejected' });
    r.status = 'rejected';
    const u = DB.users.find(u=>u.id===id);
    if (u) { u.depto_status='rejected'; u.deptoStatus='rejected'; }
    renderResidents();
    showToast('Residente rechazado', 'error');
  } catch(e) {
    console.error('Supabase reject failed', e);
    showToast('Error al guardar en Supabase: '+(e?.message||e),'error');
  }
}

async function deleteResident(id) {
  if (!confirm('¿Eliminar este usuario?')) return;
  try {
    const client = window.SUPABASE?.client?.();
    if (!client) throw new Error('Sin conexión a Supabase');
    // Borra perfil + cuenta de Auth juntos (RPC security definer) para que
    // la persona eliminada no pueda seguir iniciando sesión sin perfil.
    const { error } = await client.rpc('delete_resident_complete', { p_user_id: id });
    if (error) throw error;
    DB.users     = DB.users.filter(u=>u.id!==id);
    DB.residents = DB.residents.filter(r=>r.id!==id);
    renderResidents();
    showToast('Usuario eliminado');
  } catch(e) {
    console.error('Supabase delete failed', e);
    showToast('Error al eliminar en Supabase: '+(e?.message||e),'error');
  }
}

function editResidentModal(id) {
  const r = DB.residents.find(r=>r.id===id);
  if (!r) return;
  document.getElementById('editResId').value    = r.id;
  document.getElementById('editResName').value  = r.name  ||'';
  document.getElementById('editResEmail').value = r.email ||'';
  document.getElementById('editResPhone').value = r.phone ||'';
  document.getElementById('editResDepto').value = r.depto ||'';
  document.getElementById('editResStatus').value= r.status||'pending';
  document.getElementById('editResExento').checked = !!r.exento_mantenimiento;
  openModal('modalEditResident');
}

async function saveEditResident() {
  const id  = document.getElementById('editResId').value;
  const r   = DB.residents.find(r=>r.id===id);
  if (!r) return;
  const name   = document.getElementById('editResName').value.trim();
  const email  = document.getElementById('editResEmail').value.trim();
  const phone  = document.getElementById('editResPhone').value.trim();
  const depto  = document.getElementById('editResDepto').value.trim().toUpperCase().replace(/\s+/g,'');
  const status = document.getElementById('editResStatus').value;
  const exento = document.getElementById('editResExento').checked;
  try {
    await window.SUPABASE.update('users', id, { name, email, phone, depto, depto_status: status, exento_mantenimiento: exento });
    r.name=name; r.email=email; r.phone=phone; r.depto=depto; r.status=status; r.exento_mantenimiento=exento;
    const u = DB.users.find(u=>u.id===id);
    if (u) { u.name=name; u.email=email; u.phone=phone; u.depto=depto; u.depto_status=status; u.deptoStatus=status; u.exento_mantenimiento=exento; }
    closeModal('modalEditResident'); renderResidents(); showToast('Residente actualizado ✓');
  } catch(e) {
    console.error('Supabase update user failed', e);
    showToast('Error al guardar: '+(e?.message||e),'error');
  }
}

function openModalAddResident() {
  ['newResName','newResEmail','newResPhone','newResDepto'].forEach(i=>{const el=document.getElementById(i);if(el)el.value='';});
  openModal('modalAddResident');
}
async function saveNewResident() {
  const name   = document.getElementById('newResName').value.trim();
  const email  = document.getElementById('newResEmail').value.trim();
  const phone  = document.getElementById('newResPhone').value.trim();
  const depto  = document.getElementById('newResDepto').value.trim().toUpperCase().replace(/\s+/g,'');
  const status = document.getElementById('newResStatus').value;
  if (!name||!depto) { showToast('Nombre y departamento son requeridos','error'); return; }
  try {
    const sb = window.SUPABASE;
    if (sb && sb.config().hasKey) {
      const rows = await sb.insert('users', {
        name, email, phone, depto, role:'resident',
        depto_status: status, password_hash: ''
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (row) {
        const newUser = { ...row, deptoStatus: status, depto_status: status };
        DB.users.push(newUser);
        if (typeof syncResidentsFromUsers === 'function') syncResidentsFromUsers();
      }
    }
  } catch(e) { console.warn('Supabase insert user failed',e); showToast('Error al agregar usuario','error'); return; }
  closeModal('modalAddResident'); renderResidents(); showToast('Residente '+name+' agregado ✓');
}

/* ── PAYMENTS / VOUCHERS (admin) ───────────────────────────── */
function renderPayments() {
  const depto     = document.getElementById('filterPayDepto')?.value||'';
  // Los cargos creados por el admin (multa/adeudo/cuota extraordinaria sin
  // comprobante) se gestionan en "Multas / Adeudos". El comprobante que sube el
  // residente para pagar uno de esos cargos trae voucher_url y sí se revisa aquí.
  const residentPays = DB.payments.filter(p => (p.residentId||p.resident_id) && !isFineChargeRecord(p));
  const pending   = residentPays.filter(p=>p.status==='pending');
  const all       = residentPays.filter(p=>p.status!=='rejected').filter(p=>!depto||p.depto===depto);
  const ppb = document.getElementById('payPendingBadge');
  if (ppb) ppb.textContent = pending.length;

  // Se reconstruye en cada render: incluye todos los residentes aprobados
  // (aunque aún no tengan pagos) más cualquier depto que aparezca en pagos.
  const deptoSel = document.getElementById('filterPayDepto');
  if (deptoSel) {
    const deptos = [...new Set([
      ...DB.residents.filter(r => r.status === 'approved').map(r => r.depto),
      ...residentPays.map(p => p.depto),
    ].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    deptoSel.innerHTML = '<option value="">Todos los deptos</option>' +
      deptos.map(d => `<option value="${escH(d)}">${escH(d)}</option>`).join('');
    deptoSel.value = deptos.includes(depto) ? depto : '';
  }

  document.getElementById('tblPendingPayments').innerHTML = pending.map(p=>`<tr>
    <td style="font-weight:500">${p.residentName||p.resident_name||'—'}</td>
    <td><strong>${p.depto||'—'}</strong></td><td>${paymentPeriodLabel(p)}</td>
    <td>${fmt(p.amount)}</td>
    <td>${p.paymentDate||p.payment_date?fmtDate(p.paymentDate||p.payment_date):'—'}</td>
    <td>${fmtDate(p.sentDate||p.sent_date)}</td>
    <td><button class="btn btn-secondary btn-sm" onclick="viewVoucher(${p.id})">Ver imagen</button></td>
    <td style="display:flex;gap:6px">
      <button class="btn btn-success btn-sm" onclick="approvePayment(${p.id})">✓ Aprobar</button>
      <button class="btn btn-danger btn-sm"  onclick="rejectPayment(${p.id})">✕ Rechazar</button>
      <button class="btn btn-danger btn-sm"  onclick="deletePayment(${p.id})">🗑 Eliminar</button>
    </td></tr>`).join('')||'<tr><td colspan="8" style="text-align:center;color:var(--mist);padding:1.5rem">Sin comprobantes pendientes ✓</td></tr>';

  document.getElementById('tblAllPayments').innerHTML = all.map(p=>`<tr>
    <td>${p.residentName||p.resident_name||'—'}</td><td>${p.depto||'—'}</td>
    <td>${paymentPeriodLabel(p)}</td><td>${fmt(p.amount)}</td>
    <td><span class="badge ${p.status==='approved'?'badge-approved':p.status==='pending'?'badge-pending':'badge-rejected'}">${p.status==='approved'?'Aprobado':p.status==='pending'?'Pendiente':'Rechazado'}</span></td>
    <td>${(p.receiptNum||p.receipt_num)?`<button class="btn btn-secondary btn-sm" onclick="showReceipt(${p.id})">${p.receiptNum||p.receipt_num}</button>`:'—'}</td>
    <td><button class="btn btn-danger btn-sm" onclick="deletePayment(${p.id})">🗑 Eliminar</button></td>
  </tr>`).join('');
  updatePendingCounts();
}

function openCashPaymentModal() {
  // Residentes autorizados ordenados por depto
  const sel = document.getElementById('cashResidentId');
  sel.innerHTML = visibleResidents()
    .filter(r => r.status === 'approved')
    .sort((a, b) => (a.depto||'').localeCompare(b.depto||''))
    .map(r => `<option value="${escH(r.id)}">${escH(r.depto)} — ${escH(r.name)}</option>`)
    .join('');
  document.getElementById('cashAmount').value = DB.settings?.defaultFee || 400;
  document.getElementById('cashDate').value   = new Date().toISOString().split('T')[0];
  document.getElementById('cashNotes').value  = '';
  document.getElementById('cashType').value   = 'Mantenimiento';
  document.getElementById('cashFineSection')?.classList.add('hidden');
  document.getElementById('cashFullYear').checked = false;
  document.getElementById('cashFullYearField')?.classList.remove('hidden');
  // Restablecer visibilidad del campo "Mes de pago" — se oculta cuando el
  // tipo es Extraordinaria (ver onCashTypeChange) y aquí siempre se reabre
  // el modal con el tipo por defecto (Mantenimiento).
  document.getElementById('cashMonthField')?.classList.remove('hidden');
  const cashMonthGrid = document.getElementById('cashMonthAmountGrid');
  if (cashMonthGrid) cashMonthGrid.style.gridTemplateColumns = '1fr 1fr';
  onCashFullYearChange();
  openModal('modalCashPayment');
}

function _populateCashMonthOptions() {
  const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const mSel = document.getElementById('cashMonth');
  const now = new Date();
  const opts = [];
  for (let i = 0; i < 13; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const label = MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    opts.push(`<option value="${label}"${i===0?' selected':''}>${label}</option>`);
  }
  mSel.innerHTML = opts.join('');
}

function _populateCashYearOptions() {
  const mSel = document.getElementById('cashMonth');
  const currentYear = new Date().getFullYear();
  mSel.innerHTML = [currentYear, currentYear + 1]
    .map(y => `<option value="${y}"${y===currentYear?' selected':''}>${y}</option>`)
    .join('');
}

function onCashTypeChange() {
  const type = document.getElementById('cashType').value;
  const section = document.getElementById('cashFineSection');
  const fullYearField = document.getElementById('cashFullYearField');
  const monthField = document.getElementById('cashMonthField');
  const monthGrid = document.getElementById('cashMonthAmountGrid');
  const hasLinkedCharge = type === 'Multa' || type === 'Adeudo';
  const isExtraordinaria = type === 'Extraordinaria';

  // "Cargo pendiente a saldar" solo aplica a Multa/Adeudo — una cuota
  // extraordinaria no se vincula a un cargo previamente creado en este flujo.
  // Reseteamos el select oculto en CUALQUIER cambio de tipo (no solo cuando
  // se repuebla para Multa/Adeudo) para no arrastrar un cargo vinculado de
  // un tipo de pago anterior si el admin cambia el tipo sin cerrar el modal.
  const linkedFineSel = document.getElementById('cashLinkedFineId');
  if (linkedFineSel) linkedFineSel.value = '';
  if (hasLinkedCharge) {
    section?.classList.remove('hidden');
    _populateCashFineSelect();
  } else {
    section?.classList.add('hidden');
  }

  // El registro de año completo solo aplica a mantenimiento mensual.
  if (hasLinkedCharge || isExtraordinaria) {
    fullYearField?.classList.add('hidden');
    document.getElementById('cashFullYear').checked = false;
    onCashFullYearChange();
  } else {
    fullYearField?.classList.remove('hidden');
  }

  // Una cuota extraordinaria no se vincula a un mes específico — el pago
  // queda registrado solo con la fecha de pago (#cashDate).
  monthField?.classList.toggle('hidden', isExtraordinaria);
  if (monthGrid) monthGrid.style.gridTemplateColumns = isExtraordinaria ? '1fr' : '1fr 1fr';
}

function onCashFullYearChange() {
  const fullYear = document.getElementById('cashFullYear').checked;
  document.getElementById('cashMonthLabel').textContent = fullYear ? 'Año' : 'Mes de pago';
  document.getElementById('cashAmountLabel').textContent = 'Monto ($)';
  if (fullYear) {
    _populateCashYearOptions();
  } else {
    _populateCashMonthOptions();
  }
}

function submitCashPayment() {
  if (document.getElementById('cashFullYear')?.checked) {
    saveCashPaymentFullYear();
  } else {
    saveCashPayment();
  }
}

function onCashResidentChange() {
  const type = document.getElementById('cashType')?.value;
  if (type === 'Multa' || type === 'Adeudo') _populateCashFineSelect();
}

function _populateCashFineSelect() {
  const residentId = document.getElementById('cashResidentId')?.value;
  const type = document.getElementById('cashType')?.value;
  const sel = document.getElementById('cashLinkedFineId');
  if (!sel) return;
  const fines = DB.payments.filter(p =>
    (p.resident_id === residentId || p.residentId === residentId) &&
    (p.category === 'Multa' || p.category === 'Adeudo') &&
    p.status === 'pending' &&
    (!type || p.category === type)
  );
  sel.innerHTML = '<option value="">— Pago independiente —</option>' +
    fines.map(f => `<option value="${escH(String(f.id))}">${escH(f.category)} — ${escH(f.month)} — $${Number(f.amount).toFixed(2)} — ${escH(f.description||'')}</option>`).join('');
}

async function saveCashPayment() {
  const residentId = document.getElementById('cashResidentId').value;
  const category   = document.getElementById('cashType')?.value || 'Mantenimiento';
  const isExtraordinaria = category === 'Extraordinaria';
  // Una cuota extraordinaria no se vincula a un mes específico — el campo
  // está oculto en el formulario (ver onCashTypeChange) y no se exige aquí.
  const month      = isExtraordinaria ? '' : document.getElementById('cashMonth').value;
  const amount     = parseFloat(document.getElementById('cashAmount').value);
  const payDate    = document.getElementById('cashDate').value;
  const notes      = document.getElementById('cashNotes').value.trim();
  const linkedFineId = document.getElementById('cashLinkedFineId')?.value || '';
  if (!residentId || !amount || !payDate || (!isExtraordinaria && !month)) {
    showToast('Completa todos los campos requeridos', 'error'); return;
  }
  if ((category === 'Multa' || category === 'Adeudo') && !linkedFineId) {
    showToast('Selecciona el cargo pendiente a saldar antes de registrar', 'error'); return;
  }
  const resident = DB.residents.find(r => r.id === residentId);
  if (!resident) { showToast('Residente no encontrado', 'error'); return; }

  const d = new Date(payDate + 'T12:00:00');
  const mm   = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  const receiptNum = `${yyyy}-${mm}-${resident.depto}`;
  const descMap = { Mantenimiento: 'Cuota mantenimiento', Multa: 'Multa', Adeudo: 'Adeudo', Extraordinaria: 'Cuota extraordinaria' };
  // La columna payments.month no se confirmó que acepte NULL — para
  // Extraordinaria se deriva un valor de compatibilidad a partir de la fecha
  // de pago en vez de pedirlo en el formulario (nunca se le muestra al
  // usuario ni se usa en el Concepto del recibo, ver buildReceiptHTML).
  const monthValue = isExtraordinaria ? _monthLabelFromDate(payDate) : month;
  const desc = isExtraordinaria
    ? `${descMap[category]||category} — Depto ${resident.depto}`
    : `${descMap[category]||category} ${monthValue} — Depto ${resident.depto}`;
  const today = new Date().toISOString().split('T')[0];

  const btn = document.querySelector('#modalCashPayment .btn-gold');
  if (btn) { btn.disabled = true; btn.textContent = 'Registrando...'; }

  try {
    const rows = await window.SUPABASE.insert('payments', {
      resident_id: residentId, resident_name: resident.name,
      depto: resident.depto, month: monthValue, amount,
      status: 'approved', type: 'income',
      description: desc, category,
      payment_date: payDate, approved_date: today,
      receipt_num: receiptNum,
      notes: notes || 'Pago en efectivo registrado por administración',
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) throw new Error('Sin respuesta del servidor');

    const p = {
      ...row,
      residentId: row.resident_id, residentName: row.resident_name,
      receiptNum: row.receipt_num, receiptUrl: null,
      paymentDate: row.payment_date, approvedDate: row.approved_date,
      hasVoucher: false,
    };
    DB.payments.push(p);

    // Notificar al residente
    try {
      const notifMsg = isExtraordinaria
        ? `Tu pago de ${descMap[category]} fue registrado por administración. Ya puedes descargar tu recibo (${receiptNum}).`
        : `Tu pago de ${monthValue} fue registrado por administración. Ya puedes descargar tu recibo (${receiptNum}).`;
      const notifRows = await window.SUPABASE.insert('notifications', {
        user_id: residentId,
        message: notifMsg,
        is_read: false,
      });
      const notifRow = Array.isArray(notifRows) ? notifRows[0] : notifRows;
      if (notifRow && typeof normalizeNotification === 'function') DB.notifications.push(normalizeNotification(notifRow));
    } catch(ne) { console.warn('No se pudo crear la notificación', ne); }

    // Si hay un cargo (multa/adeudo) vinculado, descontar el pago.
    // Defensa en profundidad: solo aplica para Multa/Adeudo, nunca para
    // Extraordinaria/Mantenimiento aunque linkedFineId trajera un valor
    // residual (no solo confiar en el reset de UI de onCashTypeChange).
    if (linkedFineId && (category === 'Multa' || category === 'Adeudo')) {
      await _applyPaymentToFine(linkedFineId, amount);
    }

    closeModal('modalCashPayment');
    renderPayments();
    renderFines();
    showToast('✓ Pago registrado — Recibo ' + receiptNum);
    showReceipt(p.id);

    // Generar y subir recibo a Storage
    try {
      const blob = await generateReceiptImageBlob(p);
      const url  = await uploadReceiptImage(p, blob);
      if (!url) throw new Error('uploadReceiptImage no devolvió URL');
      await window.SUPABASE.update('payments', p.id, { receipt_url: url });
      p.receiptUrl = url; p.receipt_url = url;
      if (typeof renderMyPayments === 'function') renderMyPayments();
      if (typeof renderVouchers === 'function') renderVouchers();
    } catch(ue) {
      console.error('No se pudo subir el recibo a Storage', ue);
      showToast('Pago registrado, pero no se pudo subir el recibo: ' + (ue?.message||ue), 'error');
    }
  } catch(e) {
    console.error('Error al registrar pago en efectivo', e);
    showToast('Error: ' + (e?.message||e), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Registrar y generar recibo'; }
  }
}

/* Registra los 12 meses de mantenimiento de un año de una sola vez (p.ej.
   residentes que pagan el año completo por adelantado) — mismo flujo que
   saveCashPayment() pero en lote, saltando los meses que ya estén pagados
   para no duplicarlos. */
async function saveCashPaymentFullYear() {
  const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const residentId = document.getElementById('cashResidentId').value;
  const monthSel   = document.getElementById('cashMonth').value;
  const monthlyAmount = parseFloat(document.getElementById('cashAmount').value);
  const payDate    = document.getElementById('cashDate').value;
  const notes      = document.getElementById('cashNotes').value.trim();
  if (!residentId || !monthSel || !monthlyAmount || !payDate) {
    showToast('Completa todos los campos requeridos', 'error'); return;
  }
  const resident = DB.residents.find(r => r.id === residentId);
  if (!resident) { showToast('Residente no encontrado', 'error'); return; }

  const year = monthSel;
  const today = new Date().toISOString().split('T')[0];

  // Un pago de año completo ya registrado es UNA fila llamada "Año completo
  // {year}" (covers_full_year=true) — nunca coincide con "{mes} {year}", así
  // que el check de meses de abajo no la detectaría. Sin este check, volver a
  // registrar el año completo insertaría una segunda fila y cobraría doble.
  const alreadyCoversFullYear = DB.payments.some(p =>
    (p.resident_id === residentId || p.residentId === residentId) &&
    p.coversFullYear && Number(p.periodYear) === Number(year)
  );
  if (alreadyCoversFullYear) {
    showToast(`Ese residente ya tiene el año ${year} pagado como registro único`, 'error'); return;
  }

  const alreadyPaidMonths = new Set(
    DB.payments.filter(p =>
      (p.resident_id === residentId || p.residentId === residentId) &&
      (p.category === 'Mantenimiento' || !p.category) &&
      p.status === 'approved'
    ).map(p => p.month)
  );
  const monthsToInsert = MONTHS.filter(m => !alreadyPaidMonths.has(`${m} ${year}`));
  if (!monthsToInsert.length) {
    showToast(`Ese residente ya tiene los 12 meses de ${year} pagados`, 'error'); return;
  }

  const btn = document.querySelector('#modalCashPayment .btn-gold');
  if (btn) { btn.disabled = true; btn.textContent = 'Registrando...'; }

  try {
    const totalAmount = monthlyAmount * monthsToInsert.length;
    const newRow = {
      resident_id: residentId, resident_name: resident.name,
      depto: resident.depto, month: `Año completo ${year}`, amount: totalAmount,
      status: 'approved', type: 'income',
      description: `Cuota mantenimiento año completo ${year} — Depto ${resident.depto}`,
      category: 'Mantenimiento',
      payment_date: payDate, approved_date: today,
      receipt_num: `${year}-ANUAL-${resident.depto}`,
      covers_full_year: true, period_year: Number(year),
      notes: notes || `Pago en efectivo (año completo ${year}, ${monthsToInsert.length} mes(es)) registrado por administración`,
    };

    const rows = await window.SUPABASE.insert('payments', newRow);
    const insertedRows = Array.isArray(rows) ? rows : [rows];
    if (!insertedRows.length) throw new Error('Sin respuesta del servidor');

    const insertedPayments = insertedRows.map(row => ({
      ...row,
      residentId: row.resident_id, residentName: row.resident_name,
      receiptNum: row.receipt_num, receiptUrl: null,
      paymentDate: row.payment_date, approvedDate: row.approved_date,
      coversFullYear: !!row.covers_full_year, periodYear: row.period_year ?? null,
      hasVoucher: false,
    }));
    DB.payments.push(...insertedPayments);

    try {
      const notifRows = await window.SUPABASE.insert('notifications', {
        user_id: residentId,
        message: `Se registró tu pago de mantenimiento del año ${year} (${monthsToInsert.length} mes(es)) por administración. Ya puedes ver tu recibo.`,
        is_read: false,
      });
      const notifRow = Array.isArray(notifRows) ? notifRows[0] : notifRows;
      if (notifRow && typeof normalizeNotification === 'function') DB.notifications.push(normalizeNotification(notifRow));
    } catch(ne) { console.warn('No se pudo crear la notificación', ne); }

    closeModal('modalCashPayment');
    renderPayments();
    showToast(`✓ Año ${year} registrado (${monthsToInsert.length} mes(es)) — generando recibo...`);

    for (const p of insertedPayments) {
      try {
        const blob = await generateReceiptImageBlob(p);
        const url  = await uploadReceiptImage(p, blob);
        if (!url) throw new Error('uploadReceiptImage no devolvió URL');
        await window.SUPABASE.update('payments', p.id, { receipt_url: url });
        p.receiptUrl = url; p.receipt_url = url;
      } catch(ue) {
        console.error('No se pudo subir el recibo de', p.month, ue);
      }
    }
    if (typeof renderMyPayments === 'function') renderMyPayments();
    if (typeof renderVouchers === 'function') renderVouchers();
    showToast(`✓ Recibo del año ${year} generado`);
  } catch(e) {
    console.error('Error al registrar el año completo', e);
    showToast('Error: ' + (e?.message||e), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Registrar y generar recibo'; }
  }
}

async function approvePayment(id) {
  const p = DB.payments.find(p=>p.id===id);
  if (!p) return;
  const today = new Date();
  const mm    = String(today.getMonth()+1).padStart(2,'0');
  const yyyy  = today.getFullYear();
  const approvedDate = today.toISOString().split('T')[0];
  const receiptNum   = `${yyyy}-${mm}-${p.depto||'XXX'}`;
  // Preservar la categoría original (Mantenimiento/Multa/Adeudo/Extraordinaria):
  // antes se forzaba a 'Mantenimiento' aquí mismo, lo que hacía que el chequeo
  // de abajo (multa/adeudo/extraordinaria) nunca se cumpliera y el cargo
  // vinculado jamás se descontara.
  const category = p.category || 'Mantenimiento';
  const descMap = { Mantenimiento: 'Cuota mantenimiento', Multa: 'Multa', Adeudo: 'Adeudo', Extraordinaria: 'Cuota extraordinaria' };
  // Extraordinaria no se vincula a un mes — p.month aquí es solo el valor de
  // compatibilidad derivado de la fecha de pago (ver savePayment/toDbPayment
  // en app.js), no algo elegido por el residente; no mostrarlo en el Concepto.
  const desc = category === 'Extraordinaria'
    ? `${descMap[category]||category} — Depto ${p.depto}`
    : `${descMap[category]||category} ${p.month} — Depto ${p.depto}`;

  try {
    await window.SUPABASE.update('payments', id, {
      status:'approved', approved_date:approvedDate, receipt_num:receiptNum,
      type:'income', description:desc, category
    });
    p.status = 'approved';
    p.approvedDate = approvedDate; p.approved_date = approvedDate;
    p.receiptNum = receiptNum; p.receipt_num = receiptNum;
    p.type = 'income'; p.description = desc; p.category = category;
  } catch(e) {
    console.error('Supabase approve payment failed', e);
    showToast('Error al aprobar el pago: '+(e?.message||e), 'error');
    return;
  }

  renderPayments();
  updatePendingCounts();

  // Si el comprobante aprobado corresponde a una multa/adeudo/extraordinaria, descontar del cargo pendiente
  if (category === 'Multa' || category === 'Adeudo' || category === 'Extraordinaria') {
    const rid = p.resident_id || p.residentId;
    const linkedFine = DB.payments.find(f =>
      String(f.id) !== String(id) &&
      (f.resident_id === rid || f.residentId === rid) &&
      f.category === category &&
      f.status === 'pending' &&
      !f.voucher_url && !f.voucherUrl
    );
    if (linkedFine) await _applyPaymentToFine(linkedFine.id, p.amount);
  }

  showToast('✓ Pago aprobado — Recibo '+receiptNum+' generado');

  // Generar y subir el recibo a Storage de inmediato, para que quede
  // disponible sin depender de que alguien lo abra/descargue manualmente.
  try {
    const blob = await generateReceiptImageBlob(p);
    const url  = await uploadReceiptImage(p, blob);
    if (!url) throw new Error('uploadReceiptImage no devolvió una URL');
    await window.SUPABASE.update('payments', id, { receipt_url: url });
    p.receiptUrl = url; p.receipt_url = url;
    if (typeof renderMyPayments === 'function') renderMyPayments();
    if (typeof renderVouchers === 'function') renderVouchers();
  } catch(e) {
    console.error('No se pudo pre-generar/subir el recibo a Storage', e);
    showToast('Recibo aprobado, pero no se pudo subir a Storage: '+(e?.message||e), 'error');
  }

  showReceipt(id);
}

async function rejectPayment(id) {
  const p = DB.payments.find(p=>p.id===id);
  if (!p) return;

  const voucherUrl = p.voucherUrl || p.voucher_url || null;
  const client = window.SUPABASE?.client?.();

  try {
    if (client && voucherUrl) {
      const marker = '/comprobantes/';
      const idx = voucherUrl.indexOf(marker);
      if (idx !== -1) {
        const path = decodeURIComponent(voucherUrl.slice(idx + marker.length));
        const { error: rmError } = await client.storage.from('comprobantes').remove([path]);
        if (rmError) console.warn('No se pudo eliminar la imagen del storage', rmError);
      }
    }

    await window.SUPABASE.update('payments', id, { status: 'rejected', voucher_url: null });
    p.status = 'rejected';
    p.voucherUrl = null; p.voucher_url = null;

    const residentId = p.residentId || p.resident_id;
    if (residentId) {
      try {
        const notifRows = await window.SUPABASE.insert('notifications', {
          user_id: residentId,
          message: `Tu comprobante de ${p.month||'el mes'} fue rechazado por administración. Sube un nuevo comprobante.`,
          is_read: false,
        });
        const notifRow = Array.isArray(notifRows) ? notifRows[0] : notifRows;
        if (notifRow) DB.notifications.push(normalizeNotification(notifRow));
      } catch(notifErr) {
        console.warn('No se pudo crear la notificación (¿existe la tabla notifications?)', notifErr);
      }
    }
  } catch(e) {
    console.error('Supabase reject payment failed', e);
    showToast('Error al rechazar el pago: '+(e?.message||e), 'error');
    return;
  }
  renderPayments(); showToast('Comprobante rechazado','error'); updatePendingCounts();
}

/* ── Helpers de storage compartidos ──────────────────────────── */
function storagePathFromUrl(url, marker) {
  const idx = url.indexOf(marker);
  if (idx === -1) return null;
  return decodeURIComponent(url.slice(idx + marker.length));
}
function extFromUrl(url, fallback) {
  const clean = (url||'').split('?')[0];
  const ext = clean.split('.').pop();
  return (ext && ext.length <= 4 && ext !== clean) ? ext : fallback;
}

/* ── DELETE PAYMENT (comprobante + recibo + ingreso vinculado) ── */
async function deletePayment(id, folderDepto) {
  const p = DB.payments.find(p=>p.id===id);
  if (!p) return;
  if (!confirm('¿Eliminar este registro de forma permanente? Se borrará el comprobante y el recibo (si aplica) del storage, y la fila de la tabla payments. Esta acción no se puede deshacer.')) return;

  const client      = window.SUPABASE?.client?.();
  const voucherUrl  = p.voucherUrl || p.voucher_url || null;
  const receiptUrl  = p.receiptUrl || p.receipt_url || null;

  try {
    if (client && voucherUrl) {
      const path = storagePathFromUrl(voucherUrl, '/comprobantes/');
      if (path) {
        const { data: rmData, error: rmError } = await client.storage.from('comprobantes').remove([path]);
        console.info('Eliminar comprobante storage', { path, rmData, rmError });
        if (rmError) throw new Error('No se pudo eliminar el comprobante del storage (ruta: '+path+'): '+(rmError.message||rmError));
        if (!rmData || rmData.length === 0) console.warn('Comprobante no encontrado en storage (ruta: '+path+'), continuando con eliminación del registro.');
      }
    }
    if (client && receiptUrl) {
      const path = storagePathFromUrl(receiptUrl, '/recibos/');
      if (path) {
        const { data: rmData, error: rmError } = await client.storage.from('recibos').remove([path]);
        console.info('Eliminar recibo storage', { path, rmData, rmError });
        if (rmError) throw new Error('No se pudo eliminar el recibo del storage (ruta: '+path+'): '+(rmError.message||rmError));
        if (!rmData || rmData.length === 0) console.warn('Recibo no encontrado en storage (ruta: '+path+'), continuando con eliminación del registro.');
      }
    }
    await window.SUPABASE.remove('payments', id);
  } catch(e) {
    console.error('Supabase delete payment failed', e);
    showToast('Error al eliminar el comprobante: '+(e?.message||e), 'error');
    return;
  }

  DB.payments  = DB.payments.filter(p=>p.id!==id);

  renderPayments();
  if (typeof renderVouchers === 'function') renderVouchers();
  if (typeof renderFinances === 'function') renderFinances();
  updatePendingCounts();

  const folderModalOpen = document.getElementById('modalFolder')?.classList.contains('open');
  if (folderModalOpen && folderDepto) openDeptoFolder(folderDepto);

  showToast('✓ Comprobante eliminado');
}

function viewVoucher(id) {
  const p = DB.payments.find(p=>p.id===id);
  if (!p) return;
  const imgUrl = p.voucherUrl||p.voucher_url||null;
  document.getElementById('voucherBody').innerHTML = `
    <div style="text-align:center;padding:1rem">
      ${imgUrl
        ?`<img src="${imgUrl}" alt="Comprobante" style="max-width:100%;max-height:400px;border-radius:8px;border:2px solid var(--gold)">`
        :`<div style="background:var(--c-bg);border-radius:var(--r-md);padding:2rem;margin-bottom:1rem">
            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="var(--mist)" stroke-width="1.5" style="margin:0 auto;display:block"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
            <div style="font-size:13px;color:var(--mist);margin-top:8px">Sin imagen adjunta</div>
           </div>`}
      <div style="margin-top:12px;text-align:left">
        <div style="font-size:13px;font-weight:600;color:var(--navy)">${p.residentName||p.resident_name||'—'} · Depto ${p.depto||'—'}</div>
        <div style="font-size:12px;color:var(--mist)">${p.month||'—'} · ${fmt(p.amount)} · Fecha pago: ${p.paymentDate||p.payment_date?fmtDate(p.paymentDate||p.payment_date):'—'} · Enviado: ${fmtDate(p.sentDate||p.sent_date)}</div>
      </div>
    </div>`;

  const buttons = [];
  if (imgUrl) buttons.push(`<button class="btn btn-secondary" id="btnDownloadVoucher">⬇ Descargar</button>`);
  if (p.status === 'pending' && currentUser?.role === 'admin') {
    buttons.push(`<button class="btn btn-danger btn-sm" onclick="rejectPayment(${id});closeModal('modalViewVoucher')">✕ Rechazar</button>`);
    buttons.push(`<button class="btn btn-gold" onclick="approvePayment(${id});closeModal('modalViewVoucher')">✓ Aprobar y generar recibo</button>`);
  }
  buttons.push(`<button class="btn btn-primary" onclick="closeModal('modalViewVoucher')">Cerrar</button>`);
  document.getElementById('voucherFoot').innerHTML = buttons.join('');

  if (imgUrl) {
    const btn = document.getElementById('btnDownloadVoucher');
    const ext = (imgUrl.split('?')[0].split('.').pop() || 'jpg').slice(0,4);
    const filename = `comprobante-${(p.depto||'SIN-DEPTO')}-${(p.month||'')}`.replace(/\s+/g,'_') + '.' + ext;
    btn.onclick = async () => {
      btn.disabled = true; const orig = btn.textContent; btn.textContent = '⬇ Descargando...';
      try { await downloadUrlAsFile(imgUrl, filename); }
      catch(e) { console.error('No se pudo descargar el comprobante', e); showToast('No se pudo descargar el comprobante','error'); }
      finally { btn.disabled = false; btn.textContent = orig; }
    };
  }

  openModal('modalViewVoucher');
}

/* ── VOUCHERS BY FOLDER (organized by depto) ───────────────── */
function renderVouchers() {
  const today = new Date();
  const day = today.getDate();
  const btn = document.getElementById('btnDownloadCleanup');
  if (btn) {
    const inWindow = (day >= 10 && day <= 15) || pendingCleanupBlock();
    btn.disabled = !inWindow;
    btn.style.opacity = inWindow ? '1' : '0.5';
    btn.title = inWindow ? '' : 'Solo disponible del día 10 al 15 del mes';
  }

  const area = document.getElementById('vouchersArea');
  if (!area) return;

  // Group by depto — excluye multas/adeudos sin recibo (aún pendientes de pago)
  const byDepto = {};
  DB.payments.filter(p => (p.residentId||p.resident_id) && !((p.category==='Multa'||p.category==='Adeudo'||p.category==='Extraordinaria') && !(p.receiptNum||p.receipt_num))).forEach(p => {
    const d = p.depto||'SIN-DEPTO';
    if (!byDepto[d]) byDepto[d] = [];
    byDepto[d].push(p);
  });

  area.innerHTML = `
    <div class="alert alert-gold" style="margin-bottom:1.5rem">
      📥 <strong>Descarga y limpieza total (modo prueba).</strong> Todos los comprobantes aprobados guardados se descargarán en un ZIP y luego se eliminarán automáticamente al usar "Descargar y limpiar".
    </div>
    <div class="folder-grid">
      ${Object.entries(byDepto).sort(([a],[b])=>a.localeCompare(b)).map(([depto,pays])=>`
        <div class="folder-item" onclick="openDeptoFolder('${depto}')">
          <div class="folder-icon">📁</div>
          <div class="folder-name">Depto ${depto}</div>
          <div class="folder-count">${pays.length} archivo${pays.length!==1?'s':''}</div>
        </div>`).join('')}
    </div>`;
}

function openDeptoFolder(depto) {
  const pays = DB.payments.filter(p => (p.residentId||p.resident_id) && (p.depto||'SIN-DEPTO')===depto && !((p.category==='Multa'||p.category==='Adeudo'||p.category==='Extraordinaria') && !(p.receiptNum||p.receipt_num)));
  document.getElementById('folderTitle').textContent = 'Depto ' + depto;
  document.getElementById('folderBody').innerHTML = `
    <table style="width:100%">
      <thead><tr><th>Archivo</th><th>Mes</th><th>Monto</th><th>Estado</th><th>Acciones</th></tr></thead>
      <tbody>
        ${pays.map(p=>{
          const today=new Date();
          const mm=String(today.getMonth()+1).padStart(2,'0');
          const yyyy=today.getFullYear();
          const recName  = p.receiptNum||p.receipt_num ? (p.receiptNum||p.receipt_num) : '—';
          const compName = recName!=='—' ? recName+'-C' : '—';
          return `<tr>
            <td><div style="font-size:12px;font-family:monospace">${recName}</div><div style="font-size:11px;color:var(--mist)">${compName}</div></td>
            <td>${p.month||'—'}</td><td>${fmt(p.amount)}</td>
            <td><span class="badge ${p.status==='approved'?'badge-approved':p.status==='pending'?'badge-pending':'badge-rejected'}">${p.status==='approved'?'Aprobado':p.status==='pending'?'Pendiente':'Rechazado'}</span></td>
            <td style="display:flex;gap:4px">
              ${p.voucherUrl||p.voucher_url?`<button class="btn btn-secondary btn-sm" onclick="viewVoucher(${p.id})">Ver</button>`:''}
              ${p.receiptNum||p.receipt_num?`<button class="btn btn-gold btn-sm" onclick="showReceipt(${p.id})">Recibo</button>`:''}
              <button class="btn btn-danger btn-sm" onclick="deletePayment(${p.id},'${depto}')">🗑</button>
            </td>
          </tr>`;
        }).join('')||'<tr><td colspan="5" style="text-align:center;color:var(--mist);padding:1rem">Sin archivos</td></tr>'}
      </tbody>
    </table>`;
  openModal('modalFolder');
}

/* ── DOWNLOAD & AUTO-CLEANUP ────────────────────────────────── */
const PAYMENTS_CSV_COLUMNS = [
  'resident_name','depto','month','amount','status','type',
  'description','category','sent_date','payment_date',
  'approved_date','receipt_num'
];

function csvEscape(v) {
  return '"' + String(v ?? '').replace(/"/g,'""') + '"';
}

async function downloadAndCleanup() {
  if (typeof JSZip === 'undefined') {
    showToast('No se pudo cargar la librería de ZIP (JSZip)','error');
    return;
  }

  const today = new Date();

  // Todos los comprobantes aprobados de residentes guardados actualmente
  const toArchive = DB.payments.filter(p =>
    (p.residentId||p.resident_id) && p.status === 'approved'
  );

  if (toArchive.length === 0) {
    showToast('No hay comprobantes aprobados para archivar','error');
    return;
  }

  const dateLabel  = today.toISOString().split('T')[0];
  const folderName = `Reporte-Comprobantes-${dateLabel}`;

  showToast('Generando ZIP, esto puede tardar unos segundos…');

  try {
    const zip  = new JSZip();
    const root = zip.folder(folderName);

    const csvLines = [PAYMENTS_CSV_COLUMNS.join(',')];
    for (const p of toArchive) {
      csvLines.push(PAYMENTS_CSV_COLUMNS.map(col => csvEscape(p[col])).join(','));
    }
    root.file('ReporteMensual.csv', csvLines.join('\n'));

    for (const p of toArchive) {
      const depto       = p.depto || 'SIN-DEPTO';
      const deptoFolder = root.folder(depto);
      const recNum      = p.receiptNum||p.receipt_num || `pago-${p.id}`;
      const voucherUrl  = p.voucherUrl||p.voucher_url || null;

      if (voucherUrl) {
        try {
          const blob = await (await fetch(voucherUrl)).blob();
          deptoFolder.file(`${recNum}-comprobante.${extFromUrl(voucherUrl,'jpg')}`, blob);
        } catch(e) { console.warn('No se pudo descargar comprobante para el ZIP', p.id, e); }
      }
      try {
        // Siempre se regenera en lugar de reusar receipt_url cacheado, para
        // no archivar una imagen vieja generada con un template desactualizado.
        const blob = await generateReceiptImageBlob(p);
        deptoFolder.file(`${recNum}-recibo.jpg`, blob);
      } catch(e) { console.warn('No se pudo obtener el recibo para el ZIP', p.id, e); }
    }

    const zipBlob = await zip.generateAsync({ type:'blob' });
    downloadBlob(zipBlob, `${folderName}.zip`);
  } catch(e) {
    console.error('Error generando el ZIP', e);
    showToast('Error al generar el ZIP: '+(e?.message||e),'error');
    return;
  }

  // Limpieza real: solo borra los archivos en storage (comprobantes + recibos)
  // y limpia receipt_url/voucher_url — la fila de payments se conserva.
  // Se hace en lotes (un remove() por bucket, un update() por todos los ids)
  // en vez de una llamada de red por cada comprobante — con 50 comprobantes
  // antes eran ~100-150 round-trips secuenciales, ahora son 3.
  const client = window.SUPABASE?.client?.();
  const failedIds = new Set();

  const voucherEntries = toArchive
    .map(p => ({ id: p.id, path: storagePathFromUrl(p.voucherUrl||p.voucher_url||'', '/comprobantes/') }))
    .filter(e => e.path);
  const receiptEntries = toArchive
    .map(p => ({ id: p.id, path: storagePathFromUrl(p.receiptUrl||p.receipt_url||'', '/recibos/') }))
    .filter(e => e.path);

  async function removeBatch(bucket, entries) {
    if (!client || entries.length === 0) return;
    const { error } = await client.storage.from(bucket).remove(entries.map(e => e.path));
    if (error) {
      console.error(`Storage ${bucket} (batch) failed`, error);
      entries.forEach(e => failedIds.add(e.id));
    }
    // Sin error, un path ausente en `data` es un archivo que ya no existía en
    // storage: se limpia su URL igual, si no la fila quedaría "pendiente" siempre.
  }
  await removeBatch('comprobantes', voucherEntries);
  await removeBatch('recibos', receiptEntries);

  const clearedIds = toArchive.map(p => p.id).filter(id => !failedIds.has(id));
  if (client && clearedIds.length) {
    const { error } = await client.from('payments').update({ receipt_url: null, voucher_url: null }).in('id', clearedIds);
    if (error) {
      console.error('No se pudo limpiar las filas de payments (batch)', error);
      clearedIds.length = 0;
    } else {
      const clearedSet = new Set(clearedIds);
      toArchive.forEach(p => {
        if (clearedSet.has(p.id)) {
          p.receiptUrl = null; p.receipt_url = null;
          p.voucherUrl = null; p.voucher_url = null;
        }
      });
    }
  }

  renderVouchers();
  if (typeof renderPayments === 'function') renderPayments();
  if (typeof renderFinances === 'function') renderFinances();
  if (typeof renderMyPayments === 'function') renderMyPayments();
  updatePendingCounts();
  enforceCleanupBlock();

  if (clearedIds.length === toArchive.length) {
    showToast(`✓ ZIP descargado — ${clearedIds.length} comprobantes/recibos eliminados del storage (las filas se conservan)`);
  } else {
    showToast(`ZIP descargado — ${clearedIds.length} de ${toArchive.length} limpiados (revisa la consola)`,'error');
  }
}

/* ── FINANCES (ledger completo: pagos de residentes + movimientos manuales) ── */
async function renderFinances() {
  const month = document.getElementById('filterFinMonth')?.value||'';
  const type  = document.getElementById('filterFinType')?.value||'';
  const ledger = DB.payments.filter(p=>p.status==='approved');
  const txDateFilter = p => p.approvedDate||p.approved_date||p.paymentDate||p.payment_date||'';
  const filtered = ledger.filter(p=>
    (!type||p.type===type) &&
    (!month || String(txDateFilter(p)).startsWith(month))
  );
  const totalIn  = filtered.filter(p=>p.type==='income').reduce((s,p)=>s+Number(p.amount||0),0);
  const totalEx  = filtered.filter(p=>p.type==='expense').reduce((s,p)=>s+Number(p.amount||0),0);
  const remanente = await calcRemanente(month ? month+'-01' : firstDayOfCurrentMonth());
  const fm = document.getElementById('finMetrics');
  if (fm) fm.innerHTML = `
    <div class="metric"><div class="metric-label">Remanente mes anterior</div><div class="metric-value" style="color:${remanente>=0?'var(--navy)':'var(--c-red)'}">${fmt(remanente)}</div></div>
    <div class="metric"><div class="metric-label">Ingresos filtrados</div><div class="metric-value" style="color:var(--navy)">${fmt(totalIn)}</div></div>
    <div class="metric"><div class="metric-label">Egresos filtrados</div><div class="metric-value" style="color:var(--c-red)">${fmt(totalEx)}</div></div>
    <div class="metric"><div class="metric-label">Balance</div><div class="metric-value" style="color:${totalIn-totalEx>=0?'var(--navy)':'var(--c-red)'}">${fmt(totalIn-totalEx)}</div></div>`;

  populateMonthFilter('filterFinMonth', ledger, txDateFilter);

  const txDate = p => p.approvedDate||p.approved_date||p.paymentDate||p.payment_date;
  const tf = document.getElementById('tblFinances');
  if (tf) tf.innerHTML = filtered.sort((a,b)=>new Date(txDate(b))-new Date(txDate(a))).map(p=>{
    const isResident = !!(p.residentId||p.resident_id);
    const concepto  = p.description || (isResident ? 'Cuota mantenimiento '+(p.month||'')+' — Depto '+(p.depto||'') : '—');
    const proveedor = p.provider || (isResident ? (p.residentName||p.resident_name||'—') : '—');
    const ref  = p.reference || p.receiptNum || p.receipt_num || '—';
    return `<tr>
    <td>${fmtDate(txDate(p))}</td><td>${proveedor}</td><td>${concepto}</td>
    <td><span class="badge ${p.type==='income'?'badge-income':'badge-expense'}">${p.type==='income'?'Ingreso':'Egreso'}</span></td>
    <td style="font-weight:500;color:${p.type==='income'?'var(--navy)':'var(--c-red)'}">${p.type==='income'?'+':'−'}${fmt(p.amount)}</td>
    <td style="color:var(--mist)">${ref}</td>
    <td style="display:flex;gap:4px">
      <button class="btn btn-secondary btn-sm" onclick="editTransactionModal(${p.id})">Editar</button>
      <button class="btn btn-danger btn-sm" onclick="deletePayment(${p.id})">Eliminar</button>
    </td>
  </tr>`;}).join('')||'<tr><td colspan="7" style="text-align:center;color:var(--mist);padding:1.5rem">Sin transacciones</td></tr>';
}

function editTransactionModal(id) {
  const p = DB.payments.find(p=>p.id===id);
  if (!p) return;
  const isResident = !!(p.residentId||p.resident_id);
  document.getElementById('editTransId').value       = p.id;
  document.getElementById('editTransDate').value     = p.approvedDate||p.approved_date||p.paymentDate||p.payment_date||'';
  document.getElementById('editTransType').value     = p.type==='expense' ? 'expense' : 'income';
  document.getElementById('editTransProvider').value = p.provider || '';
  document.getElementById('editTransAmount').value   = p.amount || '';
  document.getElementById('editTransDesc').value     = p.description || (isResident ? 'Cuota mantenimiento '+(p.month||'')+' — Depto '+(p.depto||'') : '');
  document.getElementById('editTransCat').value      = p.category || '';
  document.getElementById('editTransRef').value      = p.reference || '';
  document.getElementById('editTransNotes').value    = p.notes || '';
  openModal('modalEditTransaction');
}

async function saveEditTransaction() {
  const id     = Number(document.getElementById('editTransId').value);
  const p      = DB.payments.find(p=>p.id===id);
  if (!p) return;
  const date     = document.getElementById('editTransDate').value;
  const type     = document.getElementById('editTransType').value;
  const provider = document.getElementById('editTransProvider').value.trim();
  const amount   = parseFloat(document.getElementById('editTransAmount').value);
  const desc     = document.getElementById('editTransDesc').value.trim();
  const cat      = document.getElementById('editTransCat').value.trim();
  const ref      = document.getElementById('editTransRef').value.trim();
  const notes    = document.getElementById('editTransNotes').value.trim();
  if (!date||!amount||!desc) { showToast('Completa fecha, monto y concepto','error'); return; }

  const updates = {
    type, amount, description:desc, category:cat, provider, reference:ref, notes,
    approved_date: date
  };
  try {
    await window.SUPABASE.update('payments', id, updates);
    Object.assign(p, updates, { approvedDate:date });
  } catch(e) {
    console.error('No se pudo guardar la transacción', e);
    showToast('Error al guardar: '+(e?.message||e),'error');
    return;
  }
  closeModal('modalEditTransaction'); renderFinances(); renderDashboard();
  showToast('✓ Transacción actualizada');
}

function openModalTransaction(type) {
  document.getElementById('transType').value = type;
  document.getElementById('transModalTitle').textContent = type==='income'?'Nuevo ingreso':'Nuevo egreso';
  document.getElementById('transDate').value = new Date().toISOString().split('T')[0];
  ['transAmount','transDesc','transRef','transNotes'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  openModal('modalTransaction');
}

async function saveTransaction() {
  const type   = document.getElementById('transType').value;
  const date   = document.getElementById('transDate').value;
  const amount = parseFloat(document.getElementById('transAmount').value);
  const desc   = document.getElementById('transDesc').value.trim();
  const cat    = document.getElementById('transCat').value;
  const ref    = document.getElementById('transRef').value.trim();
  const notes  = document.getElementById('transNotes').value.trim();
  if (!date||!amount||!desc) { showToast('Completa fecha, monto y descripción','error'); return; }
  const rec = { type, date, amount, description:desc, category:cat, reference:ref, notes };
  try {
    const sb = window.SUPABASE;
    const rows = await sb.insert('payments', toDbTransaction(rec));
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (row) DB.payments.push(normalizePayment(row));
  } catch(e) {
    console.error('Supabase insert transaction failed', e);
    showToast('Error al guardar: '+(e?.message||e),'error');
    return;
  }
  closeModal('modalTransaction'); renderFinances(); renderDashboard();
  showToast((type==='income'?'Ingreso':'Egreso')+' registrado: '+fmt(amount));
}

/* ── IMPORT CSV ─────────────────────────────────────────────── */
function openModalImport() {
  const fileEl = document.getElementById('txFile');
  const pasteEl = document.getElementById('txPaste');
  const labelEl = document.getElementById('txFileLabel');
  if (fileEl) fileEl.value = '';
  if (pasteEl) pasteEl.value = '';
  if (labelEl) labelEl.textContent = 'Seleccionar .csv';
  openModal('modalImport');
}

function normalizeImportType(raw) {
  const t = (raw||'').trim().toLowerCase();
  if (['ingreso','ingresos','income','in'].includes(t)) return 'income';
  if (['egreso','egresos','expense','gasto','out'].includes(t)) return 'expense';
  return '';
}

function parseDelimitedRow(line, delim) {
  if (delim === '\t') return line.split('\t');
  const out = []; let cur = ''; let inQuotes = false;
  for (let i=0; i<line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') { if (line[i+1] === '"') { cur += '"'; i++; } else inQuotes = false; }
      else cur += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delim) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function normalizeImportDate(raw) {
  raw = (raw||'').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(raw)) {
    const [y,m,d] = raw.split('-');
    return `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
  }
  const slash = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (slash) {
    // Excel exporta como MES/DÍA/AÑO (EE.UU.) la mayoría de las veces.
    // Si el primer número no puede ser mes (>12), se interpreta al revés
    // (DÍA/MES/AÑO) en vez de generar una fecha inválida.
    let [, a, b, y] = slash;
    let month = parseInt(a,10), day = parseInt(b,10);
    if (month > 12 && day <= 12) { const t = month; month = day; day = t; }
    if (month > 12 || day > 31) return '';
    return `${y}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
  }
  const parsed = new Date(raw);
  return isNaN(parsed) ? '' : parsed.toISOString().split('T')[0];
}

async function doImportTransactions() {
  const fileEl  = document.getElementById('txFile');
  const pasteEl = document.getElementById('txPaste');
  let lines, delim;
  if (fileEl?.files?.[0]) {
    const text = await fileEl.files[0].text();
    lines = text.trim().split('\n'); delim = ',';
  } else if (pasteEl?.value.trim()) {
    lines = pasteEl.value.trim().split('\n'); delim = '\t';
  } else {
    showToast('Selecciona un archivo o pega los datos','error'); return;
  }

  let failed = 0;
  const records = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const [dateRaw, typeRaw, provider, concept, amountRaw] = parseDelimitedRow(line, delim).map(c=>(c||'').trim());
    const date = normalizeImportDate(dateRaw);
    const type = normalizeImportType(typeRaw);
    if (!date && i === 0) continue; // encabezado (fecha,tipo,proveedor,concepto,monto)
    const amount = parseFloat(String(amountRaw||'').replace(/[^0-9.\-]/g,''));
    if (!date || !type || !concept || !amount) { failed++; continue; }
    records.push({ type, date, amount, description:concept,
      category: type==='income' ? 'Ingresos importados' : 'Egresos importados',
      provider, reference:'', notes:'' });
  }

  // Un solo INSERT con todas las filas en vez de uno por línea — con un CSV
  // de 100+ transacciones esto evita 100+ round-trips secuenciales.
  let imported = 0;
  if (records.length) {
    try {
      const rows = await window.SUPABASE.insert('payments', records.map(toDbTransaction));
      const rowsArr = Array.isArray(rows) ? rows : (rows ? [rows] : []);
      rowsArr.forEach(row => DB.payments.push(normalizePayment(row)));
      imported = rowsArr.length;
      failed += records.length - rowsArr.length;
    } catch(e) {
      console.error('Import transacciones (batch) failed', e);
      failed += records.length;
    }
  }
  closeModal('modalImport'); renderFinances(); renderDashboard();
  showToast(`${imported} transacciones importadas${failed?` (${failed} con error, revisa formato de fecha/tipo/monto)`:''} ✓`, failed && !imported ? 'error' : 'success');
}

function exportCSV() {
  const ledger = DB.payments.filter(p=>p.status==='approved');
  const headers='Fecha,Descripción,Proveedor,Tipo,Categoría,Monto,Referencia,Notas';
  const txDate = p => p.approvedDate||p.approved_date||p.paymentDate||p.payment_date||'';
  const rows = ledger.map(p=>{
    const isResident = !!(p.residentId||p.resident_id);
    const desc = p.description || (isResident ? 'Cuota mantenimiento '+(p.month||'')+' — Depto '+(p.depto||'') : '');
    const cat  = p.category || (isResident ? 'Mantenimiento' : '');
    const ref  = p.reference || p.receiptNum || p.receipt_num || '';
    return `${txDate(p)},"${desc}","${p.provider||''}",${p.type},${cat},${p.amount},${ref},"${p.notes||''}"`;
  });
  const csv=[headers,...rows].join('\n');
  const blob=new Blob([csv],{type:'text/csv'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
  a.download=`finanzas-rm3-${new Date().toISOString().split('T')[0]}.csv`; a.click();
  showToast('CSV exportado ✓');
}

/* ── REPORTS ────────────────────────────────────────────────── */
/* Antes esto filtraba DB.residents/DB.payments completos en memoria — ahora
   el remanente, los totales del mes y el estado de cobro por residente se
   calculan en Postgres (fn_remanente/fn_month_totals/fn_resident_report),
   así esta vista no depende de tener el histórico completo de pagos cargado. */
async function renderReports() {
  const monthStart = firstDayOfCurrentMonth();
  const today = new Date();
  const monthLabel = today.toLocaleDateString('es-MX', { month: 'long' }) + ' ' + today.getFullYear();

  const client = window.SUPABASE?.client?.();
  let remanente = 0, ingresosMes = 0, egresosMes = 0, rows = [];
  if (client) {
    try {
      const [remRes, totalsRes, reportRes] = await Promise.all([
        client.rpc('fn_remanente', { p_before_date: monthStart }),
        client.rpc('fn_month_totals', { p_month_start: monthStart }),
        client.rpc('fn_resident_report', { p_month_label: monthLabel }),
      ]);
      if (remRes.error) throw remRes.error;
      if (totalsRes.error) throw totalsRes.error;
      if (reportRes.error) throw reportRes.error;
      remanente = Number(remRes.data) || 0;
      const totalsRow = Array.isArray(totalsRes.data) ? totalsRes.data[0] : totalsRes.data;
      ingresosMes = Number(totalsRow?.income) || 0;
      egresosMes  = Number(totalsRow?.expense) || 0;
      rows = (reportRes.data || []).filter(r => r.depto !== 'REV1'); // cuenta de revisión de Google Play
    } catch (e) {
      console.error('No se pudo cargar el reporte', e);
      showToast('Error al cargar el reporte: '+(e?.message||e), 'error');
    }
  }

  const torreOf = depto => String(depto||'').replace(/[A-Za-z]+$/,'');
  const torreSel = document.getElementById('filterReportTorre');
  if (torreSel && torreSel.children.length === 1) {
    [...new Set(rows.map(r=>torreOf(r.depto)).filter(Boolean))]
      .sort((a,b)=>Number(a)-Number(b))
      .forEach(t=>{ const o=document.createElement('option'); o.value=t; o.textContent=t; torreSel.appendChild(o); });
  }
  const torreFilter = torreSel?.value || '';
  if (torreFilter) rows = rows.filter(r => torreOf(r.depto) === torreFilter);
  const remanenteSiguiente = remanente + ingresosMes - egresosMes;
  const summary = document.getElementById('reportSummary');
  if (summary) summary.innerHTML = `
    <div class="metric"><div class="metric-label">Remanente mes anterior</div><div class="metric-value" style="color:${remanente>=0?'var(--navy)':'var(--c-red)'}">${fmt(remanente)}</div></div>
    <div class="metric"><div class="metric-label">Ingresos del mes</div><div class="metric-value">${fmt(ingresosMes)}</div></div>
    <div class="metric"><div class="metric-label">Egresos del mes</div><div class="metric-value" style="color:var(--c-red)">${fmt(egresosMes)}</div></div>
    <div class="metric"><div class="metric-label">Remanente para el siguiente mes</div><div class="metric-value" style="color:${remanenteSiguiente>=0?'var(--navy)':'var(--c-red)'}">${fmt(remanenteSiguiente)}</div></div>`;

  const tbody = document.getElementById('tblReport');
  if (!tbody) return;
  tbody.innerHTML = rows.map(r=>`<tr>
      <td><strong>${r.depto||'—'}</strong></td><td>${r.name}</td><td>${fmt(r.fee||DB.settings?.defaultFee||400)}</td>
      <td><span class="badge ${r.has_current?'badge-approved':r.status==='approved'?'badge-pending':'badge-rejected'}">${r.has_current?'Pagado':r.status==='approved'?'Pendiente':'Inactivo'}</span></td>
      <td>${r.latest_date?fmtDate(r.latest_date):'—'}</td>
    </tr>`).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--mist);padding:1.5rem">Sin residentes</td></tr>';
}

/* ── EDIT CONTACTS (admin) ─────────────────────────────────── */
function renderEditContacts() {
  const c = DB.contacts;
  const area = document.getElementById('editContactsArea');
  if (!area) return;
  area.innerHTML = `
    <div class="card" style="margin-bottom:1rem;padding:1.25rem">
      <div style="font-size:14px;font-weight:600;color:var(--navy);margin-bottom:1rem">Administración</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div class="field"><label>Teléfono 1</label><input type="tel" id="ec_adminPhone1" value="${c.admin.phone1.display}"></div>
        <div class="field"><label>Teléfono 2</label><input type="tel" id="ec_adminPhone2" value="${c.admin.phone2.display}"></div>
        <div class="field"><label>WhatsApp (con código país, sin +)</label><input type="tel" id="ec_adminWA" value="${c.admin.whatsapp}"></div>
        <div class="field"><label>Correo</label><input type="email" id="ec_adminEmail" value="${c.admin.email}"></div>
        <div class="field" style="grid-column:1/-1"><label>Horario</label><input type="text" id="ec_adminHours" value="${c.admin.hours}"></div>
      </div>
    </div>
    <div class="card" style="margin-bottom:1rem;padding:1.25rem">
      <div style="font-size:14px;font-weight:600;color:var(--navy);margin-bottom:1rem">Caseta de Seguridad</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div class="field"><label>Teléfono 1</label><input type="tel" id="ec_casetaPhone1" value="${c.caseta.phone1.display}"></div>
        <div class="field"><label>Teléfono 2</label><input type="tel" id="ec_casetaPhone2" value="${c.caseta.phone2.display}"></div>
        <div class="field"><label>WhatsApp</label><input type="tel" id="ec_casetaWA" value="${c.caseta.whatsapp}"></div>
        <div class="field" style="grid-column:1/-1"><label>Horario</label><input type="text" id="ec_casetaHours" value="${c.caseta.hours||''}" placeholder="Ej. Lun–Dom 8:00–20:00"></div>
      </div>
    </div>
    <div class="card" style="margin-bottom:1rem;padding:1.25rem">
      <div style="font-size:14px;font-weight:600;color:var(--navy);margin-bottom:1rem">Configuración general</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
        <div class="field"><label>Cuota mensual por defecto (MXN)</label><input type="number" id="ec_defaultFee" value="${DB.settings?.defaultFee||400}"></div>
      </div>
    </div>
    <button class="btn btn-gold" onclick="saveContacts()">Guardar contactos</button>`;
}

async function saveContacts() {
  const c = DB.contacts;
  c.admin.phone1.display = document.getElementById('ec_adminPhone1').value;
  c.admin.phone1.number  = c.admin.phone1.display.replace(/[\s\-\(\)]/g,'');
  c.admin.phone2.display = document.getElementById('ec_adminPhone2').value;
  c.admin.phone2.number  = c.admin.phone2.display.replace(/[\s\-\(\)]/g,'');
  c.admin.whatsapp       = document.getElementById('ec_adminWA').value;
  c.admin.email          = document.getElementById('ec_adminEmail').value;
  c.admin.hours          = document.getElementById('ec_adminHours').value;
  c.caseta.phone1.display= document.getElementById('ec_casetaPhone1').value;
  c.caseta.phone1.number = c.caseta.phone1.display.replace(/[\s\-\(\)]/g,'');
  c.caseta.phone2.display= document.getElementById('ec_casetaPhone2').value;
  c.caseta.phone2.number = c.caseta.phone2.display.replace(/[\s\-\(\)]/g,'');
  c.caseta.whatsapp      = document.getElementById('ec_casetaWA').value;
  c.caseta.hours          = document.getElementById('ec_casetaHours').value;
  DB.settings.defaultFee = parseFloat(document.getElementById('ec_defaultFee').value) || 400;

  try {
    const client = window.SUPABASE?.client?.();
    if (!client) throw new Error('Sin conexión con Supabase');
    const { error } = await client.from('settings').upsert({
      id: 1, contacts: c, default_fee: DB.settings.defaultFee, updated_at: new Date().toISOString()
    });
    if (error) throw error;
    showToast('✓ Contactos actualizados y guardados');
  } catch(e) {
    console.error('No se pudo guardar la configuración en Supabase', e);
    showToast('Se actualizó en pantalla, pero no se pudo guardar permanentemente (¿falta la tabla "settings"?)', 'error');
  }
}

/* ── REGLAMENTO (admin) ──────────────────────────────────────── */
function renderReglamento() {
  const area = document.getElementById('reglamentoAdminArea');
  if (!area) return;
  const url = DB.settings.reglamentoUrl;
  if (!url) {
    area.innerHTML = `<div class="card" style="text-align:center;padding:2.5rem;color:var(--mist)">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom:1rem;opacity:.4"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <div style="font-size:14px">No hay reglamento cargado aún.<br>Usa el botón "Subir PDF" para agregar uno.</div>
    </div>`;
    return;
  }
  area.innerHTML = `
    <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:1.25rem">
      <div style="display:flex;align-items:center;gap:12px">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>
        <div>
          <div style="font-weight:600;color:var(--navy)">Reglamento Interno</div>
          <div style="font-size:12px;color:var(--mist)">Archivo PDF activo — visible para todos los residentes</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a href="${escH(url)}" target="_blank" class="btn btn-sm" style="background:var(--gold-light);color:var(--navy)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>Ver
        </a>
        <label class="btn btn-sm btn-secondary" style="cursor:pointer">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>Reemplazar
          <input type="file" accept="application/pdf" style="display:none" onchange="uploadReglamento(this)">
        </label>
        <button class="btn btn-sm" style="background:#fee2e2;color:#b91c1c" onclick="deleteReglamento()">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>Eliminar
        </button>
      </div>
    </div>
    <div style="margin-top:1rem">
      <iframe src="${escH(url)}" width="100%" height="600" style="border:1px solid var(--gold-light);border-radius:8px"></iframe>
    </div>`;
}

async function uploadReglamento(input) {
  const file = input?.files?.[0];
  if (!file) return;
  if (file.type !== 'application/pdf') { showToast('Solo se permiten archivos PDF', 'error'); return; }
  if (file.size > 10 * 1024 * 1024) { showToast('El archivo supera el límite de 10 MB', 'error'); return; }

  const label = document.getElementById('reglamentoUploadLabel');
  if (label) label.textContent = 'Subiendo...';

  try {
    const client = window.SUPABASE?.client?.();
    if (!client) throw new Error('Sin conexión con Supabase');

    // Eliminar versión anterior si existe
    if (DB.settings.reglamentoUrl) {
      await client.storage.from('reglamento').remove(['reglamento.pdf']);
    }

    const { error: upErr } = await client.storage.from('reglamento').upload('reglamento.pdf', file, {
      contentType: 'application/pdf', upsert: true
    });
    if (upErr) throw upErr;

    const { data: { publicUrl } } = client.storage.from('reglamento').getPublicUrl('reglamento.pdf');
    const url = publicUrl + '?t=' + Date.now();

    const { error: settErr } = await client.from('settings').upsert({
      id: 1, reglamento_url: publicUrl, contacts: DB.contacts, default_fee: DB.settings.defaultFee
    });
    if (settErr) throw settErr;

    DB.settings.reglamentoUrl = publicUrl;
    showToast('✓ Reglamento subido correctamente');
    renderReglamento();
  } catch(e) {
    console.error('Error al subir el reglamento', e);
    showToast('Error al subir el PDF: ' + (e?.message||e), 'error');
  } finally {
    input.value = '';
    const lbl = document.getElementById('reglamentoUploadLabel');
    if (lbl) lbl.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>Subir PDF<input type="file" id="reglamentoFile" accept="application/pdf" style="display:none" onchange="uploadReglamento(this)">`;
  }
}

async function deleteReglamento() {
  if (!confirm('¿Eliminar el reglamento actual? Los residentes ya no podrán descargarlo.')) return;
  try {
    const client = window.SUPABASE?.client?.();
    if (!client) throw new Error('Sin conexión con Supabase');
    await client.storage.from('reglamento').remove(['reglamento.pdf']);
    const { error } = await client.from('settings').upsert({
      id: 1, reglamento_url: null, contacts: DB.contacts, default_fee: DB.settings.defaultFee
    });
    if (error) throw error;
    DB.settings.reglamentoUrl = null;
    showToast('Reglamento eliminado');
    renderReglamento();
  } catch(e) {
    showToast('Error al eliminar: ' + (e?.message||e), 'error');
  }
}

/* ── MULTAS Y ADEUDOS (admin) ────────────────────────────────── */
function renderFines() {
  const depto = document.getElementById('filterFineDepto')?.value || '';
  const fines = DB.payments.filter(p =>
    (p.residentId||p.resident_id) &&
    isFineChargeRecord(p) &&
    p.status==='pending' &&
    (!depto || p.depto === depto)
  );

  const deptoSel = document.getElementById('filterFineDepto');
  if (deptoSel && deptoSel.children.length === 1) {
    const allFines = DB.payments.filter(p => (p.residentId||p.resident_id) && isFineChargeRecord(p) && p.status==='pending');
    [...new Set(allFines.map(p=>p.depto).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true })).forEach(d=>{
      const o=document.createElement('option'); o.value=d; o.textContent=d; deptoSel.appendChild(o);
    });
  }

  const tbody = document.getElementById('tblFines');
  if (!tbody) return;
  tbody.innerHTML = fines.map(p => `<tr>
    <td>${escH(p.resident_name||p.residentName||'—')}</td>
    <td><strong>${escH(p.depto||'—')}</strong></td>
    <td><span class="badge ${p.category==='Multa'?'badge-rejected':p.category==='Extraordinaria'?'badge-gold':'badge-pending'}">${escH(p.category)}</span></td>
    <td style="max-width:200px;white-space:normal">${escH(p.description||'—')}</td>
    <td>${fmt(p.amount)}</td>
    <td>${escH(p.month||'—')}</td>
    <td>
      <button class="btn btn-sm btn-success" style="min-width:90px" onclick="markFinePaid('${escH(p.id)}')">Pagado</button>
      <button class="btn btn-sm" style="min-width:90px;background:#fee2e2;color:#b91c1c" onclick="deleteFine('${escH(p.id)}')">Eliminar</button>
    </td>
  </tr>`).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--mist);padding:1.5rem">Sin cargos pendientes</td></tr>';
}

function openAddFineModal() {
  const MONTHS = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const sel = document.getElementById('fineResidentId');
  sel.innerHTML = visibleResidents()
    .filter(r => r.status === 'approved')
    .sort((a,b) => (a.depto||'').localeCompare(b.depto||''))
    .map(r => `<option value="${escH(r.id)}">${escH(r.depto)} — ${escH(r.name)}</option>`)
    .join('');
  const mSel = document.getElementById('fineMonth');
  const now = new Date();
  const opts = [];
  for (let i = 0; i < 13; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const label = MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    opts.push(`<option value="${label}"${i===0?' selected':''}>${label}</option>`);
  }
  mSel.innerHTML = opts.join('');
  document.getElementById('fineAmount').value = '';
  document.getElementById('fineDescription').value = '';
  document.getElementById('fineType').value = 'Multa';
  openModal('modalAddFine');
}

async function saveFine() {
  const residentId   = document.getElementById('fineResidentId').value;
  const category     = document.getElementById('fineType').value;
  const amount       = parseFloat(document.getElementById('fineAmount').value);
  const month        = document.getElementById('fineMonth').value;
  const description  = document.getElementById('fineDescription').value.trim();
  if (!residentId || !amount || !description) {
    showToast('Completa monto y descripción', 'error'); return;
  }
  const resident = DB.residents.find(r => r.id === residentId);
  if (!resident) { showToast('Residente no encontrado', 'error'); return; }

  const btn = document.querySelector('#modalAddFine .btn-gold');
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...'; }

  try {
    const rows = await window.SUPABASE.insert('payments', {
      resident_id: residentId, resident_name: resident.name,
      depto: resident.depto, month, amount,
      status: 'pending', type: 'income',
      description, category,
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) throw new Error('Sin respuesta del servidor');
    if (typeof normalizePayment === 'function') DB.payments.push(normalizePayment(row));
    else DB.payments.push(row);

    // Notificar al residente
    const fineNounMap = { Multa: 'multa', Adeudo: 'adeudo', Extraordinaria: 'cuota extraordinaria' };
    const fineNoun = fineNounMap[category] || category.toLowerCase();
    try {
      const msg = `Se registró una ${fineNoun} en tu cuenta por $${amount}: "${description}". Por favor acércate a administración.`;
      const notifRows = await window.SUPABASE.insert('notifications', { user_id: residentId, message: msg, is_read: false });
      const notifRow = Array.isArray(notifRows) ? notifRows[0] : notifRows;
      if (notifRow && typeof normalizeNotification === 'function') DB.notifications.push(normalizeNotification(notifRow));
    } catch(ne) { console.warn('No se pudo enviar notificación', ne); }

    closeModal('modalAddFine');
    renderFines();
    showToast(`✓ ${fineNoun.charAt(0).toUpperCase()+fineNoun.slice(1)} agregada a Depto ${resident.depto}`);
  } catch(e) {
    showToast('Error: ' + (e?.message||e), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Agregar cargo'; }
  }
}

// Descuenta `amount` del cargo (multa/adeudo) con ese id.
// Si el restante es <= 0, elimina el cargo completo.
async function _applyPaymentToFine(fineId, amount) {
  const fine = DB.payments.find(x => String(x.id) === String(fineId));
  if (!fine) return;
  const client = window.SUPABASE?.client?.();
  if (!client) return;
  const remaining = Number(fine.amount) - Number(amount);
  try {
    if (remaining <= 0) {
      const { error } = await client.from('payments').delete().eq('id', fineId);
      if (error) throw error;
      DB.payments = DB.payments.filter(x => String(x.id) !== String(fineId));
    } else {
      await window.SUPABASE.update('payments', fineId, { amount: remaining });
      fine.amount = remaining;
    }
    renderFines();
    if (typeof renderMyAccount === 'function') renderMyAccount();
  } catch(e) {
    console.warn('_applyPaymentToFine error', e);
  }
}

async function markFinePaid(id) {
  const p = DB.payments.find(x => String(x.id) === String(id));
  if (!p) return;
  const client = window.SUPABASE?.client?.();
  if (!client) { showToast('Sin conexión', 'error'); return; }
  try {
    const now = new Date();
    const todayStr  = now.toISOString().split('T')[0];
    const mm        = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy      = now.getFullYear();
    const receiptNum = `${yyyy}-${mm}-${p.depto || 'XXX'}`;

    const { error: delErr } = await client.from('payments').delete().eq('id', id);
    if (delErr) throw delErr;

    const incomeRows = await window.SUPABASE.insert('payments', {
      resident_id:   p.resident_id || p.residentId,
      resident_name: p.resident_name || p.residentName,
      depto:         p.depto,
      month:         p.month,
      amount:        p.amount,
      status:        'approved',
      type:          'income',
      category:      p.category,
      description:   p.description || (p.category + ' ' + p.month),
      payment_date:  todayStr,
      approved_date: todayStr,
      receipt_num:   receiptNum,
      notes:         'Registrado como pagado desde Multas / Adeudos',
    });

    DB.payments = DB.payments.filter(x => String(x.id) !== String(id));
    const row  = Array.isArray(incomeRows) ? incomeRows[0] : incomeRows;
    const newP = row ? (typeof normalizePayment === 'function' ? normalizePayment(row) : row) : null;
    if (newP) {
      newP.receiptNum = newP.receiptNum || newP.receipt_num || receiptNum;
      DB.payments.push(newP);
    }

    renderFines();
    if (typeof renderFinances === 'function') renderFinances();
    updatePendingCounts();
    showToast('✓ Cargo pagado — Recibo ' + receiptNum);

    if (newP) {
      showReceipt(newP.id);
      try {
        const blob = await generateReceiptImageBlob(newP);
        const url  = await uploadReceiptImage(newP, blob);
        if (url) {
          await window.SUPABASE.update('payments', newP.id, { receipt_url: url });
          newP.receiptUrl = url; newP.receipt_url = url;
        }
      } catch(ue) {
        console.error('No se pudo subir el recibo a Storage', ue);
        showToast('Pago registrado, pero no se pudo subir el recibo: ' + (ue?.message||ue), 'error');
      }
    }
  } catch(e) {
    showToast('Error: ' + (e?.message||e), 'error');
  }
}

async function deleteFine(id) {
  if (!confirm('¿Eliminar este cargo? Esta acción no se puede deshacer.')) return;
  try {
    const client = window.SUPABASE?.client?.();
    if (!client) throw new Error('Sin conexión con Supabase');
    const { error } = await client.from('payments').delete().eq('id', id);
    if (error) throw error;
    DB.payments = DB.payments.filter(p => String(p.id) !== String(id));
    renderFines();
    showToast('Cargo eliminado');
  } catch(e) {
    showToast('Error al eliminar: ' + (e?.message||e), 'error');
  }
}

/* ── RECARGO AUTOMÁTICO POR PAGO TARDÍO ──────────────────────── */
const MONTHS_ES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
let _lateFeeCheckDone = false;

async function checkAndApplyLateFees() {
  if (_lateFeeCheckDone) return;
  _lateFeeCheckDone = true;

  const today = new Date();
  if (today.getDate() <= 10) return; // Solo aplica pasado el día 10

  const currentMonthStr = MONTHS_ES[today.getMonth()] + ' ' + today.getFullYear();
  const approvedResidents = visibleResidents().filter(r => r.status === 'approved');
  let applied = 0;

  for (const resident of approvedResidents) {
    if (resident.exento_mantenimiento) continue;
    const rid = resident.id;

    // ¿Ya pagó el mantenimiento de este mes (aprobado o comprobante en revisión)?
    const hasPaid = DB.payments.some(p =>
      (p.resident_id === rid || p.residentId === rid) &&
      paymentCoversMonth(p, currentMonthStr, today.getFullYear()) &&
      (!p.category || p.category === 'Mantenimiento') &&
      (p.status === 'approved' || p.status === 'pending')
    );
    if (hasPaid) continue;

    // ¿Ya se le aplicó el recargo este mes?
    const alreadyCharged = DB.payments.some(p =>
      (p.resident_id === rid || p.residentId === rid) &&
      p.month === currentMonthStr &&
      p.category === 'Adeudo' &&
      p.description === 'Recargo por pago tardío'
    );
    if (alreadyCharged) continue;

    // Aplicar $50 de recargo
    try {
      const rows = await window.SUPABASE.insert('payments', {
        resident_id:   rid,
        resident_name: resident.name,
        depto:         resident.depto,
        month:         currentMonthStr,
        amount:        50,
        status:        'pending',
        type:          'income',
        description:   'Recargo por pago tardío',
        category:      'Adeudo',
        notes:         `Cargo automático por falta de pago antes del día 10 de ${currentMonthStr}`,
      });
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (row) {
        DB.payments.push(typeof normalizePayment === 'function' ? normalizePayment(row) : row);
        applied++;
      }
    } catch(e) {
      console.error('Error al aplicar recargo a depto', resident.depto, e);
    }
  }

  if (applied > 0) {
    showToast(`Recargo de $50 aplicado a ${applied} departamento(s) sin pago`);
    updatePendingCounts();
    if (document.getElementById('tblFines')) renderFines();
  }
}

/* ── BLOQUEO FORZOSO DE LIMPIEZA DE ARCHIVOS (día 16+) ───────── */
// Solo bloquea por lo mismo que "Descargar y limpiar" puede limpiar (pagos de
// residentes) y solo por comprobantes aprobados hasta el día 15 del mes: lo que
// se aprueba después espera a la ventana del mes siguiente. Los recibos no
// cuentan porque se regeneran (y vuelven a tener receipt_url) al abrirlos.
function pendingCleanupBlock() {
  const today = new Date();
  if (today.getDate() <= 15) return false;
  const cutoff = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-15`;
  return DB.payments.some(p =>
    (p.residentId||p.resident_id) && p.status === 'approved' &&
    (p.voucherUrl||p.voucher_url) &&
    String(p.approvedDate||p.approved_date||'').slice(0,10) <= cutoff
  );
}

function enforceCleanupBlock() {
  const blocked = pendingCleanupBlock();
  const banner = document.getElementById('cleanupBlockBanner');
  if (banner) {
    banner.classList.toggle('hidden', !blocked);
    if (blocked) banner.textContent = `Antes de continuar, descarga y limpia los archivos del período — hoy es día ${new Date().getDate()}, la ventana para hacerlo (10-15) ya pasó.`;
  }
  return blocked;
}
