/* ================================================================
   Real Molinos 3 — Vistas de Residente
   ================================================================ */

const fmt     = n => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n);
/* 'YYYY-MM-DD' se interpreta como UTC medianoche si se pasa directo a Date();
   al convertir a hora local (México, detrás de UTC) se corre un día atrás.
   Se construye la fecha con los componentes en hora LOCAL para evitar eso. */
const fmtDate = d => {
  try {
    const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const date = m ? new Date(+m[1], +m[2]-1, +m[3]) : new Date(d);
    return date.toLocaleDateString('es-MX', { day:'2-digit', month:'short', year:'numeric' });
  } catch(e) { return d||'—'; }
};
/* 'Mes Año' derivado de una fecha 'YYYY-MM-DD' — usado como valor de
   compatibilidad para payments.month cuando el mes ya no se le pide al
   usuario (Cuota extraordinaria), en vez de dejar la columna vacía. */
function monthLabelFromDate(dateStr) {
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? new Date(+m[1], +m[2]-1, +m[3]) : new Date(dateStr);
  return `${_MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
}
let chartFlow = null;
let myFinChartInstance = null;
let myFinDataByYear = null;
let myFinGeneration = 0;

/* ── DEMO LOGIN HELPER ──────────────────────────────────────── */
function fillLogin(email, pass) {
  document.getElementById('loginEmail').value = email;
  document.getElementById('loginPass').value  = pass;
}

/* ── NAVIGATION ────────────────────────────────────────────── */
async function goTo(page) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const pageEl = document.getElementById('page' + page.charAt(0).toUpperCase() + page.slice(1));
  if (pageEl) pageEl.classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => {
    if (n.getAttribute('onclick')?.includes("'" + page + "'")) n.classList.add('active');
  });

  // Recargar usuarios frescos de Supabase al abrir la sección de residentes
  if (page === 'residents') {
    const sb = window.SUPABASE;
    if (sb && sb.config && sb.config().hasKey) {
      try {
        const users = await sb.listColumns('users', 'id,name,email,role,phone,depto,depto_status,fee,exento_mantenimiento,created_at');
        if (users) {
          DB.users = users.map(u => ({
            ...u,
            deptoStatus:   u.deptoStatus  || u.depto_status  || 'pending',
            depto_status:  u.depto_status || u.deptoStatus   || 'pending',
            pass:          u.pass         || u.password_hash || '',
          }));
          if (typeof syncResidentsFromUsers === 'function') syncResidentsFromUsers();
        }
      } catch(e) { console.warn('reload users failed', e); }
    }
  }

  const renders = {
    dashboard:    renderDashboard,
    residents:    renderResidents,
    payments:     renderPayments,
    vouchers:     renderVouchers,
    finances:     renderFinances,
    reports:      renderReports,
    myPayments:   renderMyPayments,
    myAccount:    renderMyAccount,
    myFinances:   renderMyFinances,
    contacts:     renderContacts,
    editContacts: renderEditContacts,
    reglamento:   typeof renderReglamento === 'function' ? renderReglamento : null,
    fines:        typeof renderFines      === 'function' ? renderFines      : null,
    myReglamento: renderMyReglamento,
  };
  if (renders[page]) renders[page]();
}

function updatePendingCounts() {
  const pRes = DB.residents.filter(r => r.status === 'pending').length;
  const pPay = DB.payments.filter(p => p.status === 'pending' && (p.residentId || p.resident_id) && !isFineChargeRecord(p)).length;
  ['pendingResCount','pendingResCount2'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = pRes; el.classList.toggle('hidden', pRes === 0); }
  });
  ['pendingPayCount','pendingPayCount2'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent = pPay; el.classList.toggle('hidden', pPay === 0); }
  });
}

/* ── PAYMENT DAY BANNER (days 1-10 of month) ──────────────── */
const _MONTH_NAMES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

/* Un pago "cubre" un mes si coincide exactamente con ese mes (caso normal),
   o si es un registro de año completo (covers_full_year) para ese mismo año
   — evita que el pago de año completo deje de "contar" para cualquier mes
   que no sea aquel en el que se registró. */
function paymentCoversMonth(p, monthLabel, year) {
  if (p.month === monthLabel || (p.coversFullYear && Number(p.periodYear) === year)) return true;
  const from = p.periodFrom || p.period_from, to = p.periodTo || p.period_to;
  const month = from && to ? monthLabelToDate(monthLabel) : null;
  return !!month && month >= from && month <= to;
}

function checkPaymentBanner() {
  const today = new Date();
  const day   = today.getDate();
  const banner = document.getElementById('paymentDayBanner');
  if (!banner || !currentUser || currentUser.role === 'admin') return;
  if (currentUser.exento_mantenimiento) { banner.classList.add('hidden'); return; }
  if (day >= 1 && day <= 10) {
    const fee = currentUser.fee || DB.settings?.defaultFee || 400;
    const monthLabel = `${_MONTH_NAMES[today.getMonth()]} ${today.getFullYear()}`;
    const monthName  = today.toLocaleDateString('es-MX', { month: 'long', year: 'numeric' });

    // No mostrar "Pagar ahora" si ya hay un pago de mantenimiento aprobado
    // este mes (p.ej. registrado en efectivo por administración) — antes el
    // banner solo miraba el rango de fechas y el adeudo nunca se "quitaba".
    const alreadyPaid = DB.payments.some(p =>
      (p.residentId === currentUser.id || p.resident_id === currentUser.id ||
       p.residentName === currentUser.name || p.resident_name === currentUser.name) &&
      (p.category === 'Mantenimiento' || !p.category) &&
      p.status === 'approved' &&
      paymentCoversMonth(p, monthLabel, today.getFullYear())
    );

    banner.classList.remove('hidden');
    banner.innerHTML = alreadyPaid ? `
      <div class="payment-alert-banner">
        <div class="payment-alert-icon">✅</div>
        <div class="payment-alert-text">
          <div class="payment-alert-title">Ya pagaste tu mantenimiento de ${monthName}</div>
          <div class="payment-alert-sub">Gracias por tu pago — puedes ver tu recibo en "Mis pagos".</div>
        </div>
      </div>` : `
      <div class="payment-alert-banner">
        <div class="payment-alert-icon">🗓️</div>
        <div class="payment-alert-text">
          <div class="payment-alert-title">Período de pago activo — días 1 al 10</div>
          <div class="payment-alert-sub">Tu cuota de mantenimiento de ${monthName} es <strong>${fmt(fee)}</strong>. Realiza tu pago antes del día 10.</div>
        </div>
        <button class="btn btn-gold btn-sm" onclick="openModalUploadPayment()">Pagar ahora</button>
      </div>`;
  } else {
    banner.classList.add('hidden');
  }
}

/* ── MY PAYMENTS (resident home) ───────────────────────────── */
function renderMyPayments() {
  if (!currentUser) return;
  checkPaymentBanner();

  const res = DB.residents.find(r =>
    r.userId === currentUser.id || r.user_id === currentUser.id || r.email === currentUser.email
  );
  const depto  = res?.depto  || currentUser.depto  || '—';
  const status = res?.status || currentUser.deptoStatus || currentUser.depto_status || (currentUser.depto ? 'approved' : 'pending');
  const fee    = currentUser.fee || DB.settings?.defaultFee || 400;

  const deptoNumEl    = document.getElementById('resDeptoNum');
  const deptoStatusEl = document.getElementById('resDeptoStatus');
  const feeBlockEl    = document.getElementById('resFeeBlock');
  const feeEl         = document.getElementById('resFeeDisplay');
  const ctaEl         = document.getElementById('uploadCTAArea');
  const alertEl       = document.getElementById('deptoVerifAlert');

  if (deptoNumEl)    deptoNumEl.textContent    = 'Depto ' + depto;
  if (deptoStatusEl) deptoStatusEl.textContent = status === 'approved' ? '✓ Verificado' : '⏳ Pendiente de verificación';
  if (feeEl)         feeEl.textContent         = fmt(fee);

  const currentMonthLabelMP = `${_MONTH_NAMES[new Date().getMonth()]} ${new Date().getFullYear()}`;
  const feeAlreadyPaidThisMonthMP = DB.payments.some(p =>
    (p.residentId === currentUser.id || p.resident_id === currentUser.id ||
     p.residentName === currentUser.name || p.resident_name === currentUser.name) &&
    (p.category === 'Mantenimiento' || !p.category) &&
    p.status === 'approved' &&
    paymentCoversMonth(p, currentMonthLabelMP, new Date().getFullYear())
  );
  if (feeBlockEl) feeBlockEl.classList.toggle('hidden', feeAlreadyPaidThisMonthMP || !!currentUser.exento_mantenimiento);

  const isApproved = status === 'approved';
  if (!isApproved) {
    if (alertEl) alertEl.innerHTML = '<div class="alert alert-info">Tu departamento está en proceso de verificación. El administrador te notificará cuando tengas acceso.</div>';
    if (ctaEl)   { ctaEl.style.opacity = '0.4'; ctaEl.style.pointerEvents = 'none'; }
  } else {
    if (alertEl) alertEl.innerHTML = '';
    if (ctaEl)   { ctaEl.style.opacity = '1'; ctaEl.style.pointerEvents = 'auto'; }
  }

  const notifEl = document.getElementById('userNotifications');
  if (notifEl) {
    const myNotifs = DB.notifications.filter(n =>
      (n.userId === currentUser.id || n.user_id === currentUser.id) && !n.isRead && !n.is_read
    );
    notifEl.innerHTML = myNotifs.map(n => `
      <div class="alert alert-error" style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">
        <span>🔔 ${escH(n.message)}</span>
        <button class="btn btn-secondary btn-sm" onclick="markNotificationRead(${n.id})">Marcar como leído</button>
      </div>`).join('');
  }

  const myPays = DB.payments.filter(p =>
    (p.residentId === currentUser.id || p.resident_id === currentUser.id ||
     p.residentName === currentUser.name || p.resident_name === currentUser.name) &&
    p.category !== 'Multa' && p.category !== 'Adeudo' && p.category !== 'Extraordinaria'
  );
  const tbody = document.getElementById('tblMyPayments');
  if (tbody) {
    tbody.innerHTML = myPays
      .sort((a, b) => new Date(b.sentDate||b.sent_date) - new Date(a.sentDate||a.sent_date))
      .map(p => `<tr>
        <td>${escH(paymentMonthsText(p))}</td>
        <td>${fmt(p.amount)}</td>
        <td>${p.paymentDate || p.payment_date ? fmtDate(p.paymentDate||p.payment_date) : '—'}</td>
        <td>${fmtDate(p.sentDate||p.sent_date)}</td>
        <td><span class="badge ${p.status==='approved'?'badge-approved':p.status==='pending'?'badge-pending':'badge-rejected'}">${p.status==='approved'?'Aprobado':p.status==='pending'?'En revisión':'Rechazado'}</span></td>
        <td>${(p.receiptNum||p.receipt_num)
          ? `<button class="btn btn-secondary btn-sm"${(p.receiptUrl||p.receipt_url)?'':' style="opacity:0.4"'} onclick="showReceipt(${p.id})">${escH(p.receiptNum||p.receipt_num)}</button>`
          : '—'}</td>
      </tr>`).join('') ||
      '<tr><td colspan="6" style="text-align:center;color:var(--mist);padding:1.5rem">Sin pagos registrados</td></tr>';
  }
}

async function markNotificationRead(id) {
  const n = DB.notifications.find(n=>n.id===id);
  if (!n) return;
  try {
    await window.SUPABASE.update('notifications', id, { is_read: true });
    n.isRead = true; n.is_read = true;
  } catch(e) {
    console.error('Supabase mark notification read failed', e);
    showToast('Error al actualizar notificación','error');
    return;
  }
  renderMyPayments();
}

/* ── DELETE ACCOUNT ─────────────────────────────────────────── */
async function deleteAccountWeb() {
  const confirmed1 = window.confirm(
    '¿Estás seguro?\n\nEsta acción eliminará permanentemente tu cuenta y todos tus datos personales. Es irreversible.'
  );
  if (!confirmed1) return;

  const confirmed2 = window.confirm(
    'Confirmación final: se eliminarán tus datos y se cerrará tu sesión permanentemente.\n\n¿Confirmas la eliminación?'
  );
  if (!confirmed2) return;

  const btn = document.getElementById('btn-delete-account');
  if (btn) { btn.disabled = true; btn.textContent = 'Eliminando...'; }

  try {
    const client = window.SUPABASE.client();
    const { data: { session } } = await client.auth.getSession();
    if (!session?.access_token) throw new Error('No hay sesión activa.');

    const res = await fetch('https://qxjuztctbpwymmskdyqw.supabase.co/functions/v1/eliminar-cuenta', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || 'No se pudo eliminar la cuenta.');
    }

    await client.auth.signOut();
    doLogout();
  } catch (e) {
    if (btn) { btn.disabled = false; btn.textContent = 'Eliminar mi cuenta'; }
    showToast(e.message || 'Error al eliminar la cuenta. Intenta más tarde.', 'error');
  }
}

/* ── MY ACCOUNT STATEMENT (estado de cuenta) ───────────────── */
function renderMyAccount() {
  if (!currentUser) return;
  const myPays = DB.payments.filter(p =>
    p.residentId === currentUser.id || p.resident_id === currentUser.id ||
    p.residentName === currentUser.name || p.resident_name === currentUser.name
  );
  const approved = myPays.filter(p => p.status === 'approved');
  const pending  = myPays.filter(p => p.status === 'pending');
  const rejected = myPays.filter(p => p.status === 'rejected');
  const totalPaid = approved.reduce((s,p) => s + Number(p.amount||0), 0);
  const fee = currentUser.fee || DB.settings?.defaultFee || 400;
  const exento = !!currentUser.exento_mantenimiento;

  const area = document.getElementById('accountArea');
  if (!area) return;
  const isFineCharge = p => (p.category === 'Multa' || p.category === 'Adeudo' || p.category === 'Extraordinaria') && !p.voucher_url && !p.voucherUrl;
  const pendingFines = myPays.filter(p => p.status === 'pending' && isFineCharge(p));
  const pendingFinesTotal = pendingFines.reduce((s,p) => s + Number(p.amount||0), 0);

  // No sumar la cuota mensual si ya hay un pago de Mantenimiento aprobado
  // este mes, o si el residente está exento — si no, "Total adeudado" seguía
  // contando los $400 del mes ya pagado (o de una cuota que no le corresponde)
  // además de las multas/adeudos pendientes.
  const currentMonthLabel = `${_MONTH_NAMES[new Date().getMonth()]} ${new Date().getFullYear()}`;
  const feeAlreadyPaidThisMonth = approved.some(p =>
    (p.category === 'Mantenimiento' || !p.category) && paymentCoversMonth(p, currentMonthLabel, new Date().getFullYear())
  );
  const showFeeTile = !exento && !feeAlreadyPaidThisMonth;
  const totalOwed = (exento || feeAlreadyPaidThisMonth ? 0 : fee) + pendingFinesTotal;

  function statusLabel(p) {
    if (p.status === 'approved') return ['badge-approved', 'Pagado'];
    if (p.status === 'rejected') return ['badge-rejected', 'Rechazado'];
    if (isFineCharge(p)) return ['badge-rejected', 'Pendiente de pago'];
    return ['badge-pending', 'En revisión'];
  }

  area.innerHTML = `
    <div class="metrics" style="margin-bottom:1.5rem">
      ${showFeeTile ? `<div class="metric"><div class="metric-label">Cuota mensual</div><div class="metric-value">${fmt(fee)}</div><div class="metric-change">mantenimiento</div></div>` : ''}
      ${pendingFinesTotal > 0 ? `<div class="metric" style="border-left:3px solid #dc2626"><div class="metric-label" style="color:#dc2626">Total adeudado este mes</div><div class="metric-value" style="color:#dc2626">-${fmt(totalOwed)}</div><div class="metric-change">${(exento || feeAlreadyPaidThisMonth) ? '' : 'cuota + '}${pendingFines.length} cargo(s) pendiente(s)</div></div>` : ''}
    </div>
    <div class="card">
      <div class="card-head"><span class="card-title">Estado de cuenta</span></div>
      <div class="tbl-wrap"><table>
        <thead><tr><th tabindex="0">Mes</th><th tabindex="0">Concepto</th><th tabindex="0">Monto</th><th tabindex="0">Fecha</th><th tabindex="0">Estado</th><th tabindex="0">Recibo</th></tr></thead>
        <tbody>
          ${myPays.sort((a,b)=>new Date(b.sentDate||b.sent_date)-new Date(a.sentDate||a.sent_date)).map(p=>{
            const [badgeCls, label] = statusLabel(p);
            return `<tr>
              <td>${escH(paymentMonthsText(p))}</td>
              <td>${p.category && p.category !== 'Mantenimiento' ? `<span class="badge ${p.category==='Multa'?'badge-rejected':p.category==='Extraordinaria'?'badge-gold':'badge-pending'}" style="font-size:11px">${escH(p.category)}</span> ` : ''}${escH(p.description||'Cuota de mantenimiento')}</td>
              <td>${fmt(p.amount)}</td>
              <td>${p.approvedDate||p.approved_date ? fmtDate(p.approvedDate||p.approved_date) : p.sentDate||p.sent_date ? fmtDate(p.sentDate||p.sent_date) : '—'}</td>
              <td><span class="badge ${badgeCls}">${label}</span></td>
              <td>${(p.receiptNum||p.receipt_num)?`<button class="btn btn-secondary btn-sm" onclick="showReceipt(${p.id})">${escH(p.receiptNum||p.receipt_num)}</button>`:'—'}</td>
            </tr>`;
          }).join('')||'<tr><td colspan="6" style="text-align:center;color:var(--mist);padding:1.5rem">Sin movimientos</td></tr>'}
        </tbody>
      </table></div>
    </div>`;
}

/* ── MY FINANCES (resident, solo lectura) ──────────────────── */
async function renderMyFinances() {
  const client = window.SUPABASE?.client?.();
  if (!client) return;
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonthLabel = `${today.toLocaleDateString('es-MX', { month: 'long' })} ${currentYear}`;

  if (!myFinDataByYear) {
    const generationAtFetchStart = myFinGeneration;
    const [curRes, prevRes] = await Promise.all([
      client.rpc('fn_resident_finances_summary', { p_year: currentYear, p_current_month_label: currentMonthLabel }),
      client.rpc('fn_resident_finances_summary', { p_year: currentYear - 1, p_current_month_label: currentMonthLabel }),
    ]);
    if (curRes.error) { console.error('fn_resident_finances_summary failed', curRes.error); return; }
    if (prevRes.error) { console.error('fn_resident_finances_summary failed', prevRes.error); return; }
    if (generationAtFetchStart !== myFinGeneration) return; // sesión cerrada mientras se esperaba la respuesta — descartar
    myFinDataByYear = { [currentYear]: curRes.data || [], [currentYear - 1]: prevRes.data || [] };
  }
  const dataByYear = myFinDataByYear;

  const allMonthNames = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  // month_start viene como 'YYYY-MM-DD'; no usar `new Date(string)` directo
  // (se interpreta como UTC medianoche y se corre un mes atrás en México) —
  // mismo cuidado que ya usa fmtDate() al inicio de este archivo.
  function monthIdxOf(s) { const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? +m[2]-1 : 0; }
  function halfRows(year, half) {
    const rows = dataByYear[year] || [];
    const startIdx = half === 1 ? 0 : 6;
    return rows.filter(r => { const idx = monthIdxOf(r.month_start); return idx >= startIdx && idx < startIdx + 6; });
  }
  function halfHasData(year, half) {
    return halfRows(year, half).some(r => Number(r.month_income) > 0 || Number(r.month_expense) > 0);
  }

  const options = [];
  [currentYear - 1, currentYear].forEach(y => {
    [1, 2].forEach(half => { if (halfHasData(y, half)) options.push({ year: y, half }); });
  });
  const currentHalf = today.getMonth() < 6 ? 1 : 2;
  if (!options.some(o => o.year === currentYear && o.half === currentHalf)) {
    options.push({ year: currentYear, half: currentHalf });
  }
  options.sort((a, b) => a.year - b.year || a.half - b.half);

  const yearSel = document.getElementById('myFinChartYear');
  if (yearSel && yearSel.children.length === 0) {
    options.forEach(o => {
      const opt = document.createElement('option');
      opt.value = `${o.year}-${o.half}`;
      opt.textContent = o.half === 1 ? `${o.year} (Ene-Jun)` : `${o.year} (Jul-Dic)`;
      yearSel.appendChild(opt);
    });
    yearSel.value = `${currentYear}-${currentHalf}`;
  }
  const [selYearStr, selHalfStr] = (yearSel?.value || `${currentYear}-${currentHalf}`).split('-');
  const rows = halfRows(Number(selYearStr), Number(selHalfStr));

  const totalIncome  = Number((dataByYear[currentYear] || [])[0]?.total_income)  || 0;
  const totalExpense = Number((dataByYear[currentYear] || [])[0]?.total_expense) || 0;
  const balance = totalIncome - totalExpense;
  const maintPaid   = Number((dataByYear[currentYear] || [])[0]?.maintenance_paid_count) || 0;
  const maintTotal  = Number((dataByYear[currentYear] || [])[0]?.maintenance_total_residents) || 0;
  const maintExempt = Number((dataByYear[currentYear] || [])[0]?.maintenance_exempt_count) || 0;

  const area = document.getElementById('myFinMetrics');
  if (area) area.innerHTML = `
    <div class="metric"><div class="metric-label">Balance total</div><div class="metric-value" style="color:${balance>=0?'var(--navy)':'var(--c-red)'}">${fmt(balance)}</div></div>
    <div class="metric"><div class="metric-label">Ingresos totales</div><div class="metric-value">${fmt(totalIncome)}</div></div>
    <div class="metric"><div class="metric-label">Egresos totales</div><div class="metric-value">${fmt(totalExpense)}</div></div>
    <div class="metric"><div class="metric-label">Mantenimientos pagados</div><div class="metric-value">${maintPaid}/${maintTotal}</div><div class="metric-change">${maintExempt} exento(s)</div></div>`;

  const monthNames = rows.map(r => allMonthNames[monthIdxOf(r.month_start)]);
  const incomes  = rows.map(r => Number(r.month_income)  || 0);
  const expenses = rows.map(r => Number(r.month_expense) || 0);

  if (myFinChartInstance) myFinChartInstance.destroy();
  const ctx = document.getElementById('myFinChart');
  if (ctx) myFinChartInstance = new Chart(ctx, {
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

/* ── UPLOAD VOUCHER (resident) ─────────────────────────────── */
function populatePayMonthOptions() {
  const sel = document.getElementById('payMonth');
  if (!sel) return;
  const monthNames = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  const year = new Date().getFullYear();
  const currentMonthIdx = new Date().getMonth();
  // Incluye el año siguiente para poder pagar por adelantado.
  sel.innerHTML = [year, year + 1].map(y =>
    monthNames.map((m, i) => `<option ${y===year&&i===currentMonthIdx?'selected':''}>${m} ${y}</option>`).join('')
  ).join('');
  fillMonthToOptions('payMonthTo', sel.value);
}

function openModalUploadPayment() {
  const res    = DB.residents.find(r => r.userId===currentUser?.id||r.user_id===currentUser?.id||r.email===currentUser?.email);
  const status = res?.status || currentUser?.deptoStatus || currentUser?.depto_status || (currentUser?.depto ? 'approved' : 'pending');
  if (status !== 'approved') { showToast('Tu departamento aún no ha sido verificado', 'error'); return; }
  populatePayMonthOptions();
  const payTypeSel = document.getElementById('payType');
  if (payTypeSel) {
    const options = currentUser?.exento_mantenimiento
      ? [['Multa','Multa'],['Adeudo','Adeudo'],['Extraordinaria','Cuota extraordinaria']]
      : [['Mantenimiento','Mantenimiento mensual'],['Multa','Multa'],['Adeudo','Adeudo'],['Extraordinaria','Cuota extraordinaria']];
    payTypeSel.innerHTML = options.map(([v,l]) => `<option value="${v}">${l}</option>`).join('');
  }
  document.getElementById('payAmount').value    = '';
  document.getElementById('payDate').value      = new Date().toISOString().split('T')[0];
  document.getElementById('uploadFileName').textContent = 'Sin archivo seleccionado';
  onPayTypeChange();
  openModal('modalUploadPayment');
}

/* Una cuota extraordinaria no se vincula a un mes específico — el pago
   queda registrado solo con la fecha de pago (#payDate). */
function onPayTypeChange() {
  const type = document.getElementById('payType')?.value;
  const isExtraordinaria = type === 'Extraordinaria';
  const monthField = document.getElementById('payMonthField');
  const grid = document.getElementById('payMonthAmountGrid');
  monthField?.classList.toggle('hidden', isExtraordinaria);
  document.getElementById('payMonthToField')?.classList.toggle('hidden', type !== 'Mantenimiento');
  if (grid) grid.style.gridTemplateColumns = isExtraordinaria ? '1fr' : '1fr 1fr';
}

function simulateUpload() { document.getElementById('payFile').click(); }
function fileSelected(input) {
  document.getElementById('uploadFileName').textContent = input.files[0] ? input.files[0].name : 'Sin archivo';
}

async function savePayment() {
  const month       = document.getElementById('payMonth').value;
  const amount      = parseFloat(document.getElementById('payAmount').value);
  const paymentDate = document.getElementById('payDate').value;
  const file        = document.getElementById('payFile')?.files?.[0] || null;

  if (!amount) { showToast('Ingresa el monto pagado', 'error'); return; }
  if (!file)   { showToast('Adjunta el comprobante de pago', 'error'); return; }

  const res = DB.residents.find(r =>
    r.userId===currentUser.id||r.user_id===currentUser.id||r.email===currentUser.email
  ) || { depto: currentUser.depto || '—' };

  const client = window.SUPABASE?.client?.();
  if (!client) { showToast('Sin conexión con Supabase', 'error'); return; }

  let voucherUrl = null;

  // Subir imagen a Supabase Storage
  try {
    showToast('Subiendo comprobante...', 'success');
    const today = new Date();
    const mm    = String(today.getMonth()+1).padStart(2,'0');
    const yyyy  = today.getFullYear();
    const nameParts = file.name.split('.');
    const ext = nameParts.length > 1 ? nameParts.pop() : 'jpg';
    const fileName = `${yyyy}-${mm}-${res.depto}-C_${Date.now()}.${ext}`;
    const { error: uploadError } = await client.storage
      .from('comprobantes').upload(fileName, file, { cacheControl:'3600', upsert:false });
    if (uploadError) throw uploadError;
    const { data: { publicUrl } } = client.storage.from('comprobantes').getPublicUrl(fileName);
    voucherUrl = publicUrl;
  } catch(err) {
    console.error('Storage upload failed', err);
    showToast('Error al subir imagen: ' + (err?.message || err), 'error');
    return;
  }

  // Guardar registro de pago
  const payType = document.getElementById('payType')?.value || 'Mantenimiento';
  // La columna payments.month no se confirmó que acepte NULL — para
  // Extraordinaria (campo oculto, ver onPayTypeChange) se deriva un valor de
  // compatibilidad a partir de la fecha de pago en vez de pedirlo al usuario.
  const monthValue = payType === 'Extraordinaria' ? monthLabelFromDate(paymentDate) : month;
  const monthTo = payType === 'Mantenimiento' ? document.getElementById('payMonthTo')?.value : '';
  const payRecord = toDbPayment({ month: monthValue, monthTo, amount, voucherUrl, paymentDate, category: payType }, currentUser, res.depto);
  try {
    const rows = await window.SUPABASE.insert('payments', payRecord);
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row) throw new Error('Supabase no devolvió el registro insertado');
    row.residentId   = row.resident_id;
    row.residentName = row.resident_name;
    row.sentDate      = row.sent_date;
    row.voucherUrl    = row.voucher_url;
    DB.payments.push(normalizePayment(row));
  } catch(err) {
    console.error('Supabase insert payment failed', err);
    showToast('Error al guardar el pago: ' + (err?.message || err), 'error');
    return;
  }

  closeModal('modalUploadPayment');
  renderMyPayments();
  showToast('✓ Comprobante enviado con imagen');
}

/* ── CONTACTS (resident view) ──────────────────────────────── */
function renderContacts() {
  const c = DB.contacts;
  const area = document.getElementById('contactsArea');
  if (!area) return;
  area.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-bottom:1.5rem">
      <!-- Administración -->
      <div class="card" style="padding:1.5rem">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:1.25rem">
          <div style="width:44px;height:44px;border-radius:50%;background:var(--gold-light);display:flex;align-items:center;justify-content:center;flex-shrink:0">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><path d="M20 7H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
          </div>
          <div><div style="font-size:15px;font-weight:600;color:var(--navy)">${c.admin.name}</div><div style="font-size:12px;color:var(--mist)">Oficina general</div></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <a href="tel:${c.admin.phone1.number}" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.18h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.69a16 16 0 0 0 6 6l.72-.97a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 21.28 16z"/></svg><div><div class="cr-main">${c.admin.phone1.display}</div><div class="cr-sub">${c.admin.phone1.label}</div></div></a>
          <a href="tel:${c.admin.phone2.number}" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg><div><div class="cr-main">${c.admin.phone2.display}</div><div class="cr-sub">${c.admin.phone2.label}</div></div></a>
          <a href="https://wa.me/${c.admin.whatsapp.replace('+','')}" target="_blank" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#25D366" stroke-width="2"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg><div><div class="cr-main">WhatsApp</div><div class="cr-sub">Mensajes y comprobantes</div></div></a>
          <a href="mailto:${c.admin.email}" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg><div><div class="cr-main">${c.admin.email}</div><div class="cr-sub">Correo electrónico</div></div></a>
        </div>
        <div style="margin-top:10px;padding:8px 12px;background:var(--c-bg);border-radius:var(--r-md);font-size:12px;color:var(--c-text-2)"><strong>Horario:</strong> ${c.admin.hours}</div>
      </div>
      <!-- Caseta -->
      <div class="card" style="padding:1.5rem">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:1.25rem">
          <div style="width:44px;height:44px;border-radius:50%;background:var(--c-amber-light);display:flex;align-items:center;justify-content:center;flex-shrink:0">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          </div>
          <div><div style="font-size:15px;font-weight:600;color:var(--navy)">${c.caseta.name}</div><div style="font-size:12px;color:var(--mist)">Vigilancia 24/7</div></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <a href="tel:${c.caseta.phone1.number}" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.18h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.69a16 16 0 0 0 6 6l.72-.97a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 21.28 16z"/></svg><div><div class="cr-main">${c.caseta.phone1.display}</div><div class="cr-sub">${c.caseta.phone1.label}</div></div></a>
          <a href="tel:${c.caseta.phone2.number}" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="2"><rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg><div><div class="cr-main">${c.caseta.phone2.display}</div><div class="cr-sub">${c.caseta.phone2.label}</div></div></a>
          <a href="https://wa.me/${c.caseta.whatsapp.replace('+','')}" target="_blank" class="contact-row"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#25D366" stroke-width="2"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg><div><div class="cr-main">WhatsApp caseta</div><div class="cr-sub">Visitas y accesos</div></div></a>
        </div>
        <div style="margin-top:10px;padding:8px 12px;background:var(--c-amber-light);border-radius:var(--r-md);font-size:12px;color:var(--c-amber);font-weight:500">${c.caseta.hours}</div>
      </div>
    </div>
    <!-- Emergencias -->
    <div class="card" style="padding:1.25rem;margin-bottom:1rem">
      <div style="font-size:13px;font-weight:600;color:var(--navy);margin-bottom:10px">Números de emergencia</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px">
        ${c.emergency.map(e=>`<a href="tel:${e.number}" class="emerg-btn ${e.color}"><div><div class="eb-num">${e.label}</div><div class="eb-label">${e.desc}</div></div></a>`).join('')}
      </div>
    </div>
    <div class="card" style="padding:1.25rem">
      <div style="font-size:13px;font-weight:600;color:var(--mist);margin-bottom:.75rem">Zona de peligro</div>
      <button onclick="deleteAccountWeb()"
        style="background:#fff;color:#c0392b;border:1.5px solid #c0392b;border-radius:8px;
               padding:.6rem 1.25rem;font-size:.9rem;cursor:pointer;font-family:inherit;font-weight:600">
        Eliminar mi cuenta
      </button>
    </div>`;
}

