import * as repo from '../repo.js';
import { cop, parseMonto, hoyISO, MESES, claveMes, calendarioCuotas, primeraCuotaPorCorte, mensualAEa, vencimientoEnMes, repartirPago, planearAbono, EFECTOS_ABONO, agruparPorCompra } from '../calc.js';
import { esc, el, formulario, confirmar, alerta, intentar } from '../ui.js';
import { periodo } from '../periodo.js';
import { PALETA, NOMBRE_COLOR } from '../colores.js';
import { crearXLSX } from '../excel.js';

// Cuotas marcadas para pagar; se conserva al re-renderizar (las pagadas dejan de existir como pendientes).
const seleccion = new Set();
const verPagadas = new Set(); // tarjetas con el historial de pagos desplegado
const verCompras = new Set(); // tarjetas con la lista de compras desplegada
const verAbonos = new Set();  // tarjetas con los abonos y ajustes desplegados
const verGrupos = new Set();  // compras con sus cuotas desplegadas en la vista «Por compra»
let vistaCuotas = 'compra';   // 'compra' | 'mes'
const ORDENES = [['registro', 'Últimas registradas'], ['fecha', 'Fecha de compra']];
let ordenCompras = 'registro'; // orden de la lista de compras mientras la app esté abierta
let abierta = null;           // id de la tarjeta cuyo detalle se está viendo (null = lista de tarjetas)

const colorDe = (t) => PALETA[t.color] ?? PALETA[repo.COLORES_TARJETA[t.id % repo.COLORES_TARJETA.length]];
const camposDibujo = (t = {}) => [
  { name: 'fecha_corte', label: 'Fecha de corte (el día de cada mes; opcional)', type: 'date', value: t.fecha_corte },
  { name: 'ultimos4', label: 'Últimos 4 dígitos (opcional; nunca el número completo)', type: 'text', value: t.ultimos4, placeholder: '4821' },
  { name: 'cupo', label: 'Cupo (opcional, para ver cuánto va usado)', type: 'money', value: t.cupo || '' },
  { name: 'color', label: 'Color de la tarjeta', type: 'select', options: Object.entries(NOMBRE_COLOR), vacio: 'Automático', value: t.color },
];
const leerDibujo = (v) => ({ fecha_corte: v.fecha_corte, ultimos4: v.ultimos4, cupo: v.cupo.trim() ? parseMonto(v.cupo) : null, color: v.color });

const cuentasOpc = () => repo.cuentas().map((c) => [c.id, c.nombre]);
/** Campo para sacar parte del pago de otras cuentas; la de «Sale de la cuenta» pone el resto. */
const campoOtras = () => ({ name: 'otras', label: '', type: 'reparto', options: cuentasOpc(), agregarFila: '+ Pagar una parte desde otra cuenta' });
/** Partes del pago según el formulario: [{cuenta_id, monto}] numéricas y el error, si lo hay. */
const reparto = (v, total) => repartirPago(total, v.cuenta_id ? Number(v.cuenta_id) : null,
  (v.otras ?? []).map((o) => ({ cuenta_id: o.cuenta_id ? Number(o.cuenta_id) : null, monto: o.monto ? parseMonto(o.monto) : 0 })));
const otrasDe = (v, total) => reparto(v, total).partes.slice(1);
/** «Total · cuenta: valor · …» cuando el pago va dividido ('' si sale de una sola cuenta). */
const resumenReparto = (v, total) => {
  const { partes } = reparto(v, total);
  if (partes.length < 2) return '';
  const nombres = new Map(repo.cuentas().map((c) => [c.id, c.nombre]));
  return `<p>Total ${cop(total)} · ${partes.map((p) => `${esc(nombres.get(p.cuenta_id) ?? 'Sin elegir')}: <b>${cop(p.monto)}</b>`).join(' · ')}</p>`;
};

const mesCorto = (anio, mes) => `${MESES[mes - 1].slice(0, 3).toLowerCase()} ${anio}`;
const deudaDe = (cuotas) => cuotas.reduce((s, q) => s + q.capital, 0);
/** «deuda · próxima cuota · en cuántas · hasta cuándo» de una lista de cuotas pendientes. */
const resumenCuotas = (cuotas) => (cuotas.length
  ? `${cop(deudaDe(cuotas))} en ${cuotas.length} cuota${cuotas.length === 1 ? '' : 's'} · próxima ${cop(cuotas[0].valor)} (${mesCorto(cuotas[0].anio, cuotas[0].mes)})${cuotas.at(-1).valor !== cuotas[0].valor ? ` · última ${cop(cuotas.at(-1).valor)}` : ''} · termina ${mesCorto(cuotas.at(-1).anio, cuotas.at(-1).mes)}`
  : 'Saldada ✓');
const antesDespues = (nombre, antes, despues, extra = '') => `<p style="margin:8px 0 0"><b>${esc(nombre)}</b>${extra}<br>
  <span class="muted">Antes: ${resumenCuotas(antes)}</span><br>Queda: ${resumenCuotas(despues)}</p>`;

