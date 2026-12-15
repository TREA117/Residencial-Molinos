/* ================================================================
   Real Molinos 3 — Morosos y cuota extraordinaria
   Toda multa, adeudo o monto capturado se publica directo. Los residentes
   ven depto, total, tipo y comentario (fn_morosos_publicos), nunca nombres.
   ================================================================ */
let MOROSOS = [];
let BOARD_MOROSOS = []; // lo publicado, para filtrar sin volver a consultar

/* Multas y adeudos pendientes de un depto (cargos, no comprobantes). */
function deptoCharges(depto) {
  return DB.payments.filter(p => p.depto === depto && p.status === 'pending' && (p.category === 'Multa' || p.category === 'Adeudo') && isFineChargeRecord(p));
}
function deptoPendingCharges(depto) {
  return deptoCharges(depto).reduce((s, p) => s + Number(p.amount || 0), 0);
}

/* Una línea por adeudo: tipo, comentario, mes y monto. */
function adeudoDetailHTML(items) {
  return items.map(i => `<div style="margin:3px 0"><span class="badge ${i.tipo === 'Multa' ? 'badge-rejected' : 'badge-pending'}">${escH(i.tipo)}</span>
    ${escH(i.comentario || 'Sin comentario')}${i.mes ? ` · ${escH(i.mes)}` : ''} · ${fmt(i.monto)}</div>`).join('');
}

/* ── ADMINISTRACIÓN ─────────────────────────────────────────── */
async function renderMorosos() {
  const client = window.SUPABASE?.client?.();
  if (!client) return;
  const [mor, cuota] = await Promise.all([
    client.from('morosos').select('*'),
    client.rpc('fn_cuota_extraordinaria'),
  ]);
  if (mor.error || cuota.error) {
    console.error('No se pudieron cargar morosos/cuota', mor.error || cuota.error);
    showToast('No se pudo cargar la información', 'error'); return;
  }
  MOROSOS = mor.data || [];
  const sel = document.getElementById('morosoDepto');
  if (sel && !sel.value) fillDeptoSelect('morosoDepto');
  renderMorososTable();
  renderCuotaAdmin((cuota.data || [])[0]);
}

function renderMorososTable() {
  const type = document.getElementById('filterMorosoType')?.value || '';
  let grandTotal = 0;
  const deptos = [...new Set([
    ...MOROSOS.filter(m => Number(m.monto) > 0).map(m => m.depto),
    ...DB.payments.filter(p => p.depto && deptoPendingCharges(p.depto) > 0).map(p => p.depto),
  ])].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  document.getElementById('tblMorosos').innerHTML = deptos.map(d => {
    const m = MOROSOS.find(x => x.depto === d);
    const items = [
      ...(Number(m?.monto) > 0 ? [{ tipo: m.tipo, comentario: m.nota, monto: m.monto, manual: true }] : []),
      ...deptoCharges(d).map(p => ({ tipo: p.category, comentario: p.description, mes: p.month, monto: p.amount })),
    ].filter(i => !type || i.tipo === type);
    if (!items.length) return '';
    const total  = items.reduce((s, i) => s + Number(i.monto), 0);
    const manual = items.filter(i => i.manual).reduce((s, i) => s + Number(i.monto), 0);
    grandTotal += total;
    return `<tr>
      <td><strong>${escH(d)}</strong></td>
      <td>${fmt(manual)}</td><td>${fmt(total - manual)}</td>
      <td style="font-weight:600">${fmt(total)}</td>
      <td style="min-width:240px;white-space:normal">${adeudoDetailHTML(items)}</td>
      <td style="display:flex;gap:6px" data-depto="${escH(d)}">
        <button class="btn btn-secondary btn-sm" onclick="editMoroso(this.parentNode.dataset.depto)">Editar</button>
        ${manual > 0 ? '<button class="btn btn-danger btn-sm" onclick="deleteMoroso(this.parentNode.dataset.depto)">Eliminar</button>' : ''}
      </td></tr>`;
  }).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--mist);padding:1.5rem">Sin departamentos con adeudo</td></tr>';
  document.getElementById('morososTotal').textContent = fmt(grandTotal);
}

function editMoroso(depto) {
  fillDeptoSelect('morosoDepto', depto);
  onMorosoDeptoChange();
  document.getElementById('morosoMonto').focus();
}

function onMorosoDeptoChange() {
  const depto = document.getElementById('morosoDepto').value;
  const m = MOROSOS.find(x => x.depto === depto);
  document.getElementById('morosoMonto').value = m ? Number(m.monto) : '';
  document.getElementById('morosoNota').value  = m?.nota || '';
  document.getElementById('morosoTipo').value  = m?.tipo || 'Adeudo';
  const charges = depto ? deptoPendingCharges(depto) : 0;
  document.getElementById('morosoHint').textContent = charges
    ? `Tiene ${fmt(charges)} en multas y adeudos, que se suman solos. Captura aquí solo lo demás.`
    : 'Las multas y adeudos pendientes del departamento se suman solos.';
}