/* ── RECEIPT VIEWER & PDF ──────────────────────────────────── */
function buildReceiptHTML(p) {
  const recNum       = p.receiptNum || p.receipt_num;
  const approvedDate = p.approvedDate || p.approved_date || new Date().toISOString().split('T')[0];
  const resName      = p.residentName || p.resident_name || '—';
  const _esc         = typeof escH === 'function' ? escH : s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const concept      = _esc((p.category === 'Multa' || p.category === 'Adeudo' || p.category === 'Extraordinaria')
    ? (p.description || p.category)
    : (p.coversFullYear ? `Cuota de mantenimiento — Año completo ${p.periodYear || ''}`.trim() : 'Cuota de mantenimiento mensual'));

  return `
    <div class="receipt">
      <img src="assets/LogoM3.svg" alt="" class="receipt-watermark" onerror="this.style.display='none'">
      <div class="receipt-content">
        <div class="receipt-header">
          <div>
            <div class="receipt-logo">Real Molinos 3</div>
            <div style="font-size:10px;color:var(--mist)">Privada</div>
          </div>
          <div class="receipt-num"><strong style="color:var(--navy)">${_esc(recNum)}</strong><br>${fmtDate(approvedDate)}</div>
        </div>
        <div class="receipt-row"><span class="key">Residente</span><span>${_esc(resName)}</span></div>
        <div class="receipt-row"><span class="key">Departamento</span><span>${_esc(p.depto||'—')}</span></div>
        <div class="receipt-row"><span class="key">Concepto</span><span>${concept}</span></div>
        ${p.category !== 'Extraordinaria' ? `<div class="receipt-row"><span class="key">Período</span><span>${_esc(paymentMonthsText(p))}</span></div>` : ''}
        <div class="receipt-row"><span class="key">Fecha de pago</span><span>${p.paymentDate||p.payment_date ? fmtDate(p.paymentDate||p.payment_date) : fmtDate(approvedDate)}</span></div>
        <div class="receipt-row"><span class="key">Fecha aprobación</span><span>${fmtDate(approvedDate)}</span></div>
        <div class="receipt-row"><span class="key">Referencia</span><span>${_esc(recNum)}</span></div>
        <div class="receipt-total"><span>Total pagado</span><span>${fmt(p.amount)}</span></div>
        <div class="receipt-sig">
          <div class="sig-box"><img src="assets/firma-administracion.png" alt="Firma de administración" class="sig-img" onerror="this.style.display='none'"></div>
          <div class="sig-caption">Administración: Itzel Loredo</div>
        </div>
      </div>
    </div>`;
}

