/* ================================================================
   Real Molinos 3 — Sincronización Supabase
   Normaliza nombres de columna snake_case → camelCase
   ================================================================ */

function normalizeUser(u) {
  if (!u) return u;
  return { ...u,
    pass:         u.pass         || u.password_hash || '',
    password_hash:u.password_hash|| u.pass          || '',
    deptoStatus:  u.deptoStatus  || u.depto_status  || 'pending',
    depto_status: u.depto_status || u.deptoStatus   || 'pending',
  };
}
function normalizePayment(p) {
  if (!p) return p;
  return { ...p,
    residentId:   p.residentId   || p.resident_id   || null,
    residentName: p.residentName || p.resident_name || '',
    sentDate:     p.sentDate     || p.sent_date     || '',
    approvedDate: p.approvedDate || p.approved_date || null,
    paymentDate:  p.paymentDate  || p.payment_date  || null,
    receiptNum:   p.receiptNum   || p.receipt_num   || null,
    receiptUrl:   p.receiptUrl   || p.receipt_url   || null,
    voucherUrl:   p.voucherUrl   || p.voucher_url   || null,
    type:         p.type         || 'income',
    description:  p.description  || '',
    category:     p.category     || '',
    reference:    p.reference    || '',
    notes:        p.notes        || '',
    provider:     p.provider     || '',
    coversFullYear: !!p.covers_full_year,
    periodYear:     p.period_year ?? null,
    periodFrom:     p.period_from || null,
    periodTo:       p.period_to   || null,
  };
}
// Cargo creado por el admin (multa/adeudo/cuota extraordinaria) que el residente
// aún debe pagar. Si trae voucher_url es el comprobante que subió el residente
// para pagarlo, no el cargo.
function isFineChargeRecord(p) {
  return (p.category === 'Multa' || p.category === 'Adeudo' || p.category === 'Extraordinaria') && !p.voucherUrl && !p.voucher_url;
}

/* ── Tipo de pago ────────────────────────────────────────────────
   Mensualidad y Anualidad se guardan como category 'Mantenimiento'; la
   anualidad además cubre 12 meses con period_from/period_to. */
const PAYMENT_TYPES = ['Mensualidad', 'Anualidad', 'Extraordinaria', 'Multa', 'Adeudo'];
const PAYMENT_TYPE_LABELS = { Mensualidad: 'Mensualidad', Anualidad: 'Anualidad', Extraordinaria: 'Cuota extraordinaria', Multa: 'Multa', Adeudo: 'Adeudo' };
const isMonthlyType = type => type === 'Mensualidad' || type === 'Anualidad';

function paymentType(p) {
  if (p.category === 'Multa' || p.category === 'Adeudo' || p.category === 'Extraordinaria') return p.category;
  if (p.coversFullYear || p.covers_full_year) return 'Anualidad';
  const [y1, m1] = String(p.periodFrom || p.period_from || '').split('-').map(Number);
  const [y2, m2] = String(p.periodTo   || p.period_to   || '').split('-').map(Number);
  return y1 && y2 && (y2 - y1) * 12 + (m2 - m1) >= 11 ? 'Anualidad' : 'Mensualidad';
}
/* Columnas de payments para un tipo: mensualidad/anualidad usan el mes elegido;
   los demás tipos toman el mes de la fecha de pago. */
function paymentTypeColumns(type, monthLabel, monthTo, paymentDate) {
  if (!isMonthlyType(type)) return { category: type, month: monthLabelFromDate(paymentDate), period_from: null, period_to: null };
  let to = monthTo;
  if (type === 'Anualidad') {
    const [y, m] = monthLabelToDate(monthLabel).split('-').map(Number);
    const end = new Date(y, m - 1 + 11, 1);
    to = `${_MONTH_NAMES[end.getMonth()]} ${end.getFullYear()}`;
  }
  return { category: 'Mantenimiento', month: monthLabel, period_from: null, period_to: null, ...periodColumns(monthLabel, to) };
}
/* Muestra u oculta los campos de mes de un formulario según el tipo. */
function togglePaymentTypeFields(type, { month, monthLabel, monthTo, grid }) {
  const show = isMonthlyType(type);
  document.getElementById(month)?.classList.toggle('hidden', !show);
  document.getElementById(monthTo)?.classList.toggle('hidden', type !== 'Mensualidad');
  const label = document.getElementById(monthLabel);
  if (label) label.textContent = type === 'Anualidad' ? 'Mes de inicio (12 meses)' : 'Mes de pago';
  const g = document.getElementById(grid);
  if (g) g.style.gridTemplateColumns = show ? '1fr 1fr' : '1fr';
}
function paymentTypeOptions(types, selected) {
  return types.map(t => `<option value="${t}"${t === selected ? ' selected' : ''}>${PAYMENT_TYPE_LABELS[t]}</option>`).join('');
}