async function upsertMoroso(row) {
  const client = window.SUPABASE?.client?.();
  if (!client) { showToast('Sin conexión', 'error'); return false; }
  const { error } = await client.from('morosos').upsert({ ...row, actualizado: new Date().toISOString() }, { onConflict: 'depto' });
  if (error) { showToast('Error al guardar: ' + error.message, 'error'); return false; }
  return true;
}

async function saveMoroso() {
  const depto = document.getElementById('morosoDepto').value;
  const monto = parseFloat(document.getElementById('morosoMonto').value || '0');
  if (!depto) { showToast('Selecciona el departamento', 'error'); return; }
  if (!(monto >= 0)) { showToast('El monto no es válido', 'error'); return; }
  if (monto <= 0) { showToast('Escribe el monto que debe', 'error'); return; }
  if (!await upsertMoroso({ depto, monto, tipo: document.getElementById('morosoTipo').value, nota: document.getElementById('morosoNota').value.trim() || null })) return;
  fillDeptoSelect('morosoDepto');
  onMorosoDeptoChange();
  await renderMorosos();
  showToast(`Depto ${depto} guardado ✓ Ya lo ven los residentes`);
}

async function deleteMoroso(depto) {
  if (!confirm(`¿Eliminar el monto capturado de ${depto}? Lo cargado en Multas / Adeudos no se borra.`)) return;
  const { error } = await window.SUPABASE.client().from('morosos').delete().eq('depto', depto);
  if (error) { showToast('Error al eliminar: ' + error.message, 'error'); return; }
  await renderMorosos();
  showToast(`Registro de ${depto} eliminado`);
}