function showReceipt(id) {
  const p = DB.payments.find(p => p.id === id);
  if (!p || !(p.receiptNum || p.receipt_num)) return;
  document.getElementById('receiptContent').innerHTML = buildReceiptHTML(p);
  updateReceiptDownloadButton(p);
  openModal('modalReceipt');
}

function updateReceiptDownloadButton(p) {
  const btn = document.getElementById('btnDownloadReceipt');
  if (!btn) return;
  btn.textContent = '⬇ Descargar';
  btn.disabled = false;
  btn.onclick = () => downloadReceipt(p);
}

/* ── Descarga genérica de archivos (recibos, comprobantes) ───── */
function downloadBlob(blob, filename) {
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(blobUrl);
}

async function downloadUrlAsFile(url, filename) {
  const res = await fetch(url);
  const blob = await res.blob();
  downloadBlob(blob, filename);
}

async function downloadReceipt(p) {
  const btn = document.getElementById('btnDownloadReceipt');
  const recNum = p.receiptNum || p.receipt_num || 'recibo';
  const fileName = `${recNum}.jpg`;
  if (btn) { btn.disabled = true; btn.textContent = '⬇ Descargando...'; }
  try {
    // Siempre se regenera (no se reusa receipt_url cacheado): si el recibo ya
    // se había generado antes con un template viejo, descargar la URL cacheada
    // serviría una imagen desactualizada (p.ej. sin la marca de agua).
    const blob = await generateReceiptImageBlob(p);
    downloadBlob(blob, fileName);
    uploadReceiptImage(p, blob)
      .then(newUrl => {
        window.SUPABASE.update('payments', p.id, { receipt_url: newUrl }).catch(()=>{});
        p.receiptUrl = newUrl; p.receipt_url = newUrl;
        if (typeof renderMyPayments === 'function') renderMyPayments();
      })
      .catch(e => {
        console.error('No se pudo guardar el recibo en Storage', e);
        showToast('El recibo se descargó, pero no se pudo guardar en Storage: '+(e?.message||e), 'error');
      });
  } catch (e) {
    console.error('No se pudo descargar el recibo', e);
    showToast('No se pudo generar el recibo', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '⬇ Descargar'; }
  }
}