async function abonar(t, rerender) {
  const compras = repo.comprasConPendientes(t.id);
  if (!compras.length) return alerta('Esta tarjeta no tiene saldo pendiente.');
  const numero = (x) => (x ? parseMonto(x) : 0);
  const deUnaCuota = new Set(compras.filter((c) => c.num_cuotas === 1).map((c) => c.id));
  const datos = (v) => ({
    fecha: v.fecha, monto: numero(v.monto), cargos: numero(v.cargos), pagarMes: v.pagarMes, primeroUnaCuota: v.primeroUnaCuota, efecto: v.efecto,
    destino: (v.destino ?? []).filter((d) => !(v.primeroUnaCuota && deUnaCuota.has(d.id))).map((d) => ({ compra_id: d.id, monto: numero(d.monto) })),
  });
  const plan = (v) => planearAbono({ compras, ...datos(v) });
  /** Lo que se ve alrededor de los campos por compra: qué se cubre antes, cuánto debe cada una y cuánto falta repartir. */
  const estadoReparto = (x) => {
    const d = datos(x);
    const hayValor = d.monto > 0 && !!d.fecha;
    const p = planearAbono({ compras, ...d, monto: hayValor ? d.monto : 1, fecha: d.fecha || hoyISO(), pagarMes: hayValor && d.pagarMes, destino: [] });
    const filas = Object.fromEntries(compras.map((c) => [c.id, {
      oculta: d.primeroUnaCuota && deUnaCuota.has(c.id),
      nota: `debe ${cop(hayValor && c.id in p.debe ? p.debe[c.id] : deudaDe(c.pendientes))}`,
    }]));
    if (!hayValor) return { filas };
    const cubiertas = d.primeroUnaCuota ? p.porCompra.filter((y) => deUnaCuota.has(y.compra_id)).map((y) => compras.find((c) => c.id === y.compra_id).descripcion) : [];
    const resumen = [
      d.primeroUnaCuota ? `Compras a 1 cuota: <b>${cop(p.unaCuota)}</b>${cubiertas.length ? ` <span class="muted">(${esc(cubiertas.join(', '))})</span>` : ''}` : '',
      p.delMes ? `Cuotas del mes y vencidas: <b>${cop(p.delMes)}</b>` : '',
    ].filter(Boolean).join('<br>');
    const escrito = d.destino.reduce((s, y) => s + (y.monto > 0 ? y.monto : 0), 0);
    const falta = Math.round(p.sobrante - escrito);
    const pie = falta < 0 ? `<p class="err">Te pasaste por ${cop(-falta)}</p>`
      : `Por repartir: <b>${cop(falta)}</b>${falta === 0 ? ' ✓' : escrito ? '' : ' <span class="muted">· si no escribes nada, se reparte solo</span>'}`;
    return { resumen, filas, pie };
  };
  const v = await formulario({
    titulo: `Abonar a ${t.nombre}`,
    textoOk: 'Registrar abono',
    campos: [
      { name: 'monto', label: 'Valor del abono', type: 'money', required: true },
      { name: 'fecha', label: 'Fecha', type: 'date', value: hoyISO(), required: true },
      { name: 'cuenta_id', label: 'Sale de la cuenta', type: 'select', options: cuentasOpc(), vacio: '—', value: t.cuenta_id },
      campoOtras(),
      { name: 'cargos', label: 'Intereses o cargos incluidos en el abono (no bajan la deuda)', type: 'money' },
      { name: 'primeroUnaCuota', label: 'Primero cubrir las compras a 1 cuota', type: 'checkbox', value: false },
      { name: 'pagarMes', label: 'Primero pagar las cuotas del mes y las vencidas', type: 'checkbox', value: true },
      { name: 'efecto', label: 'Con lo que sobre, el banco va a', type: 'select', options: EFECTOS_ABONO },
      { name: 'destino', label: '¿Cuánto le abonas a cada deuda?', type: 'montos', estado: estadoReparto,
        items: compras.map((c) => ({ id: c.id, label: c.descripcion })) },
      { name: 'nota', label: 'Nota', type: 'text', value: `Abono ${t.nombre}` },
    ],
    validar: (x) => plan(x).error || reparto(x, numero(x.monto)).error,
    vistaPrevia: (x) => {
      const d = datos(x);
      if (!(d.monto > 0) || !d.fecha) return '';
      const p = plan(x);
      if (p.error) return `<p class="err">${esc(p.error)}</p>`;
      return `${p.porCompra.map((pc) => {
        const c = compras.find((y) => y.id === pc.compra_id);
        const quedan = pc.despues.filter((q) => !pc.pagar.includes(q.id));
        return antesDespues(c.descripcion, c.pendientes, quedan, pc.pagar.length ? ` <span class="muted">· ${pc.pagar.length} cuota${pc.pagar.length === 1 ? '' : 's'} pagada${pc.pagar.length === 1 ? '' : 's'}</span>` : '');
      }).join('')}${resumenReparto(x, d.monto)}`;
    },
  });
  if (!v) return;
  await intentar(() => {
    repo.abonarTarjeta({ tarjeta_id: t.id, ...datos(v), cuenta_id: v.cuenta_id ? Number(v.cuenta_id) : null, otras: otrasDe(v, numero(v.monto)), nota: v.nota });
    periodo.anio = Number(v.fecha.slice(0, 4)); periodo.mes = Number(v.fecha.slice(5, 7));
    rerender();
  });
}

/** Deja una compra como la muestra el extracto del banco (saldo y cuotas que faltan), sin crear movimientos. */
async function ajustar(t, rerender) {
  const compras = repo.comprasConPendientes(t.id);
  if (!compras.length) return alerta('Esta tarjeta no tiene saldo pendiente.');
  const enlazables = repo.movimientosEnlazables(t.id);
  const datos = (v) => ({
    compra_id: Number(v.compra_id), fecha: v.fecha, capital: v.capital === '' ? NaN : parseMonto(v.capital),
    num_cuotas: Number(v.num_cuotas), primera: v.primera ? v.primera.slice(0, 7) : null, movimiento_id: v.movimiento_id ? Number(v.movimiento_id) : null,
  });
  const falta = (d) => (!(d.capital >= 0) ? 'Indica cuánto falta por pagar (0 si quedó saldada).'
    : d.capital > 0 && !(d.num_cuotas >= 1 && d.num_cuotas <= 120) ? 'Indica en cuántas cuotas (1 a 120).' : null);
  const v = await formulario({
    titulo: `Ajustar al extracto · ${t.nombre}`,
    textoOk: 'Aplicar ajuste',
    campos: [
      { name: 'compra_id', label: 'Compra', type: 'select', options: compras.map((c) => [c.id, `${c.descripcion} · debe ${cop(deudaDe(c.pendientes))}`]) },
      { name: 'capital', label: 'Capital que falta según el extracto', type: 'money', required: true },
      { name: 'num_cuotas', label: 'En cuántas cuotas', type: 'number', min: 0, max: 120 },
      { name: 'primera', label: 'Fecha de la próxima cuota (vacío: no cambia)', type: 'date' },
      { name: 'movimiento_id', label: '¿Ya registraste el pago de este abono?', type: 'select', vacio: 'No hay movimiento',
        options: enlazables.map((m) => [m.id, `${m.fecha} · ${cop(m.monto)}${m.cuenta ? ` · ${m.cuenta}` : ''}`]) },
      { name: 'fecha', label: 'Fecha del ajuste', type: 'date', value: hoyISO(), required: true },
    ],
    validar: (x) => falta(datos(x)),
    vistaPrevia: (x) => {
      const d = datos(x), c = compras.find((y) => y.id === d.compra_id);
      if (falta(d)) return `<p style="margin:0" class="muted">Hoy: ${resumenCuotas(c.pendientes)}</p>`;
      const [anio, mes] = d.primera ? d.primera.split('-').map(Number) : [c.pendientes[0].anio, c.pendientes[0].mes];
      return antesDespues(c.descripcion, c.pendientes, d.capital > 0 ? calendarioCuotas({ monto: d.capital, cuotas: d.num_cuotas, tasaMensual: c.tasa_mensual, anio, mes }) : []);
    },
    extra: '<p class="muted">Solo cambia las cuotas pendientes; no descuenta plata de ninguna cuenta. Si el abono aún no está registrado, usa «Abonar».</p>',
  });
  if (!v) return;
  await intentar(() => { repo.ajustarCompra(datos(v)); rerender(); });
}