function renderCuotaAdmin(c) {
  const area = document.getElementById('cuotaAdminArea');
  if (!area) return;
  if (!c) {
    area.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px">
        <div class="field"><label for="cuotaNombre">Nombre</label><input type="text" id="cuotaNombre" placeholder="Ej. Reparación del portón"></div>
        <div class="field"><label for="cuotaMonto">Monto por departamento ($)</label><input type="number" id="cuotaMonto" min="1" step="0.01"></div>
        <div class="field"><label for="cuotaDesde">Contar pagos desde</label><input type="date" id="cuotaDesde" value="${new Date().toISOString().split('T')[0]}"></div>
      </div>
      <div class="field-hint" style="margin-bottom:12px">Se cuentan los pagos aprobados de tipo "Cuota extraordinaria" con fecha de pago desde ese día. Al activarla, todos los residentes verán qué departamentos ya aportaron.</div>
      <button class="btn btn-gold btn-sm" onclick="activateCuota()">Activar cuota</button>`;
    return;
  }
  const deptos = c.deptos.slice().sort((a, b) => a.depto.localeCompare(b.depto, 'es', { numeric: true }));
  const done = deptos.filter(d => d.completo).length;
  area.innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px">
      <div><strong>${escH(c.nombre)}</strong> — ${fmt(c.monto)} por departamento<br>
        <span style="font-size:12px;color:var(--c-text-3)">Pagos desde ${fmtDate(c.desde)} · ${done} completos · ${deptos.length - done} con abono · Recaudado ${fmt(deptos.reduce((s, d) => s + Number(d.aportado || 0), 0))}</span></div>
      <button class="btn btn-danger btn-sm" onclick="deleteCuota(${Number(c.id)})">Borrar cuota</button>
    </div>
    <div class="tbl-wrap"><table>
      <thead><tr><th tabindex="0">Depto</th><th tabindex="0">Aportado</th><th tabindex="0">Falta</th><th tabindex="0">Estado</th></tr></thead>
      <tbody>${deptos.map(d => `<tr><td><strong>${escH(d.depto)}</strong></td><td>${fmt(d.aportado)}</td><td>${fmt(Math.max(0, c.monto - d.aportado))}</td>
        <td><span class="badge ${d.completo ? 'badge-approved' : 'badge-pending'}">${d.completo ? 'Completo' : 'Abono'}</span></td></tr>`).join('')
        || '<tr><td colspan="4" style="text-align:center;color:var(--mist);padding:1.5rem">Aún no hay aportes</td></tr>'}</tbody>
    </table></div>`;
}

async function activateCuota() {
  const nombre = document.getElementById('cuotaNombre').value.trim();
  const monto  = parseFloat(document.getElementById('cuotaMonto').value);
  const desde  = document.getElementById('cuotaDesde').value;
  if (!nombre || !(monto > 0) || !desde) { showToast('Completa nombre, monto y fecha', 'error'); return; }
  const { error } = await window.SUPABASE.client().from('cuotas_extraordinarias').insert({ nombre, monto, desde });
  if (error) { showToast('Error al activar: ' + error.message, 'error'); return; }
  await renderMorosos();
  showToast('Cuota activada ✓');
}

async function deleteCuota(id) {
  if (!confirm('¿Borrar la cuota? Deja de aparecer en el panel de los residentes. Los pagos y recibos se conservan.')) return;
  const { error } = await window.SUPABASE.client().from('cuotas_extraordinarias').delete().eq('id', id);
  if (error) { showToast('Error al borrar: ' + error.message, 'error'); return; }
  await renderMorosos();
  showToast('Cuota borrada');
}

/* Dashboard: deptos sin ningún aporte a la cuota vigente. Al aprobarse un
   aporte, completo o parcial, el depto sale de la lista. */
async function renderCuotaMissing() {
  const area = document.getElementById('cuotaMissingArea');
  const client = window.SUPABASE?.client?.();
  if (!area || !client) return;
  const { data, error } = await client.rpc('fn_cuota_extraordinaria');
  if (error) { console.warn('No se pudo cargar la cuota', error); return; }
  const c = (data || [])[0];
  if (!c) { area.innerHTML = ''; return; }
  const paid = new Set(c.deptos.map(d => d.depto));
  const missing = allDeptos().filter(d => !paid.has(d));
  area.innerHTML = `<div class="card" style="margin-bottom:1.5rem">
    <div class="card-head"><span class="card-title">Sin aporte a la cuota: ${escH(c.nombre)} <span class="badge badge-rejected">${missing.length}</span></span>
      <button class="btn btn-secondary btn-sm" onclick="goTo('morosos')">Ver cuota</button></div>
    <div class="card-body">${missing.map(d => `<span class="badge badge-rejected" style="margin:0 6px 6px 0">${d}</span>`).join('') || 'Todos los departamentos ya aportaron ✓'}</div>
  </div>`;
}

/* ── PANEL DE RESIDENTES ────────────────────────────────────── */
async function renderResidentBoard() {
  const area = document.getElementById('residentBoard');
  const client = window.SUPABASE?.client?.();
  if (!area || !client) return;
  const [mor, cuota] = await Promise.all([client.rpc('fn_morosos_publicos'), client.rpc('fn_cuota_extraordinaria')]);
  if (mor.error || cuota.error) { console.warn('No se pudo cargar el panel', mor.error || cuota.error); area.innerHTML = ''; return; }
  const byDepto = (a, b) => a.depto.localeCompare(b.depto, 'es', { numeric: true });
  BOARD_MOROSOS = (mor.data || []).slice().sort(byDepto);
  const prevType = document.getElementById('boardMorosoType')?.value || '';
  const c = (cuota.data || [])[0];
  const chips = list => list.map(d => `<span class="badge ${d.completo ? 'badge-approved' : 'badge-pending'}" style="margin:0 6px 6px 0">${escH(d.depto)}</span>`).join('');
  let html = '';
  if (c) {
    const full = c.deptos.filter(d => d.completo).sort(byDepto), part = c.deptos.filter(d => !d.completo).sort(byDepto);
    html += `<div class="card" style="margin-top:1.5rem">
      <div class="card-head"><span class="card-title">Cuota extraordinaria: ${escH(c.nombre)}</span><span>${fmt(c.monto)}</span></div>
      <div class="card-body">
        <div style="font-size:12px;margin-bottom:6px">Ya aportaron (${full.length})</div><div>${chips(full) || '—'}</div>
        ${part.length ? `<div style="font-size:12px;margin:10px 0 6px">Con abono parcial (${part.length})</div><div>${chips(part)}</div>` : ''}
      </div></div>`;
  }
  if (BOARD_MOROSOS.length) html += `<div class="card" style="margin-top:1.5rem">
      <div class="card-head"><span class="card-title">Departamentos con adeudo — Total <span id="boardMorosoTotal"></span></span>
        <select id="boardMorosoType" aria-label="Filtrar por tipo" style="padding:5px 10px;border:1px solid var(--c-border);border-radius:var(--r-sm);font-size:13px" onchange="renderBoardMorosos()"><option value="">Todos los tipos</option><option value="Adeudo">Adeudo</option><option value="Multa">Multa</option></select></div>
      <div class="tbl-wrap"><table>
        <thead><tr><th tabindex="0">Depto</th><th tabindex="0">Adeudo total</th><th tabindex="0">Detalle</th></tr></thead>
        <tbody id="boardMorosoRows"></tbody>
      </table></div></div>`;
  area.innerHTML = html;
  if (BOARD_MOROSOS.length) {
    document.getElementById('boardMorosoType').value = prevType;
    renderBoardMorosos();
  }
}

/* Tabla y suma total del panel, según el tipo elegido. */
function renderBoardMorosos() {
  const type = document.getElementById('boardMorosoType').value;
  const rows = BOARD_MOROSOS
    .map(m => ({ depto: m.depto, items: m.detalle.filter(i => !type || i.tipo === type) }))
    .filter(m => m.items.length)
    .map(m => ({ ...m, total: m.items.reduce((s, i) => s + Number(i.monto), 0) }));
  document.getElementById('boardMorosoTotal').textContent = fmt(rows.reduce((s, m) => s + m.total, 0));
  document.getElementById('boardMorosoRows').innerHTML = rows.map(m => `<tr><td><strong>${escH(m.depto)}</strong></td><td>${fmt(m.total)}</td>
    <td style="min-width:220px;white-space:normal">${adeudoDetailHTML(m.items)}</td></tr>`).join('')
    || '<tr><td colspan="3" style="text-align:center;color:var(--mist);padding:1.5rem">Sin adeudos de este tipo</td></tr>';
}