/* Espera a que todas las <img> dentro de un contenedor terminen de cargar
   (o fallen) antes de que html2canvas tome la foto — si no, captura el
   recibo antes de que la marca de agua/logo haya cargado y sale en blanco. */
function waitForImages(container) {
  const imgs = Array.from(container.querySelectorAll('img'));
  return Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(resolve => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  })));
}

/* Tamaño intrínseco real del SVG (su viewBox) — un <img> apuntando a un SVG
   sin atributos width/height propios reporta naturalWidth/Height = 300x150
   (el tamaño de reemplazo por defecto del navegador), NO el del viewBox.
   Usar ese valor falso producía un PNG de baja resolución y con relación de
   aspecto incorrecta: de ahí salía pixelado y descentrado al capturarlo. */
const LOGO_SRC_W = 800, LOGO_SRC_H = 600;

/* Rasteriza el logo a un PNG ya centrado y "contenido" dentro de un cuadro
   de boxW×boxH (a una resolución varias veces mayor para que quede nítido),
   para no depender de que html2canvas soporte bien object-fit/centrado. */
const __logoDataUrlCache = {};
function getLogoDataUrl(boxW, boxH) {
  const key = Math.round(boxW) + 'x' + Math.round(boxH);
  if (!__logoDataUrlCache[key]) {
    __logoDataUrlCache[key] = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const supersample = 3;
        const canvas = document.createElement('canvas');
        canvas.width  = Math.round(boxW * supersample);
        canvas.height = Math.round(boxH * supersample);
        const scale = Math.min(canvas.width / LOGO_SRC_W, canvas.height / LOGO_SRC_H);
        const drawW = LOGO_SRC_W * scale, drawH = LOGO_SRC_H * scale;
        const dx = (canvas.width - drawW) / 2, dy = (canvas.height - drawH) / 2;
        canvas.getContext('2d').drawImage(img, dx, dy, drawW, drawH);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = reject;
      img.src = 'assets/LogoM3.svg';
    });
  }
  return __logoDataUrlCache[key];
}