/** Conceptos que una compra puede cubrir (más los que ya cubre, aunque ya no estén disponibles), con su monto estimado como sugerencia. */
const conceptosItems = (actuales = []) => {
  const lista = repo.conceptosCubribles().map((c) => ({ id: c.id, label: c.grupo ? `${c.grupo} · ${c.nombre}` : c.nombre, sugerido: c.monto_estimado || '' }));
  const extra = actuales.filter((id) => !lista.some((x) => x.id === id)).map((id) => repo.conceptos().find((c) => c.id === id)).filter(Boolean)
    .map((c) => ({ id: c.id, label: c.nombre, sugerido: c.monto_estimado || '' }));
  return [...lista, ...extra];
};
const AYUDA_CUBRE = '<p class="muted">Si esta compra paga algo que ya tienes como «por pagar» (el Internet, un seguro…), marca los conceptos y cuánto de la compra le corresponde a cada uno: en los meses en que venzan sus cuotas, esa parte se da por cubierta con la tarjeta y no se cuenta dos veces.</p>';

/** Línea en vivo: cuánto de la compra está asignado a conceptos y cuánto queda sin asignar. */
function resumenCubre(lista, monto) {
  if (!lista?.length) return '';
  const asignado = lista.reduce((t, x) => { const m = parseMonto(x.monto); return t + (Number.isFinite(m) ? m : 0); }, 0);
  const resto = (Number.isFinite(monto) ? monto : 0) - asignado;
  return `<p style="margin:6px 0 0">Asignado a conceptos: <b>${cop(asignado)}</b> · ${resto < 0 ? `<b class="neg">pasa por ${cop(-resto)} del valor de la compra</b>` : `sin asignar: <b>${cop(resto)}</b>`}</p>`;
}
const leerCubre = (lista) => (lista ?? []).map((x) => {
  const monto = parseMonto(x.monto);
  if (!Number.isFinite(monto)) throw new Error('Indica el monto de la compra que cubre cada concepto marcado.');
  return { concepto_id: x.id, monto };
});