/* ── Periodo cubierto (pagos de varios meses) ────────────────────
   period_from/period_to son el primer día del mes inicial y final. Si no
   existen, el pago cubre solo payments.month. */
function monthLabelToDate(label) {
  const m = String(label||'').trim().match(/^(\S+)\s+(\d{4})$/);
  const idx = m ? _MONTH_NAMES.findIndex(n => n.toLowerCase() === m[1].toLowerCase()) : -1;
  return idx < 0 ? null : `${m[2]}-${String(idx+1).padStart(2,'0')}-01`;
}
function dateToMonthLabel(date) {
  const [y, m] = String(date).split('-');
  return `${_MONTH_NAMES[+m-1]} ${y}`;
}
function paymentMonthsText(p) {
  const from = p.periodFrom || p.period_from, to = p.periodTo || p.period_to;
  if (from && to && from !== to) return `${dateToMonthLabel(from)} a ${dateToMonthLabel(to)}`;
  return p.month || '—';
}
/* Llena un <select> "Hasta" con los 12 meses siguientes al mes inicial. */
function fillMonthToOptions(selectId, startLabel) {
  const sel = document.getElementById(selectId);
  const start = monthLabelToDate(startLabel);
  if (!sel) return;
  let html = '<option value="">Solo ese mes</option>';
  if (start) {
    const [y, m] = start.split('-').map(Number);
    for (let i = 1; i <= 12; i++) {
      const d = new Date(y, m - 1 + i, 1);
      const label = `${_MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`;
      html += `<option value="${label}">${label} (${i+1} meses)</option>`;
    }
  }
  sel.innerHTML = html;
}
/* Columnas period_* para insertar; vacío si el pago es de un solo mes. */
function periodColumns(fromLabel, toLabel) {
  const from = monthLabelToDate(fromLabel), to = monthLabelToDate(toLabel);
  return from && to ? { period_from: from, period_to: to } : {};
}

/* Enlace temporal (1 h) para ver un archivo de comprobantes/recibos. La BD
   sigue guardando la URL pública de siempre, así que los registros existentes
   funcionan igual; si no se puede firmar se usa la URL original. */
async function signedFileUrl(url) {
  // La fila la puede escribir un residente: solo se aceptan archivos de
  // nuestro propio Storage, nunca una URL externa.
  const base = new URL(window.SUPABASE.config().url).origin + '/storage/v1/object/public/';
  const m = String(url||'').startsWith(base) && String(url).slice(base.length).match(/^(comprobantes|recibos)\/([^?]+)/);
  if (!m) return null;
  const client = window.SUPABASE?.client?.();
  if (!client) return url;
  const { data, error } = await client.storage.from(m[1]).createSignedUrl(decodeURIComponent(m[2]), 3600);
  if (error || !data?.signedUrl) { console.warn('No se pudo firmar el enlace', error); return url; }
  return data.signedUrl;
}

function normalizeNotification(n) {
  if (!n) return n;
  return { ...n,
    userId: n.userId !== undefined ? n.userId : n.user_id,
    user_id: n.user_id !== undefined ? n.user_id : n.userId,
    isRead: n.isRead !== undefined ? n.isRead : !!n.is_read,
    is_read: n.is_read !== undefined ? n.is_read : !!n.isRead,
  };
}

/* Cuenta de revisión de Google Play — es un residente real (para que el
   revisor de la tienda pueda ver esa vista), pero no debe aparecer en las
   listas/selects que usa el administrador. Se filtra solo ahí (ver
   visibleResidents() en admin.js), nunca en DB.residents completo, porque
   esta misma cuenta necesita encontrar su propio perfil al iniciar sesión. */