/* Renderiza el recibo a una imagen JPEG comprimida (peso mínimo), recortada
   exactamente al tamaño del recibo — sin espacios en blanco alrededor. */
async function generateReceiptImageBlob(p) {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.left     = '-9999px';
  container.style.top      = '0';
  container.style.width    = '480px'; // = max-width de .receipt, sin margen extra
  container.style.background = '#fff';
  container.innerHTML = buildReceiptHTML(p);
  document.body.appendChild(container);
  try {
    const receiptEl = container.querySelector('.receipt') || container;
    const watermark = container.querySelector('.receipt-watermark');
    if (watermark) {
      try {
        const rect = watermark.getBoundingClientRect();
        watermark.src = await getLogoDataUrl(rect.width || 400, rect.height || 400);
        watermark.style.objectFit = 'fill'; // ya viene centrado/contenido en el PNG
      } catch(e) { console.warn('No se pudo incrustar la marca de agua', e); }
    }
    await waitForImages(container);
    const canvas = await html2canvas(receiptEl, { scale: 1.5, backgroundColor: '#ffffff', useCORS: true });
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  } finally {
    container.remove();
  }
}

async function uploadReceiptImage(p, blob) {
  const client = window.SUPABASE?.client?.();
  if (!client) throw new Error('Sin conexión con Supabase');
  const recNum = p.receiptNum || p.receipt_num;
  if (!recNum) throw new Error('El pago no tiene número de recibo');
  const imgBlob  = blob || await generateReceiptImageBlob(p);
  const fileName = `${p.depto||'SIN-DEPTO'}/${recNum}.jpg`;
  const { error: uploadError } = await client.storage
    .from('recibos').upload(fileName, imgBlob, { cacheControl:'3600', upsert:true, contentType:'image/jpeg' });
  if (uploadError) throw uploadError;
  const { data: { publicUrl } } = client.storage.from('recibos').getPublicUrl(fileName);
  return publicUrl;
}