/** Descarga las compras y sus cuotas en un .xlsx (de una tarjeta, o de todas si no se indica). Solo lee. */
function descargarExcel(tarjeta = null) {
  return intentar(() => {
    const hojas = repo.hojasCompras({ tarjetaId: tarjeta?.id ?? null, orden: ordenCompras });
    if (!hojas[0].filas.length) throw new Error('No hay compras con saldo pendiente para descargar.');
    const nombre = (tarjeta?.nombre ?? 'tarjetas').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const url = URL.createObjectURL(new Blob([crearXLSX(hojas)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `compras-${nombre || 'tarjeta'}-${hoyISO()}.xlsx` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

async function nuevaTarjeta(rerender) {
  const v = await formulario({
    titulo: 'Nueva tarjeta',
    campos: [
      { name: 'nombre', label: 'Nombre (ej. Visa Bancolombia)', type: 'text', required: true },
      { name: 'cuenta_id', label: 'Cuenta desde la que se paga', type: 'select', options: cuentasOpc(), vacio: '—' },
      { name: 'fecha_pago', label: 'Fecha de pago (el día de cada mes)', type: 'date' },
      ...camposDibujo(),
    ],
    extra: '<p class="muted">Se crea el concepto «Tarjeta …» (grupo Deudas) que recibe los pagos y aparece en Presupuesto y «Por pagar».</p>',
  });
  if (!v) return;
  await intentar(() => { repo.crearTarjeta({ nombre: v.nombre, fecha_pago: v.fecha_pago, ...leerDibujo(v), cuenta_id: v.cuenta_id ? Number(v.cuenta_id) : null }); rerender(); });
}

async function nuevaCompra(tarjetaId, rerender) {
  const lista = repo.tarjetas();
  if (!lista.length) return alerta('Primero crea una tarjeta.');
  const v = await formulario({
    titulo: 'Nueva compra con tarjeta',
    campos: [
      { name: 'tarjeta_id', label: 'Tarjeta', type: 'select', options: lista.map((t) => [t.id, t.nombre]), value: tarjetaId ?? lista[0].id },
      { name: 'fecha', label: 'Fecha de la compra', type: 'date', value: hoyISO(), required: true },
      { name: 'descripcion', label: 'Descripción', type: 'text', required: true },
      { name: 'monto', label: 'Valor financiado', type: 'money', required: true },
      { name: 'num_cuotas', label: 'Número de cuotas', type: 'number', value: 1, min: 1, max: 120, required: true },
      { name: 'tasa', label: 'Interés mensual (%) — 0 si no tiene', type: 'decimal', value: '0' },
      { name: 'primera', label: 'Vence la 1ª cuota (opcional: vacío = según el corte de la tarjeta)', type: 'date' },
      { name: 'cubre', label: 'Conceptos que cubre (opcional)', type: 'lista-monto', items: conceptosItems() },
    ],
    vistaPrevia: (x) => {
      const tj = lista.find((q) => String(q.id) === String(x.tarjeta_id));
      const auto = !x.primera && tj?.fecha_corte ? primeraCuotaPorCorte(x.fecha, tj.fecha_corte, tj.fecha_pago) : null;
      return (auto ? `<p style="margin:6px 0 0">Por el corte (día ${Number(tj.fecha_corte.slice(8, 10))}), la 1ª cuota vence en <b>${MESES[Number(auto.slice(5, 7)) - 1]} ${auto.slice(0, 4)}</b>.</p>` : '')
        + resumenCubre(x.cubre, parseMonto(x.monto || '0'));
    },
    extra: `<p class="muted">Si la compra ya va avanzada, registra el saldo pendiente y las cuotas que faltan.</p>${AYUDA_CUBRE}`,
  });
  if (!v) return;
  await intentar(() => {
    const monto = parseMonto(v.monto), tasa = parseMonto(v.tasa || '0');
    if (!Number.isFinite(monto) || !Number.isFinite(tasa)) throw new Error('Monto o interés no válidos.');
    repo.guardarCompra({ ...v, tarjeta_id: Number(v.tarjeta_id), monto, num_cuotas: Number(v.num_cuotas), tasa_mensual: tasa / 100, cubre: leerCubre(v.cubre) });
    rerender();
  });
}

const pctTxt = (f) => (f * 100).toFixed(2).replace('.', ',');
const leerTasa = (txt) => { const t = parseMonto(txt || '0'); return Number.isFinite(t) ? t / 100 : NaN; };

/** Resumen en vivo del calendario que quedaría al editar una compra (lo que falta, si ya hay cuotas pagadas). */
function resumenCompra({ monto, cuotas, tasa, anio, mes }) {
  if (!(monto > 0) || !(cuotas >= 1) || !(tasa >= 0 && tasa < 1) || !anio) return '';
  const q = calendarioCuotas({ monto, cuotas, tasaMensual: tasa, anio, mes });
  const intereses = q.reduce((t, c) => t + c.interes, 0);
  const u = q.at(-1);
  return `<dl><dt>Cuota</dt><dd>${cop(q[0].valor)}</dd><dt>Intereses</dt><dd>${cop(intereses)}</dd><dt>Total a pagar</dt><dd>${cop(monto + intereses)}</dd>
    <dt>Última cuota</dt><dd>${MESES[u.mes - 1].slice(0, 3)} ${u.anio}</dd><dt>Tasa efectiva anual</dt><dd>${pctTxt(mensualAEa(tasa))} %</dd></dl>`;
}

async function editarCompra(c, rerender) {
  const conPagos = c.pagadas > 0;
  const sig = (a, m) => (m === 12 ? [a + 1, 1] : [a, m + 1]);
  // mes desde el que se recalculan las pendientes: la primera pendiente o el mes siguiente a la última cuota
  const [aIni, mIni] = conPagos ? (c.proxima ? [Math.floor(c.proxima / 100), c.proxima % 100] : sig(Math.floor(c.ultima / 100), c.ultima % 100)) : [0, 0];
  const v = await formulario({
    titulo: `Editar compra · ${c.descripcion}`,
    textoOk: 'Guardar y recalcular',
    campos: [
      { name: 'descripcion', label: 'Descripción', type: 'text', value: c.descripcion, required: true },
      { name: 'fecha', label: 'Fecha de la compra', type: 'date', value: c.fecha, required: true },
      { name: 'monto', label: 'Valor financiado (total de la compra)', type: 'money', value: c.monto, required: true },
      { name: 'num_cuotas', label: 'Número de cuotas (total, incluidas las ya pagadas)', type: 'number', value: c.num_cuotas, min: 1, max: 120, required: true },
      { name: 'tasa', label: 'Interés mensual (%) — rige hacia adelante', type: 'decimal', value: pctTxt(c.tasa_mensual), required: true },
      { name: 'cubre', label: 'Conceptos que cubre (opcional)', type: 'lista-monto', items: conceptosItems(c.cubre.map((x) => x.concepto_id)), value: c.cubre.map((x) => ({ id: x.concepto_id, monto: x.monto })) },
      ...(conPagos ? [] : [{ name: 'primera', label: 'Vence la 1ª cuota', type: 'date', value: `${String(Math.floor(c.proxima / 100))}-${String(c.proxima % 100).padStart(2, '0')}-01`, required: true }]),
    ],
    vistaPrevia: (x) => {
      const monto = parseMonto(x.monto || '0') - (conPagos ? c.capital_pagado : 0);
      const cuotas = Number(x.num_cuotas) - c.pagadas;
      const [anio, mes] = conPagos ? [aIni, mIni] : (x.primera || '').split('-').map(Number);
      return resumenCompra({ monto, cuotas, tasa: leerTasa(x.tasa), anio, mes }) + resumenCubre(x.cubre, parseMonto(x.monto || '0'));
    },
    extra: AYUDA_CUBRE + (conPagos
      ? `<p class="muted">Ya hay ${c.pagadas} cuota${c.pagadas === 1 ? '' : 's'} pagada${c.pagadas === 1 ? '' : 's'} (${cop(c.capital_pagado)} de capital): <b>no cambian</b>. Se recalculan solo las pendientes sobre lo que falta. Para corregir una cuota ya pagada, quita primero su pago en la vista Mes.</p>`
      : '<p class="muted">Se rehace todo el calendario de cuotas con estos datos.</p>'),
  });
  if (!v) return;
  await intentar(() => {
    const monto = parseMonto(v.monto), tasa = leerTasa(v.tasa);
    if (!Number.isFinite(monto) || !Number.isFinite(tasa)) throw new Error('Monto o interés no válidos.');
    repo.actualizarCompra({ id: c.id, fecha: v.fecha, descripcion: v.descripcion, monto, num_cuotas: Number(v.num_cuotas), tasa_mensual: tasa, primera: v.primera, cubre: leerCubre(v.cubre) });
    rerender();
  });
}

async function editarTarjeta(t, rerender) {
  const concepto = repo.conceptos().find((x) => x.id === t.concepto_id);
  const v = await formulario({
    titulo: `Editar ${t.nombre}`,
    campos: [
      { name: 'nombre', label: 'Nombre', type: 'text', value: t.nombre, required: true },
      { name: 'cuenta_id', label: 'Cuenta desde la que se paga', type: 'select', options: cuentasOpc(), vacio: '—', value: t.cuenta_id },
      { name: 'fecha_pago', label: 'Fecha de pago (el día de cada mes)', type: 'date', value: concepto?.fecha_pago },
      ...camposDibujo(t),
    ],
    extra: '<p class="muted">El concepto «Tarjeta …» se renombra con ella.</p>',
  });
  if (!v) return;
  await intentar(() => { repo.actualizarTarjeta({ id: t.id, nombre: v.nombre, cuenta_id: v.cuenta_id ? Number(v.cuenta_id) : null, fecha_pago: v.fecha_pago, ...leerDibujo(v) }); rerender(); });
}

/**
 * Cruce desde la selección de cuotas: las compras de las cuotas marcadas se cruzan con UN concepto a la vez
 * (cada compra con el monto que le corresponde; por defecto, lo que aún no tiene asignado). Se puede repetir con otro concepto.
 */
async function cruzar(t, pendientes, rerender) {
  const ids = new Set([...seleccion].filter((id) => pendientes.some((q) => q.id === id)));
  const compraIds = [...new Set(pendientes.filter((q) => ids.has(q.id)).map((q) => q.compra_id))];
  const compras = repo.comprasTarjeta(t.id, ordenCompras).filter((c) => compraIds.includes(c.id));
  if (!compras.length) return alerta('Marca primero las cuotas de las compras que quieres cruzar.');
  const libre = (c) => Math.max(0, c.monto - c.cubre.reduce((s, x) => s + x.monto, 0));
  const lista = conceptosItems();
  if (!lista.length) return alerta('No hay conceptos de gasto disponibles para cruzar.');
  const v = await formulario({
    titulo: `Cruzar ${compras.length} compra${compras.length === 1 ? '' : 's'} con un concepto`,
    textoOk: 'Guardar cruce',
    campos: [
      { name: 'concepto_id', label: 'Concepto que cubren', type: 'buscar', options: lista.map((c) => [c.id, c.label]), required: true },
      { name: 'compras', label: 'Compras y monto de cada una que le corresponde', type: 'lista-monto',
        items: compras.map((c) => ({ id: c.id, label: `${c.descripcion} · ${cop(c.monto)}${c.cubre.length ? ` (ya cubre: ${c.cubre.map((x) => x.nombre).join(', ')})` : ''}`, sugerido: libre(c) || '' })),
        value: compras.filter((c) => libre(c) > 0).map((c) => ({ id: c.id, monto: libre(c) })) },
    ],
    vistaPrevia: (x) => {
      const total = (x.compras ?? []).reduce((s, i) => { const m = parseMonto(i.monto); return s + (Number.isFinite(m) ? m : 0); }, 0);
      const est = lista.find((c) => String(c.id) === String(x.concepto_id))?.sugerido;
      return `<p style="margin:6px 0 0">Total cruzado: <b>${cop(total)}</b>${est ? ` · el concepto tiene un monto estimado de <b>${cop(est)}</b>` : ''}</p>`;
    },
    extra: '<p class="muted">En los meses en que venzan sus cuotas, la parte proporcional de cada compra se da por cubierta con la tarjeta. Para cruzar otro concepto, vuelve a usar este botón. Si una compra ya cubría este concepto, su monto se reemplaza.</p>',
  });
  if (!v) return;
  await intentar(() => {
    if (!v.compras.length) throw new Error('Marca al menos una compra y su monto.');
    const items = v.compras.map((i) => {
      const monto = parseMonto(i.monto);
      if (!Number.isFinite(monto)) throw new Error('Indica el monto de cada compra marcada.');
      return { compra_id: i.id, monto };
    });
    repo.cruzarCompras({ concepto_id: Number(v.concepto_id), items });
    rerender();
  });
}

async function pagar(t, pendientes, rerender) {
  const ids = [...seleccion].filter((id) => pendientes.some((q) => q.id === id));
  const total = pendientes.filter((q) => ids.includes(q.id)).reduce((s, q) => s + q.valor, 0);
  const v = await formulario({
    titulo: `Pagar ${t.nombre}`,
    textoOk: `Registrar pago de ${cop(total)}`,
    campos: [
      { name: 'fecha', label: 'Fecha del pago', type: 'date', value: hoyISO(), required: true },
      { name: 'cuenta_id', label: 'Sale de la cuenta', type: 'select', options: cuentasOpc(), vacio: '—', value: t.cuenta_id },
      campoOtras(),
      { name: 'nota', label: 'Nota', type: 'text', value: `${t.nombre}: ${ids.length} ítem${ids.length === 1 ? '' : 's'}` },
    ],
    vistaPrevia: (x) => resumenReparto(x, total),
    validar: (x) => reparto(x, total).error,
    extra: `<p>Se registrarán <b>${cop(total)}</b> en «${esc(t.concepto)}» (un movimiento por cuenta) y esas ${ids.length} cuota${ids.length === 1 ? '' : 's'} quedarán pagadas.</p>`,
  });
  if (!v) return;
  await intentar(() => {
    const r = repo.pagarCuotas({ ids, fecha: v.fecha, concepto_id: t.concepto_id, cuenta_id: v.cuenta_id ? Number(v.cuenta_id) : null, nota: v.nota, otras: otrasDe(v, total) });
    ids.forEach((id) => seleccion.delete(id));
    periodo.anio = Number(v.fecha.slice(0, 4)); periodo.mes = Number(v.fecha.slice(5, 7));
    rerender();
    return r;
  });
}

/**
 * Pago de una tarjeta desde «Por pagar» de Mes: cuotas que vencen en el mes (más las vencidas de meses anteriores,
 * si se deja marcado), preseleccionadas. Registra lo mismo que pagar desde Tarjetas (`repo.pagarCuotas`).
 */
export async function pagarMesTarjeta(t, anio, mes, rerender) {
  const clave = claveMes(anio, mes);
  const pendientes = repo.cuotasPendientes(t.id);
  const delMes = pendientes.filter((q) => claveMes(q.anio, q.mes) === clave);
  const vencidas = pendientes.filter((q) => claveMes(q.anio, q.mes) < clave);
  if (!delMes.length && !vencidas.length) return alerta(`«${t.nombre}» no tiene cuotas por pagar hasta ${MESES[mes - 1]} ${anio}. Si pagas otra cosa, hazlo desde Tarjetas.`);
  const elegidas = (v) => (vencidas.length && v.incluir === false ? delMes : [...vencidas, ...delMes]);
  const suma = (lista) => lista.reduce((s, q) => s + q.valor, 0);
  const v = await formulario({
    titulo: `Pagar ${t.nombre} · ${MESES[mes - 1]} ${anio}`,
    textoOk: 'Registrar pago',
    campos: [
      { name: 'fecha', label: 'Fecha del pago', type: 'date', value: hoyISO(), required: true },
      ...(vencidas.length ? [{ name: 'incluir', label: `Incluir ${vencidas.length} cuota${vencidas.length === 1 ? '' : 's'} vencida${vencidas.length === 1 ? '' : 's'} de meses anteriores`, type: 'checkbox', value: true }] : []),
      { name: 'cuenta_id', label: 'Sale de la cuenta', type: 'select', options: cuentasOpc(), vacio: '—', value: t.cuenta_id },
      campoOtras(),
    ],
    validar: (x) => reparto(x, suma(elegidas(x))).error,
    vistaPrevia: (x) => {
      const lista = elegidas(x);
      if (!lista.length) return '<p class="muted">No hay cuotas seleccionadas.</p>';
      return `<dl>${agruparPorCompra(lista, clave).map((g) => {
        const [a, b] = [g.cuotas[0], g.cuotas.at(-1)];
        const detalle = g.cuotas.length === 1 ? `cuota ${a.numero}/${a.num_cuotas} <span class="muted">(${mesCorto(a.anio, a.mes)})</span>`
          : `${g.cuotas.length} cuotas <span class="muted">(${mesCorto(a.anio, a.mes)} – ${mesCorto(b.anio, b.mes)})</span>`;
        return `<dt>${esc(g.descripcion)} · ${detalle}</dt><dd>${cop(g.deuda)}</dd>`;
      }).join('')}
        <dt><b>Total</b> · en «${esc(t.nombre)}»</dt><dd><b>${cop(suma(lista))}</b></dd></dl>${resumenReparto(x, suma(lista))}`;
    },
  });
  if (!v) return;
  const lista = elegidas(v);
  await intentar(() => {
    repo.pagarCuotas({ ids: lista.map((q) => q.id), fecha: v.fecha, concepto_id: t.concepto_id, cuenta_id: v.cuenta_id ? Number(v.cuenta_id) : null,
      nota: `${t.nombre}: ${lista.length} ítem${lista.length === 1 ? '' : 's'}`, otras: otrasDe(v, suma(lista)) });
    lista.forEach((q) => seleccion.delete(q.id));
    rerender();
  });
}

export default {
  titulo: 'Tarjetas',
  periodo: true,
  icono: '💳',
  render(main, { rerender }) {
    const { anio, mes } = periodo;
    const clave = claveMes(anio, mes);
    const tarjetas = repo.tarjetas().map((t) => ({
      ...t,
      concepto: repo.conceptos().find((c) => c.id === t.concepto_id)?.nombre ?? t.nombre,
      pendientes: repo.cuotasPendientes(t.id),
    }));
    if (abierta !== null && !tarjetas.some((t) => t.id === abierta)) abierta = null;
    const delMesDe = (t) => t.pendientes.filter((q) => claveMes(q.anio, q.mes) <= clave).reduce((s, q) => s + q.valor, 0);
    const pctCupo = (t) => (t.cupo > 0 ? Math.min(100, Math.round((t.pendiente / t.cupo) * 100)) : null);
    /** «Vence en N días» solo en el mes en curso, si hay algo por pagar y el vencimiento está a una semana o menos. */
    const etiquetaVence = (t, delMes) => {
      if (clave !== hoyISO().slice(0, 7) || !delMes || !t.fecha_pago) return '';
      const d = Math.round((new Date(`${vencimientoEnMes(t.fecha_pago, anio, mes)}T00:00:00`) - new Date(new Date().toDateString())) / 86400000);
      return d > 7 ? '' : `<span class="tj-tag">${d < 0 ? 'Vencida' : d === 0 ? 'Vence hoy' : `Vence en ${d} día${d === 1 ? '' : 's'}`}</span>`;
    };
    const dibujo = (t, mini = false) => {
      const delMes = delMesDe(t), pct = pctCupo(t), dia = t.fecha_pago ? Number(t.fecha_pago.slice(8, 10)) : null;
      const num = t.ultimos4 ? `<div class="tj-num">${mini ? '••••' : '•••• •••• ••••'} ${esc(t.ultimos4)}</div>` : '';
      if (mini) return `<div class="tj mini" style="--tj:${colorDe(t)}"><b>${esc(t.nombre)}</b>${num}<span class="tj-deuda-mini">${cop(t.pendiente)}</span></div>`;
      return `<div class="tj" style="--tj:${colorDe(t)}" data-abrir="${t.id}" role="button" tabindex="0" aria-label="Abrir el detalle de ${esc(t.nombre)}">
        ${etiquetaVence(t, delMes)}
        <div class="tj-top"><span class="tj-chip"></span><b>${esc(t.nombre)}</b></div>${num}
        <div class="tj-deuda"><small>Deuda pendiente</small><span>${cop(t.pendiente)}</span></div>
        <div class="tj-pie"><div><small>Por pagar en ${MESES[mes - 1].toLowerCase()}</small><b>${cop(delMes)}</b></div>
          ${t.fecha_corte ? `<div><small>Día de corte</small><b>${Number(t.fecha_corte.slice(8, 10))}</b></div>` : ''}${dia ? `<div><small>Día de pago</small><b>${dia}</b></div>` : ''}${t.cuenta ? `<div><small>Se paga con</small><b>${esc(t.cuenta)}</b></div>` : ''}</div>
        ${pct !== null ? `<div class="tj-cupo" title="Cupo usado: ${pct} %"><i style="width:${pct}%"></i></div>` : ''}</div>`;
    };
    const todas = tarjetas.flatMap((t) => t.pendientes);
    for (const id of [...seleccion]) if (!todas.some((q) => q.id === id)) seleccion.delete(id);

    const etiquetaCubre = (cubre) => (cubre?.length ? ` <span class="tag ahorro" title="Esta compra cubre estos conceptos en los meses en que vencen sus cuotas">→ ${esc(cubre.map((x) => x.nombre).join(', '))}</span>` : '');
    const cuotaFila = (q, cubrePorCompra) => `<tr class="${claveMes(q.anio, q.mes) < clave ? 'vencida' : ''}">
      <td><input type="checkbox" data-q="${q.id}" ${seleccion.has(q.id) ? 'checked' : ''}></td>
      <td>${MESES[q.mes - 1].slice(0, 3)} ${q.anio}</td>
      <td>${esc(q.descripcion)} <span class="muted">· ${esc(q.fecha_compra)}</span>${etiquetaCubre(cubrePorCompra.get(q.compra_id))}</td>
      <td><span class="chip">${q.numero}/${q.num_cuotas}</span></td>
      <td class="num">${cop(q.capital)}</td><td class="num">${q.interes ? cop(q.interes) : '—'}</td><td class="num"><b>${cop(q.valor)}</b></td></tr>`;

    const monto = (n) => (n ? cop(n) : '<span class="muted">—</span>');
    const tablaPorCompra = (t, cubrePorCompra) => {
      const grupos = agruparPorCompra(t.pendientes, clave);
      const suma = (k) => grupos.reduce((s, g) => s + g[k], 0);
      return `<table><thead><tr><th></th><th>Compra</th><th class="num">Vencido</th><th class="num">Este mes</th><th class="num">Total a pagar</th><th class="num">Deuda total</th></tr></thead>
        <tbody>${grupos.map((g) => {
          const abierto = verGrupos.has(g.compra_id);
          return `<tr class="${g.vencido ? 'vencida' : ''}">
            <td><input type="checkbox" data-g="${g.compra_id}" aria-label="Marcar lo que hay que pagar de ${esc(g.descripcion)}"></td>
            <td><button type="button" class="link" data-abre="${g.compra_id}" aria-expanded="${abierto}">${abierto ? '▾' : '▸'} ${esc(g.descripcion)}</button>${etiquetaCubre(cubrePorCompra.get(g.compra_id))}</td>
            <td class="num">${monto(g.vencido)}${g.nVencidas ? ` <span class="muted">(${g.nVencidas} c.)</span>` : ''}</td>
            <td class="num">${monto(g.delMes)}</td><td class="num"><b>${monto(g.vencido + g.delMes)}</b></td>
            <td class="num">${cop(g.deuda)}${g.interes ? ` <small class="muted">(${cop(g.interes)} interés)</small>` : ''}</td></tr>
          ${g.cuotas.map((q) => {
            const k = claveMes(q.anio, q.mes);
            return `<tr class="sub ${k < clave ? 'vencida' : ''}" data-de="${g.compra_id}" ${abierto ? '' : 'hidden'}>
              <td></td><td><label><input type="checkbox" data-q="${q.id}" ${seleccion.has(q.id) ? 'checked' : ''}> ${mesCorto(q.anio, q.mes)} <span class="chip">${q.numero}/${q.num_cuotas}</span>${k < clave ? ' <span class="muted">vencida</span>' : ''}</label></td>
              <td class="num">${k < clave ? cop(q.valor) : ''}</td><td class="num">${k === clave ? cop(q.valor) : ''}</td><td></td>
              <td class="num">${k > clave ? cop(q.valor) : ''}</td></tr>`;
          }).join('')}`;
        }).join('')}
        <tr><td></td><td><b>Total</b></td><td class="num"><b>${monto(suma('vencido'))}</b></td><td class="num"><b>${monto(suma('delMes'))}</b></td>
          <td class="num"><b>${monto(suma('vencido') + suma('delMes'))}</b></td><td class="num"><b>${cop(suma('deuda'))}</b></td></tr></tbody></table>`;
    };

    const tarjetaHTML = (t) => {
      const delMes = delMesDe(t), pct = pctCupo(t);
      const compras = repo.comprasTarjeta(t.id, ordenCompras);
      const cubrePorCompra = new Map(compras.map((c) => [c.id, c.cubre]));
      const abonos = repo.abonosTarjeta(t.id);
      return `<section class="card tarjeta" data-t="${t.id}">
        <div class="tj-detalle">${dibujo(t, true)}
          <div class="kpis kpis-chicos">
            <div class="kpi"><small>Deuda pendiente</small><b>${cop(t.pendiente)}</b></div>
            <div class="kpi gasto"><small>Por pagar hasta ${MESES[mes - 1]} ${anio}</small><b>${cop(delMes)}</b></div>
            ${pct !== null ? `<div class="kpi"><small>Cupo usado · ${pct} %</small><b>${cop(Math.max(0, t.cupo - t.pendiente))}</b> <span class="muted">disponible de ${cop(t.cupo)}</span></div>` : ''}
          </div>
          <div class="tj-botones"><button class="secondary" data-edit data-compra="${t.id}">+ Compra</button>
            <button class="secondary" data-edit data-abonar="${t.id}">💸 Abonar</button>
            <button class="link" data-edit data-ajustar="${t.id}">Ajustar al extracto</button>
            <button class="link" data-edit data-tarjeta="${t.id}">Editar tarjeta</button>
            <button class="link" data-excel="${t.id}">⬇ Descargar Excel</button></div></div>
        ${t.pendientes.length ? `<div class="fila"><button class="link" data-hasta="${t.id}">Seleccionar lo vencido hasta ${MESES[mes - 1].toLowerCase()}</button>
            <button class="link" data-ninguna="${t.id}">Quitar selección</button></div>
          <div class="fichas"><span class="muted">Ver:</span>${[['compra', 'Por compra'], ['mes', 'Por mes']].map(([k, txt]) => `<button type="button" class="ficha ${k === vistaCuotas ? 'on' : ''}" aria-pressed="${k === vistaCuotas}" data-vista="${k}">${txt}</button>`).join('')}</div>
          ${vistaCuotas === 'compra' ? tablaPorCompra(t, cubrePorCompra) : `<table><thead><tr><th></th><th>Cobro</th><th>Compra</th><th>Cuota</th><th class="num">Capital</th><th class="num">Interés</th><th class="num">Valor</th></tr></thead>
          <tbody>${t.pendientes.map((q) => cuotaFila(q, cubrePorCompra)).join('')}</tbody></table>`}
          <div class="barra-pago"><span>Seleccionado: <b data-suma="${t.id}">$ 0</b> <small class="muted" data-n="${t.id}"></small></span><span class="sp"></span>
            <button class="secondary" data-edit data-cruzar="${t.id}" disabled title="Cruza las compras de las cuotas marcadas con un concepto por pagar">Cruzar con concepto</button>
            <button class="primary" data-edit data-pagar="${t.id}" disabled>Registrar pago</button></div>`
          : '<p class="muted">Sin cuotas pendientes. 🎉</p>'}
        ${compras.length ? `<details data-compras="${t.id}" ${verCompras.has(t.id) ? 'open' : ''}><summary>Compras (${compras.length})</summary>
          <div class="fichas"><span class="muted">Ordenar por:</span>${ORDENES.map(([k, txt]) => `<button type="button" class="ficha ${k === ordenCompras ? 'on' : ''}" aria-pressed="${k === ordenCompras}" data-orden="${k}">${txt}</button>`).join('')}</div>
          <table><thead><tr><th>Fecha de compra</th><th>Compra</th><th class="num">Valor</th><th>Cuotas</th><th></th></tr></thead><tbody>${compras.map((c) => `<tr>
          <td>${esc(c.fecha)}</td><td>${esc(c.descripcion)}${etiquetaCubre(c.cubre)}</td>
          <td class="num">${cop(c.monto)}${c.tasa_mensual ? ` <span class="muted">· ${(c.tasa_mensual * 100).toFixed(2).replace(/\.?0+$/, '')} % mes</span>` : ''}</td>
          <td>${c.n > c.pagadas ? `${c.pagadas}/${c.n} cuotas pagadas` : 'Pagada ✓'}${c.abonado > 0 ? ` <span class="muted">· abonado ${cop(c.abonado)}</span>` : ''}</td>
          <td class="num" data-edit><button class="link" data-editar-compra="${c.id}">Editar</button>${c.pagadas || c.con_abonos ? '' : `<button class="link danger" data-quitar="${c.id}">Quitar</button>`}</td></tr>`).join('')}</tbody></table></details>` : ''}
        ${abonos.length ? `<details data-abonos="${t.id}" ${verAbonos.has(t.id) ? 'open' : ''}><summary>Abonos y ajustes (${abonos.length})</summary>
          <table><tbody>${abonos.map((a) => `<tr><td>${esc(a.fecha)}</td>
            <td>${a.tipo === 'ajuste' ? 'Ajuste al extracto' : `Abono · ${esc((EFECTOS_ABONO.find(([k]) => k === a.efecto)?.[1] ?? '').split(' (')[0].toLowerCase())}`} <span class="muted">· ${esc(a.compras ?? '')}</span></td>
            <td class="num">${a.monto ? cop(a.monto) : '—'}</td>
            <td class="num" data-edit><button class="link danger" data-deshacer="${a.id}">Deshacer</button></td></tr>`).join('')}</tbody></table></details>` : ''}
        <details data-pag="${t.id}" ${verPagadas.has(t.id) ? 'open' : ''}><summary>Pagos realizados</summary><div data-pagadas="${t.id}"></div></details>
      </section>`;
    };

    const detalle = abierta !== null ? tarjetas.find((t) => t.id === abierta) : null;
    const node = el(detalle
      ? `<div><div class="fila"><button class="link" id="volver">← Todas las tarjetas</button></div>${tarjetaHTML(detalle)}</div>`
      : `<div><div class="tj-lista">${tarjetas.map((t) => dibujo(t)).join('')}
          <button class="tj-nueva" data-edit id="nueva-tarjeta"><span>+</span>Nueva tarjeta</button></div>
        ${tarjetas.length ? '<div class="fila"><span class="sp"></span><button class="secondary" id="excel-todas">⬇ Descargar Excel (todas las tarjetas)</button></div>' : ''}
        ${tarjetas.length ? '<p class="muted">Haz clic en una tarjeta para ver sus cuotas, compras y pagos.</p>' : '<div class="card"><p class="muted">Aún no hay tarjetas. Crea una y registra sus compras (con cuotas e intereses) para decidir qué pagar cada mes.</p></div>'}</div>`);
    node.querySelector('#nueva-tarjeta')?.addEventListener('click', () => nuevaTarjeta(rerender));
    node.querySelector('#excel-todas')?.addEventListener('click', () => descargarExcel());
    node.querySelector('#volver')?.addEventListener('click', () => { abierta = null; rerender(); });
    node.querySelectorAll('[data-abrir]').forEach((c) => {
      const abrir = () => { abierta = Number(c.dataset.abrir); rerender(); };
      c.onclick = abrir;
      c.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abrir(); } };
    });

    const actualizarSuma = (t) => {
      const sel = t.pendientes.filter((q) => seleccion.has(q.id));
      node.querySelector(`[data-suma="${t.id}"]`).textContent = cop(sel.reduce((s, q) => s + q.valor, 0));
      node.querySelector(`[data-n="${t.id}"]`).textContent = sel.length ? `(${sel.length} cuota${sel.length === 1 ? '' : 's'})` : '';
      node.querySelector(`[data-pagar="${t.id}"]`).disabled = !sel.length;
      node.querySelector(`[data-cruzar="${t.id}"]`).disabled = !sel.length;
    };
    for (const t of detalle ? [detalle] : []) {
      node.querySelector(`[data-compra="${t.id}"]`).onclick = () => nuevaCompra(t.id, rerender);
      node.querySelector(`[data-tarjeta="${t.id}"]`).onclick = () => editarTarjeta(t, rerender);
      node.querySelector(`[data-abonar="${t.id}"]`).onclick = () => abonar(t, rerender);
      node.querySelector(`[data-ajustar="${t.id}"]`).onclick = () => ajustar(t, rerender);
      const la = node.querySelector(`[data-abonos="${t.id}"]`);
      if (la) la.ontoggle = () => { if (la.open) verAbonos.add(t.id); else verAbonos.delete(t.id); };
      node.querySelectorAll(`[data-t="${t.id}"] button[data-deshacer]`).forEach((b) => (b.onclick = async () => {
        const texto = '¿Deshacer? Las cuotas vuelven a como estaban; si el abono creó el movimiento, también se quita.';
        if (await confirmar(texto, 'Deshacer')) intentar(() => { repo.deshacerAbono(Number(b.dataset.deshacer)); rerender(); });
      }));
      node.querySelector(`[data-excel="${t.id}"]`).onclick = () => descargarExcel(t);
      const comprasDe = repo.comprasTarjeta(t.id);
      node.querySelectorAll(`[data-t="${t.id}"] button[data-editar-compra]`).forEach((b) => (b.onclick = () => editarCompra(comprasDe.find((c) => c.id === Number(b.dataset.editarCompra)), rerender)));
      if (t.pendientes.length) {
        const sec = node.querySelector(`[data-t="${t.id}"]`);
        const grupos = agruparPorCompra(t.pendientes, clave);
        // la casilla de la compra queda marcada si está lo que hay que pagar; a medias, si solo hay algo marcado
        const marcarGrupos = () => sec.querySelectorAll('input[data-g]').forEach((c) => {
          const g = grupos.find((x) => x.compra_id === Number(c.dataset.g));
          c.checked = g.aPagar.every((id) => seleccion.has(id));
          c.indeterminate = !c.checked && g.cuotas.some((q) => seleccion.has(q.id));
        });
        sec.querySelectorAll('input[data-q]').forEach((c) => (c.onchange = () => {
          const id = Number(c.dataset.q);
          if (c.checked) seleccion.add(id); else seleccion.delete(id);
          marcarGrupos();
          actualizarSuma(t);
        }));
        sec.querySelectorAll('input[data-g]').forEach((c) => (c.onchange = () => {
          const g = grupos.find((x) => x.compra_id === Number(c.dataset.g));
          if (c.checked) g.aPagar.forEach((id) => seleccion.add(id)); else g.cuotas.forEach((q) => seleccion.delete(q.id));
          g.cuotas.forEach((q) => { const x = sec.querySelector(`input[data-q="${q.id}"]`); if (x) x.checked = seleccion.has(q.id); });
          marcarGrupos();
          actualizarSuma(t);
        }));
        sec.querySelectorAll('[data-abre]').forEach((b) => (b.onclick = () => {
          const id = Number(b.dataset.abre), abrir = !verGrupos.has(id);
          if (abrir) verGrupos.add(id); else verGrupos.delete(id);
          b.setAttribute('aria-expanded', abrir);
          b.textContent = `${abrir ? '▾' : '▸'} ${grupos.find((x) => x.compra_id === id).descripcion}`;
          sec.querySelectorAll(`tr[data-de="${id}"]`).forEach((f) => { f.hidden = !abrir; });
        }));
        sec.querySelectorAll('[data-vista]').forEach((b) => (b.onclick = () => { vistaCuotas = b.dataset.vista; rerender(); }));
        marcarGrupos();
        const marcar = (fn) => { t.pendientes.forEach((q) => (fn(q) ? seleccion.add(q.id) : seleccion.delete(q.id))); rerender(); };
        sec.querySelector(`[data-hasta="${t.id}"]`).onclick = () => marcar((q) => seleccion.has(q.id) || claveMes(q.anio, q.mes) <= clave);
        sec.querySelector(`[data-ninguna="${t.id}"]`).onclick = () => marcar(() => false);
        sec.querySelector(`[data-pagar="${t.id}"]`).onclick = () => pagar(t, t.pendientes, rerender);
        sec.querySelector(`[data-cruzar="${t.id}"]`).onclick = () => cruzar(t, t.pendientes, rerender);
        actualizarSuma(t);
      }
      node.querySelectorAll(`[data-t="${t.id}"] button[data-quitar]`).forEach((b) => (b.onclick = async () => {
        if (await confirmar('¿Quitar esta compra y todas sus cuotas?', 'Quitar')) intentar(() => { repo.eliminarCompra(Number(b.dataset.quitar)); rerender(); });
      }));
      const lc = node.querySelector(`[data-compras="${t.id}"]`);
      if (lc) {
        lc.ontoggle = () => { if (lc.open) verCompras.add(t.id); else verCompras.delete(t.id); };
        lc.querySelectorAll('[data-orden]').forEach((b) => (b.onclick = () => { ordenCompras = b.dataset.orden; verCompras.add(t.id); rerender(); }));
      }
      // El historial de pagos se carga solo al desplegarlo.
      const det = node.querySelector(`[data-pag="${t.id}"]`);
      const cargar = () => {
        const pagadas = repo.cuotasPagadas(t.id);
        node.querySelector(`[data-pagadas="${t.id}"]`).innerHTML = pagadas.length
          ? `<table><tbody>${pagadas.map((q) => `<tr><td>${esc(q.fecha_pago)}</td><td>${esc(q.descripcion)}</td><td><span class="chip">${q.numero}/${q.num_cuotas}</span></td><td class="num">${cop(q.valor)}</td></tr>`).join('')}</tbody></table>
            <p class="muted">Para deshacer un pago, quita su movimiento en la vista Mes: las cuotas vuelven a quedar pendientes.</p>`
          : '<p class="muted">Aún no hay pagos.</p>';
      };
      det.ontoggle = () => { if (det.open) { verPagadas.add(t.id); cargar(); } else verPagadas.delete(t.id); };
      if (det.open) cargar();
    }
    main.replaceChildren(node);
  },
};