const HIDDEN_REVIEW_EMAILS = ['residente.demo@molino.com'];

/* Construye DB.residents como vista de DB.users (solo no-admin) */
function syncResidentsFromUsers() {
  DB.residents = DB.users
    .filter(u => u.role !== 'admin')
    .map(u => ({
      ...u,
      status:  u.depto_status || u.deptoStatus || 'pending',
      userId:  u.id,
      user_id: u.id,
    }));
}

async function loadDB() {
  const sb = window.SUPABASE;
  if (!(sb && sb.config && sb.config().hasKey)) {
    console.warn('Supabase no configurado — usando datos locales vacíos');
    return;
  }
  try {
    const [users, payments, notifications, settingsRows] = await Promise.all([
      sb.listColumns('users', 'id,name,email,role,phone,depto,depto_status,fee,exento_mantenimiento,created_at'),
      sb.listColumns('payments', 'id,resident_id,resident_name,depto,month,amount,status,sent_date,approved_date,receipt_num,voucher_url,payment_date,receipt_url,type,description,category,reference,notes,provider,covers_full_year,period_year,period_from,period_to'),
      sb.listColumns('notifications', 'id,user_id,message,is_read,created_at').catch(e => { console.warn('Tabla notifications no disponible', e); return []; }),
      sb.list('settings').catch(e => { console.warn('Tabla settings no disponible (corre la migración SQL)', e); return []; }),
    ]);
    DB.users         = (users         || []).map(normalizeUser);
    DB.payments      = (payments      || []).map(normalizePayment);
    DB.notifications = (notifications || []).map(normalizeNotification);
    syncResidentsFromUsers();

    const settingsRow = Array.isArray(settingsRows) && settingsRows.find(s => s.id === 1);
    if (settingsRow) {
      if (settingsRow.contacts && Object.keys(settingsRow.contacts).length) DB.contacts = settingsRow.contacts;
      if (settingsRow.default_fee != null) DB.settings.defaultFee = settingsRow.default_fee;
      if (settingsRow.reglamento_url != null) DB.settings.reglamentoUrl = settingsRow.reglamento_url;
    }

    console.info('✅ DB cargada desde Supabase', {
      users: DB.users.length, residents: DB.residents.length,
      payments: DB.payments.length,
      notifications: DB.notifications.length
    });

    if (DB.users.length === 0)
      console.warn('⚠️ 0 usuarios — verifica que RLS esté desactivado en la tabla users');
  } catch (err) {
    console.error('❌ Error cargando Supabase', err);
  }
}

/* ── Helpers para insertar con mapeo de columnas ─────────────── */
function toDbPayment(obj, currentUser, depto) {
  return {
    resident_id:   currentUser.id,
    resident_name: currentUser.name,
    depto,
    amount:        obj.amount,
    status:        'pending',
    type:          'income',
    sent_date:     new Date().toISOString().split('T')[0],
    voucher_url:   obj.voucherUrl || null,
    payment_date:  obj.paymentDate || null,
    ...paymentTypeColumns(obj.type, obj.month, obj.monthTo, obj.paymentDate),
  };
}

/* Ingreso/egreso registrado directamente por administración (sin residente/voucher) */
function toDbTransaction(obj) {
  return {
    type:          obj.type,
    amount:        obj.amount,
    description:   obj.description || '',
    category:      obj.category    || '',
    reference:     obj.reference   || '',
    notes:         obj.notes       || '',
    provider:      obj.provider    || '',
    status:        'approved',
    approved_date: obj.date,
    payment_date:  obj.date,
    sent_date:     obj.date,
  };
}

window.addEventListener('load', async () => {
  // Espera a que supabase-js restaure la sesión persistida (si la hay) ANTES
  // de cargar la DB — si no, loadDB() corre como anon, y con RLS endurecido
  // (users/payments restringidos a `authenticated`) esa primera carga llega
  // vacía aunque el usuario ya tenga sesión guardada en localStorage. Para un
  // login nuevo (sin sesión previa) loadDB() se repite en doLogin().
  const client = window.SUPABASE?.client?.();
  if (client) { try { await client.auth.getSession(); } catch(e) { console.warn('No se pudo verificar sesión previa', e); } }
  await loadDB();
  if (typeof restoreSession === 'function') restoreSession();
});