/* ── HELPERS ────────────────────────────────────────────────── */
let __modalZTop = 100;
function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.zIndex = String(++__modalZTop);
  el.classList.add('open');
}
function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('open');
  el.style.zIndex = '';
}

function showAlert(elId, msg, type) {
  const el = document.getElementById(elId);
  if (el) {
    el.innerHTML = `<div class="alert alert-${type}">${msg}</div>`;
    setTimeout(() => { if (el) el.innerHTML = ''; }, 6000);
  }
}

let toastTimer = null;
function showToast(msg, type = 'success') {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:999;padding:10px 18px;border-radius:8px;font-size:13px;font-weight:500;transition:opacity 0.3s;border:1px solid;';
    document.body.appendChild(t);
  }
  if (type === 'error') {
    t.style.background = '#8B2020'; t.style.color = 'white'; t.style.borderColor = '#8B2020';
  } else {
    t.style.background = '#001534'; t.style.color = '#C89A2B'; t.style.borderColor = '#C89A2B';
  }
  t.textContent = msg; t.style.opacity = '1';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.style.opacity = '0'; }, 3500);
}

/* ── REGLAMENTO (resident view) ──────────────────────────────── */
function renderMyReglamento() {
  const area = document.getElementById('myReglamentoArea');
  if (!area) return;
  const url = DB.settings.reglamentoUrl;
  if (!url) {
    area.innerHTML = `<div class="card" style="text-align:center;padding:2.5rem;color:var(--mist)">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="margin-bottom:1rem;opacity:.4"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <div style="font-size:14px">El reglamento aún no ha sido publicado por la administración.</div>
    </div>`;
    return;
  }
  const escapedUrl = String(url).replace(/"/g,'&quot;');
  area.innerHTML = `
    <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:1.25rem;margin-bottom:1rem">
      <div style="display:flex;align-items:center;gap:12px">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" stroke-width="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/></svg>
        <div>
          <div style="font-weight:600;color:var(--navy)">Reglamento Interno</div>
          <div style="font-size:12px;color:var(--mist)">Real Molinos 3 Privada</div>
        </div>
      </div>
      <a href="${escapedUrl}" download="Reglamento-RealMolinos3.pdf" target="_blank" class="btn btn-gold btn-sm">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Descargar PDF
      </a>
    </div>
    <iframe src="${escapedUrl}" width="100%" height="600" style="border:1px solid var(--gold-light);border-radius:8px;display:block"></iframe>`;
}

document.querySelectorAll('.modal-overlay').forEach(m => {
  m.addEventListener('click', e => { if (e.target === m) m.classList.remove('open'); });
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
});

/* ── ORDENAR TABLAS ─────────────────────────────────────────
   Clic (o Enter) en el encabezado de cualquier tabla: ascendente, y otra vez
   descendente. Ordena por lo que muestra la celda (monto, fecha, mes o texto)
   y mantiene el orden cuando la tabla se vuelve a dibujar. */
const SORT_MONTHS = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const sortCollator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
const sortedTables = new WeakSet();

function sortKey(cell) {
  const t = (cell?.textContent || '').trim().toLowerCase();
  if (!t || t === '—') return null;
  let m = t.match(/^([+\-−]?)\s*\$\s*([\d,]+(?:\.\d+)?)/);
  if (m) return Number(m[2].replace(/,/g, '')) * (m[1] && m[1] !== '+' ? -1 : 1);
  m = t.match(/^(\d{1,2})[\s\-/]+(?:de\s+)?([a-z]{3,})\.?[\s\-/]+(?:de\s+)?(\d{4})/);
  if (m) {
    const i = SORT_MONTHS.findIndex(x => x.startsWith(m[2].slice(0, 3)));
    if (i >= 0) return Number(m[3]) * 10000 + (i + 1) * 100 + Number(m[1]);
  }
  m = t.match(/^([a-z]+)\s+(?:de\s+)?(\d{4})/);
  if (m && SORT_MONTHS.includes(m[1])) return Number(m[2]) * 10000 + (SORT_MONTHS.indexOf(m[1]) + 1) * 100;
  m = t.match(/^año completo\s+(\d{4})/);
  if (m) return Number(m[1]) * 10000;
  return t;
}

function compareSortKeys(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a !== typeof b) return typeof a === 'number' ? -1 : 1;
  return sortCollator.compare(a, b);
}

function applyTableSort(table) {
  const th = table.querySelector('th[aria-sort]');
  const body = table.tBodies[0];
  if (!th || !body) return;
  const dir = th.getAttribute('aria-sort') === 'descending' ? -1 : 1;
  const rows = [...body.rows];
  if (rows.some(r => r.cells.length <= th.cellIndex)) return; // fila de "sin resultados"
  rows.map(row => ({ row, key: sortKey(row.cells[th.cellIndex]) }))
    .sort((a, b) => a.key === null || b.key === null
      ? (a.key === null) - (b.key === null) // los vacíos siempre al final
      : dir * compareSortKeys(a.key, b.key))
    .forEach(x => body.appendChild(x.row));
}

function sortTableBy(th) {
  const table = th.closest('table');
  const next = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
  table.querySelectorAll('th[aria-sort]').forEach(x => x.removeAttribute('aria-sort'));
  th.setAttribute('aria-sort', next);
  applyTableSort(table);
  if (!sortedTables.has(table) && table.tBodies[0]) {
    sortedTables.add(table);
    const observer = new MutationObserver(() => { applyTableSort(table); observer.takeRecords(); });
    observer.observe(table.tBodies[0], { childList: true });
  }
}

document.addEventListener('click', e => {
  const th = e.target.closest?.('thead th[tabindex]');
  if (th) sortTableBy(th);
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const th = e.target.closest?.('thead th[tabindex]');
  if (th) { e.preventDefault(); sortTableBy(th); }
});
