// Lógica pura (sin DOM ni base de datos) para poder probarla.

export const MESES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

const fmt = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
export const cop = (n) => fmt.format(Math.round(n || 0));

/** Parsea "1.234.567,89" / "1234567.89" / "$ 1,234,567" a número. */
export function parseMonto(txt) {
  let s = String(txt ?? '').trim().replace(/[$\s]/g, '');
  if (!s) return NaN;
  const coma = s.lastIndexOf(','), punto = s.lastIndexOf('.');
  if (coma > -1 && punto > -1) {
    s = coma > punto ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (coma > -1 || punto > -1) {
    const sep = coma > -1 ? ',' : '.';
    const partes = s.split(sep);
    // un único separador con exactamente 3 dígitos detrás es de miles
    s = partes.length > 2 || partes[1].length === 3 ? partes.join('') : partes.join('.');
  }
  return Number(s);
}

/** Neto = ingresos (sueldo, prima, otro) - descuentos. Los descuentos se almacenan positivos. */
export function neto(lineas) {
  let ingresos = 0, descuentos = 0;
  for (const l of lineas) (l.clase === 'descuento' ? (descuentos += l.monto) : (ingresos += l.monto));
  return { ingresos, descuentos, neto: ingresos - descuentos };
}

/** Agrupa lineas [{clave, monto}] sumando por clave. */
export function sumarPor(items, claveFn) {
  const m = new Map();
  for (const it of items) m.set(claveFn(it), (m.get(claveFn(it)) ?? 0) + it.monto);
  return m;
}

export const pad2 = (n) => String(n).padStart(2, '0');
export const inicioMes = (anio, mes) => `${anio}-${pad2(mes)}-01`;
export const inicioMesSig = (anio, mes) => (mes === 12 ? `${anio + 1}-01-01` : inicioMes(anio, mes + 1));
export const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };

/** Frecuencias que se ofrecen en Conceptos y cómo se guardan (periodicidad + cada_meses). */
export const FRECUENCIAS = {
  m1: 'Mensual', quincenal: 'Quincenal (15 y fin de mes)', m2: 'Cada 2 meses', m3: 'Cada 3 meses', m6: 'Cada 6 meses', anual: 'Anual', manual: 'Puntual (fecha única)',
};
export const frecuenciaDe = ({ periodicidad, cada_meses: cada, quincenal }) => (quincenal ? 'quincenal' : !periodicidad || periodicidad === 'mensual' ? `m${cada || 1}` : periodicidad);
export function desdeFrecuencia(clave) {
  if (clave === 'quincenal') return { periodicidad: 'mensual', cada_meses: 1, quincenal: 1 };
  const m = /^m(\d+)$/.exec(clave);
  return m ? { periodicidad: 'mensual', cada_meses: Number(m[1]), quincenal: 0 } : { periodicidad: clave, cada_meses: 1, quincenal: 0 };
}

/** Texto corto de cuándo vence un concepto según su periodicidad. */
export function describirPago({ fecha_pago: f, periodicidad: per, cada_meses: cada = 1, quincenal }) {
  if (quincenal) return '15 y último día de cada mes';
  if (!f) return '';
  const [a, m, d] = f.split('-').map(Number);
  if (per === 'mensual' && cada > 1) {
    // con divisores de 12 se listan los meses (oct, dic, feb…); con otros solo la frecuencia
    const meses = 12 % cada === 0
      ? ` (${Array.from({ length: 12 / cada }, (_, i) => MESES[(m - 1 + i * cada) % 12].slice(0, 3).toLowerCase()).join(', ')})` : '';
    return `día ${d} cada ${cada} meses${meses}`;
  }
  if (per === 'mensual') return `día ${d} de cada mes`;
  if (per === 'anual') return `${d} de ${MESES[m - 1].toLowerCase()} cada año`;
  return `${d} de ${MESES[m - 1].toLowerCase()} de ${a}`;
}

// --- Periodos y saldos -------------------------------------------------------------
export const claveMes = (anio, mes) => `${anio}-${pad2(mes)}`;
export const mesAnterior = (anio, mes) => (mes === 1 ? { anio: anio - 1, mes: 12 } : { anio, mes: mes - 1 });
const mesSiguiente = (anio, mes) => (mes === 12 ? { anio: anio + 1, mes: 1 } : { anio, mes: mes + 1 });
const diasDelMes = (anio, mes) => new Date(anio, mes, 0).getDate();

export function sumarDias(iso, n) {
  const [a, m, d] = iso.split('-').map(Number);
  const f = new Date(a, m - 1, d + n);
  return `${f.getFullYear()}-${pad2(f.getMonth() + 1)}-${pad2(f.getDate())}`;
}

/**
 * Saldo con el que arranca un mes. Si hay un saldo escrito a mano para ese mes manda ese; si no,
 * se encadena desde el primer mes con datos, partiendo de `base` (la suma de los saldos iniciales de las cuentas): saldo + neto del mes - salidas (gastos y ahorro) del mes.
 * Los mapas usan claves 'AAAA-MM'; un saldo manual de un mes anterior también reinicia la cadena.
 */
export function saldoInicial({ neto = {}, gasto = {}, manual = {}, base = 0 }, anio, mes) {
  const objetivo = claveMes(anio, mes);
  if (manual[objetivo] !== undefined) return { valor: manual[objetivo], manual: true };
  const previas = [...Object.keys(neto), ...Object.keys(gasto), ...Object.keys(manual)].filter((k) => k < objetivo).sort();
  if (!previas.length) return { valor: base, manual: false };
  let [a, m] = previas[0].split('-').map(Number);
  let saldo = base;
  while (claveMes(a, m) < objetivo) {
    const k = claveMes(a, m);
    if (manual[k] !== undefined) saldo = manual[k];
    saldo += (neto[k] ?? 0) - (gasto[k] ?? 0);
    ({ anio: a, mes: m } = mesSiguiente(a, m));
  }
  return { valor: saldo, manual: false };
}

// --- Presupuesto ---------------------------------------------------------------------
/**
 * ¿El concepto se paga en ese mes según su periodicidad y fecha de referencia? Con `cada_meses` > 1 toca el mes
 * de fecha_pago y cada N meses desde él (también hacia atrás); sin fecha de referencia se trata como mensual.
 */
export function aplicaEnMes({ periodicidad, fecha_pago: f, cada_meses: cada = 1 }, anio, mes) {
  if (!periodicidad || periodicidad === 'mensual') {
    if (!(cada > 1) || !f) return true;
    const [a, m] = f.split('-').map(Number);
    return ((((anio * 12 + mes) - (a * 12 + m)) % cada) + cada) % cada === 0;
  }
  if (!f) return false;
  const [a, m] = f.split('-').map(Number);
  return periodicidad === 'anual' ? m === mes : a === anio && m === mes;
}

/**
 * ¿El concepto cuenta en ese mes? Uno dado de baja deja de contar desde el mes de `fecha_baja` en adelante (los
 * meses anteriores conservan su historia); si está inactivo sin fecha, no cuenta en ningún mes.
 */
export function activoEnMes({ activo, fecha_baja: baja }, anio, mes) {
  if (activo === undefined || activo === null || activo) return true;
  return !!baja && claveMes(anio, mes) < baja.slice(0, 7);
}

/**
 * Monto previsto del mes: el ajuste de ese mes; si no, las cuotas de tarjeta que vencen ese mes; si no, el monto base cuando el concepto aplica.
 * Lo que cubren cuotas de tarjeta NO baja el previsto del concepto cubierto (cuenta como ejecutado al pagarse); en cambio, en la
 * tarjeta se descuenta lo que sus cuotas cubren de otros conceptos (`cubre_otros_mes`) para que el total no cuente dos veces.
 */
export function montoPrevisto(c, anio, mes) {
  if (!activoEnMes(c, anio, mes)) return 0;
  if (c.cuotas_mes !== null && c.cuotas_mes !== undefined && (c.ajuste === null || c.ajuste === undefined)) return Math.max(0, c.cuotas_mes - (c.cubre_otros_mes || 0)); // tarjeta o préstamo: cuotas que vencen en el mes
  return c.ajuste !== null && c.ajuste !== undefined ? c.ajuste
    : c.presupuestado && aplicaEnMes(c, anio, mes) ? (c.monto_estimado || 0) * (c.quincenal ? 2 : 1) : 0;
}

/** Lo que hay que pagar de verdad en el mes: las cuotas completas de una tarjeta, o el previsto menos lo que ya cubre la tarjeta. */
const deTarjeta = (f) => f.cuotas_pend !== null && f.cuotas_pend !== undefined; // tarjeta con cuotas este mes
const montoAPagar = (f) => (deTarjeta(f) ? (f.ajuste === 0 ? 0 : f.cuotas_pend) : f.cuotas_mes !== null && f.cuotas_mes !== undefined && (f.ajuste === null || f.ajuste === undefined)
  ? f.cuotas_mes : Math.max(0, (f.previsto || 0) - (f.cubierto_tarjeta || 0)));

/** ok < 80 % · alerta 80–100 % · excedido > 100 % · sin = gastado sin presupuesto. En ahorro, llegar a la meta es lo bueno. */
export function estadoPresupuesto(previsto, ejecutado, categoria = 'Gasto') {
  if (!previsto) return ejecutado ? 'sin' : 'vacio';
  const p = ejecutado / previsto;
  if (categoria === 'Ahorro') return p >= 1 ? 'ok' : 'progreso';
  return p > 1 ? 'excedido' : p >= 0.8 ? 'alerta' : 'ok';
}

// --- Pendientes de pago ----------------------------------------------------------------
export function vencimientoEnMes(fechaPago, anio, mes) {
  const dia = Number(fechaPago.slice(8, 10));
  return `${anio}-${pad2(mes)}-${pad2(Math.min(dia, diasDelMes(anio, mes)))}`;
}

/**
 * Mes (AAAA-MM-01) en que vence la primera cuota de una compra según el corte y el pago de la tarjeta: una compra hecha
 * hasta el día de corte entra en el extracto que cierra ese mes; después, en el del mes siguiente. El pago cae el
 * mismo mes del corte si su día es posterior al del corte, y si no, al mes siguiente. Sin fecha de corte devuelve null.
 */
export function primeraCuotaPorCorte(fechaCompra, fechaCorte, fechaPago = null) {
  if (!fechaCompra || !fechaCorte) return null;
  const [a, m, d] = fechaCompra.split('-').map(Number);
  const diaCorte = Number(fechaCorte.slice(8, 10)), diaPago = fechaPago ? Number(fechaPago.slice(8, 10)) : null;
  let anio = a, mes = m;
  if (d > Math.min(diaCorte, diasDelMes(a, m))) ({ anio, mes } = mes === 12 ? { anio: a + 1, mes: 1 } : { anio: a, mes: m + 1 });
  if (diaPago !== null && diaPago <= diaCorte) ({ anio, mes } = mes === 12 ? { anio: anio + 1, mes: 1 } : { anio, mes: mes + 1 });
  return inicioMes(anio, mes);
}

/**
 * Conceptos con fecha de pago que aún no tienen ningún movimiento en el mes, con su estado:
 * vencido (ya pasó), proximo (en 7 días o menos) o pendiente. Para meses pasados no se calcula,
 * porque el catálogo no guarda desde cuándo existe cada concepto.
 */
/** Conceptos del mes cuyo pago ya cubren (total o parcialmente) cuotas de tarjeta: [{nombre, cubierto}]. */
export const cubiertosConTarjeta = (filas, anio, mes) => filas
  .filter((f) => (f.cubierto_tarjeta || 0) > 0 && activoEnMes(f, anio, mes))
  .map((f) => ({ id: f.id, nombre: f.nombre, cubierto: f.cubierto_tarjeta }));

export function pendientesDePago(filas, anio, mes, hoy = hoyISO()) {
  if (claveMes(anio, mes) < hoy.slice(0, 7)) return [];
  const limite = sumarDias(hoy, 7);
  const estado = (vence) => (vence < hoy ? 'vencido' : vence <= limite ? 'proximo' : 'pendiente');
  const pagos = [];
  for (const f of filas) {
    if (!activoEnMes(f, anio, mes) || !aplicaEnMes(f, anio, mes)) continue;
    const previsto = montoAPagar(f);
    if (f.quincenal) {
      // dos pagos fijos (15 y último día); faltan 2 − movimientos del mes, siempre los últimos
      const fechas = [`${anio}-${pad2(mes)}-15`, `${anio}-${pad2(mes)}-${pad2(diasDelMes(anio, mes))}`];
      if (previsto <= 0) continue;
      fechas.slice(Math.min(f.n_mov, 2)).forEach((vence, i) => pagos.push({ ...f, vence, pago: Math.min(f.n_mov, 2) + i + 1, monto_pago: previsto / 2, estado: estado(vence) }));
    // una tarjeta se debe mientras tenga cuotas del mes sin pagar, aunque ya haya movimientos (p. ej. un abono)
    } else if (f.fecha_pago && (f.n_mov === 0 || deTarjeta(f)) && previsto > 0) { // previsto 0 (sin monto, ajuste de 0 o cubierto del todo con tarjeta): no hay nada que pagar
      const vence = vencimientoEnMes(f.fecha_pago, anio, mes);
      pagos.push({ ...f, vence, pago: 1, monto_pago: previsto, estado: estado(vence) });
    }
  }
  return pagos.sort((a, b) => a.vence.localeCompare(b.vence) || a.nombre.localeCompare(b.nombre));
}

/**
 * Encadena saldos: cada mes parte del saldo final del anterior.
 * meses: [{ ingresos, gastos, ahorro, ... }] → mismos objetos con saldoInicial y saldoFinal.
 */
export function proyectarMeses(inicial, meses) {
  let saldo = inicial;
  return meses.map((m) => {
    const saldoInicial = saldo;
    saldo = saldoInicial + m.ingresos - m.gastos - m.ahorro;
    return { ...m, saldoInicial, saldoFinal: saldo };
  });
}

/**
 * Calendario de cuotas de una compra con tarjeta (sistema francés: cuota fija, interés sobre saldo).
 * Con tasa 0 el capital se reparte parejo. Todo en pesos enteros; la última cuota absorbe el redondeo.
 * La primera cuota vence en (anio, mes) y las siguientes mes a mes.
 */
export function calendarioCuotas({ monto, cuotas, tasaMensual = 0, anio, mes }) {
  const n = Math.max(1, Math.round(cuotas));
  const r = tasaMensual;
  const fija = r > 0 ? Math.round((monto * r) / (1 - (1 + r) ** -n)) : Math.round(monto / n);
  let saldo = monto, a = anio, m = mes;
  const out = [];
  for (let k = 1; k <= n; k++) {
    const interes = Math.round(saldo * r);
    const capital = k === n ? saldo : Math.min(saldo, fija - interes);
    out.push({ numero: k, anio: a, mes: m, capital, interes, valor: capital + interes });
    saldo -= capital;
    ({ anio: a, mes: m } = mesSiguiente(a, m));
  }
  return out;
}

/** Interés que se cobra con un abono a capital: un mes sobre lo abonado (el que ese capital habría generado hasta la próxima cuota). */
export const interesDeAbono = (capital, tasaMensual) => Math.round((capital || 0) * (tasaMensual || 0));

/**
 * Cuotas que quedan al abonar capital a un préstamo, ACORTANDO EL PLAZO: la cuota se mantiene (la menor cantidad de cuotas
 * cuya cuota fija no pase de la actual) y se eliminan cuotas del final. pendientes: [{capital, valor, vencimiento}] en orden.
 * Devuelve { restante, cuotas: [{numero, capital, interes, valor}] } (sin cuotas si el abono salda el capital).
 */
export function recalcularTrasAbono({ pendientes, abono, tasaMensual = 0 }) {
  const capital = pendientes.reduce((t, q) => t + q.capital, 0);
  const restante = Math.max(0, capital - abono);
  if (restante <= 0.005 || !pendientes.length) return { restante: 0, cuotas: [] };
  const [anio, mes] = pendientes[0].vencimiento.split('-').map(Number);
  const cuotaActual = pendientes[0].valor;
  for (let n = 1; n <= pendientes.length; n++) {
    const cal = calendarioCuotas({ monto: restante, cuotas: n, tasaMensual, anio, mes });
    if (cal[0].valor <= cuotaActual + 0.5) return { restante, cuotas: cal };
  }
  return { restante, cuotas: calendarioCuotas({ monto: restante, cuotas: pendientes.length, tasaMensual, anio, mes }) };
}

/**
 * Qué hace un valor escrito en «Pagar ahora» para UN préstamo: paga las cuotas completas en orden mientras alcance y, si
 * todas las elegidas quedan cubiertas, lo que sobra se aplica como abono a capital (capital + un mes de interés sobre él,
 * `interesDeAbono`). cuotas: las elegidas, en orden [{id, valor, capital}]; capitalPendiente: lo que falta devolver del préstamo.
 * Devuelve { ids, valorCuotas, abono, interes, sobra, error }: `error` (texto) si el valor no se puede aplicar tal cual
 * (no alcanza para la siguiente cuota, o pasa de lo que falta por devolver); `sobra` = pesos sin aplicar.
 */
export function planearPagoPrestamo({ cuotas, capitalPendiente, monto, tasaMensual = 0 }) {
  const plan = { ids: [], valorCuotas: 0, abono: 0, interes: 0, sobra: 0, error: null };
  for (const q of cuotas) {
    if (plan.valorCuotas + q.valor > monto + 0.5) break;
    plan.valorCuotas += q.valor;
    plan.ids.push(q.id);
  }
  const resto = Math.round(monto - plan.valorCuotas);
  if (resto <= 0) return plan;
  plan.sobra = resto;
  if (plan.ids.length < cuotas.length) {
    plan.error = plan.ids.length ? `Alcanza para ${plan.ids.length} cuota${plan.ids.length === 1 ? '' : 's'} y sobran ${resto.toLocaleString('es-CO')}, que no cubren la siguiente.` : 'No alcanza para la primera cuota.';
    return plan;
  }
  let capital = Math.round(resto / (1 + tasaMensual));
  while (capital > 0 && capital + interesDeAbono(capital, tasaMensual) > resto) capital--;
  const falta = capitalPendiente - cuotas.slice(0, plan.ids.length).reduce((t, q) => t + q.capital, 0);
  if (capital > falta + 0.005) { plan.error = `Pasa de lo que falta por devolver (${Math.round(falta).toLocaleString('es-CO')} de capital más su interés).`; return plan; }
  plan.abono = capital;
  plan.interes = interesDeAbono(capital, tasaMensual);
  plan.sobra = resto - capital - plan.interes;
  return plan;
}

// --- Cajas de ahorro ---------------------------------------------------------------------
/** Tasa efectiva anual vigente en una fecha: la de la fila con `desde` más reciente que no pase de ella (o null). */
export function tasaVigente(tasas, fecha) {
  let vigente = null;
  for (const t of tasas) if (t.desde <= fecha && (!vigente || t.desde > vigente.desde)) vigente = t;
  return vigente ? vigente.tasa_ea : null;
}

/**
 * Rendimiento estimado entre `desde` (incluido) y `hasta` (excluido), con interés compuesto diario a la
 * tasa EA vigente cada día (como pagan las cajitas). Los flujos [{fecha, monto}] (aportes +, retiros −)
 * se aplican al comenzar su día. Es una estimación informativa: no descuenta impuestos ni redondeos del banco.
 * @returns {{rendimiento:number, saldoFinal:number, sinTasa:boolean}}
 */
export function estimarRendimiento({ saldo, flujos = [], tasas = [], desde, hasta }) {
  let s = saldo, ganado = 0, sinTasa = false;
  const porDia = new Map();
  for (const f of flujos) porDia.set(f.fecha, (porDia.get(f.fecha) ?? 0) + f.monto);
  for (let dia = desde; dia < hasta; dia = sumarDias(dia, 1)) {
    s += porDia.get(dia) ?? 0;
    const ea = tasaVigente(tasas, dia);
    if (ea === null) { sinTasa = true; continue; }
    const interes = s * ((1 + ea) ** (1 / 365) - 1);
    s += interes; ganado += interes;
  }
  return { rendimiento: ganado, saldoFinal: s, sinTasa };
}

/** Reparte `total` en pesos enteros proporcionalmente a `pesos`; la última parte absorbe el redondeo. */
export function repartir(total, pesos) {
  const suma = pesos.reduce((t, p) => t + p, 0);
  let acum = 0;
  return pesos.map((p, i) => {
    if (i === pesos.length - 1) return total - acum;
    const v = Math.round((total * p) / suma);
    acum += v;
    return v;
  });
}

// --- Tasas y formato de entrada ------------------------------------------------------------
/** Tasa efectiva anual (fracción) → mensual equivalente. */
export const eaAMensual = (ea) => (1 + ea) ** (1 / 12) - 1;
/** Tasa mensual (fracción) → efectiva anual equivalente. */
export const mensualAEa = (m) => (1 + m) ** 12 - 1;

/**
 * Da formato de miles (1.234.567) mientras se escribe un monto. El punto es separador de miles y la coma
 * es el decimal (máx. 2); admite un «-» inicial. Si pegan varias comas (1,234,567.5) se toman como miles.
 */
export function formatearEntrada(txt) {
  let t = String(txt ?? '');
  const neg = t.trim().startsWith('-');
  if ((t.match(/,/g) ?? []).length > 1) t = t.replace(/,/g, '').replace('.', ',');
  const [entero, ...dec] = t.replace(/[^\d,]/g, '').split(',');
  const miles = entero.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (neg ? '-' : '') + (dec.length ? `${miles},${dec.join('').slice(0, 2)}` : miles);
}

// --- Proyección de pagos de autopréstamos -------------------------------------------------------
/**
 * Agrupa por mes las cuotas de los autopréstamos activos: cuántas vencen, capital, interés, total del mes, lo que
 * falta por pagar, cuántas están vencidas y el capital que queda pendiente DESPUÉS de ese mes (suponiendo pagado todo
 * lo anterior). Empieza en el mes actual o en el de la cuota pendiente más antigua (si es anterior).
 * cuotas: [{prestamo_id, nombre, numero, plazo, vencimiento, capital, interes, valor, pagada}]
 */
export function proyectarPagosPrestamos(cuotas, hoy = hoyISO()) {
  const pend = cuotas.filter((q) => !q.pagada);
  if (!pend.length) return [];
  const inicio = [hoy.slice(0, 7), ...pend.map((q) => q.vencimiento.slice(0, 7))].sort()[0];
  const porMes = new Map();
  for (const q of cuotas) {
    const k = q.vencimiento.slice(0, 7);
    if (k < inicio) continue;
    porMes.set(k, [...(porMes.get(k) ?? []), q]);
  }
  const suma = (lista, campo) => lista.reduce((t, q) => t + q[campo], 0);
  return [...porMes.keys()].sort().map((k) => {
    const lista = porMes.get(k).sort((a, b) => a.nombre.localeCompare(b.nombre) || a.numero - b.numero);
    const faltan = lista.filter((q) => !q.pagada);
    const vencidas = faltan.filter((q) => q.vencimiento < hoy).length;
    const [anio, mes] = k.split('-').map(Number);
    return {
      clave: k, anio, mes, cuotas: lista, n: lista.length, capital: suma(lista, 'capital'), interes: suma(lista, 'interes'), total: suma(lista, 'valor'),
      porPagar: suma(faltan, 'valor'), vencidas, estado: !faltan.length ? 'pagado' : vencidas ? 'vencido' : 'pendiente',
      saldoDespues: suma(pend.filter((q) => q.vencimiento.slice(0, 7) > k), 'capital'),
    };
  });
}

/** Cuotas pendientes que se pagan «el mes»: las de ese mes y, si se pide, también las vencidas de meses anteriores. */
export const seleccionarCuotasMes = (pendientes, clave, incluirVencidas = true) =>
  pendientes.filter((q) => (incluirVencidas ? q.vencimiento.slice(0, 7) <= clave : q.vencimiento.slice(0, 7) === clave));

/** Minúsculas y sin tildes, para buscar sin distinguir «Café» de «cafe». */
export const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** ¿El texto contiene todas las palabras de la consulta (en cualquier orden, sin importar tildes ni mayúsculas)? */
export function coincide(texto, consulta) {
  const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
  if (!palabras.length) return true;
  const t = normalizar(texto);
  return palabras.every((w) => t.includes(w));
}

// --- Calculadora ---------------------------------------------------------------------------------
/** ¿El texto es una operación (y no un número, con o sin «-» inicial)? */
export const esExpresion = (txt) => /[+\-*/×÷−()%]/.test(String(txt ?? '').trim().replace(/^[-−]/, ''));

/**
 * Evalúa una operación con + − × ÷ (o * /), paréntesis y %, respetando la precedencia (sin eval). Los números se leen
 * con las reglas de `parseMonto` (punto = miles, coma = decimal). `n%` vale n/100. Redondea a 2 decimales.
 * Lanza Error con un mensaje para mostrar al usuario si la operación no es válida.
 */
export function evaluarExpresion(txt) {
  const t = String(txt ?? '').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/[\s$]/g, '');
  if (!t) throw new Error('Escribe una operación.');
  let i = 0;
  const malo = () => new Error('Revisa la operación.');
  const numero = () => {
    const m = /^[\d.,]+/.exec(t.slice(i));
    if (!m) throw malo();
    i += m[0].length;
    const n = parseMonto(m[0]);
    if (!Number.isFinite(n)) throw malo();
    return n;
  };
  const primario = () => {
    if (t[i] !== '(') return numero();
    i++;
    const v = suma();
    if (t[i] !== ')') throw malo();
    i++;
    return v;
  };
  const factor = () => {
    if (t[i] === '-') { i++; return -factor(); }
    if (t[i] === '+') { i++; return factor(); }
    let v = primario();
    while (t[i] === '%') { i++; v /= 100; }
    return v;
  };
  const termino = () => {
    let v = factor();
    while (t[i] === '*' || t[i] === '/') {
      const op = t[i++], d = factor();
      if (op === '/' && d === 0) throw new Error('No se puede dividir por cero.');
      v = op === '*' ? v * d : v / d;
    }
    return v;
  };
  function suma() {
    let v = termino();
    while (t[i] === '+' || t[i] === '-') { const op = t[i++], d = termino(); v = op === '+' ? v + d : v - d; }
    return v;
  }
  const r = suma();
  if (i < t.length) throw malo();
  if (!Number.isFinite(r)) throw malo();
  return Math.round(r * 100) / 100;
}

/** Número → texto con el formato de los campos de dinero (miles con punto, coma decimal). */
export const formatoDinero = (n) => formatearEntrada(String(n).replace('.', ','));

/** Ícono de una caja de ahorro según su nombre (🐷 si ninguna palabra coincide). */
const ICONOS_CAJA = [
  [/viaj|vacacion|paseo|turismo|vuelo/, '✈️'], [/emergenc|imprevist|reserva|colchon/, '🛡️'], [/ganancia|interes|rendimiento/, '💰'],
  [/casa|vivienda|apartament|hogar|arriendo|inmueble/, '🏠'], [/carro|moto|vehicul|auto\b|automovil/, '🚗'],
  [/educacion|estudio|colegio|universidad|matricula|curso/, '🎓'], [/salud|medic|odontolog|clinica/, '🩺'],
  [/navidad|fiesta|regalo|cumple/, '🎁'], [/boda|matrimonio/, '💍'], [/jubilacion|pension|retiro/, '🏖️'], [/bebe|hijo|hija|nino/, '👶'],
  [/tecnolog|celular|computador|portatil|electrodomestic/, '💻'], [/negocio|inversion|empresa|proyecto/, '📈'], [/mascota|perro|gato/, '🐾'],
];
export function iconoCaja(nombre) {
  const t = normalizar(nombre);
  return ICONOS_CAJA.find(([re]) => re.test(t))?.[1] ?? '🐷';
}

/** «hace 4 min», «hace 2 h»… para un momento ISO; null si no hay momento o pasó más de un día (mostrar la fecha). */
export function haceTiempo(iso, ahora = Date.now()) {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  const seg = Math.max(0, Math.round((ahora - t) / 1000));
  if (seg < 45) return 'hace unos segundos';
  if (seg < 3600) return `hace ${Math.max(1, Math.round(seg / 60))} min`;
  if (seg < 86400) return `hace ${Math.round(seg / 3600)} h`;
  return null;
}

/** Ícono de un grupo de gasto según su nombre (🧾 si ninguna palabra coincide; 🐷 para el ahorro). */
const ICONOS_GRUPO = [
  [/ahorro/, '🐷'], [/servicio|luz|agua|energia|internet|gas\b/, '💡'], [/aliment|mercado|comida|super/, '🛒'], [/transporte|movilidad|gasolina|taxi|bus/, '🚌'],
  [/hogar|casa|arriendo|vivienda|aseo/, '🏠'], [/deuda|credito|tarjeta|prestamo|cuota/, '💳'], [/salud|medic|farmacia/, '🩺'], [/educa|colegio|universidad|curso/, '🎓'],
  [/entreten|ocio|diversion|salida|viaje/, '🎉'], [/ropa|vestuario|calzado/, '👕'], [/mascota|perro|gato/, '🐾'], [/impuesto|seguro/, '📄'],
];
export function iconoGrupo(grupo, categoria) {
  if (categoria === 'Ahorro') return '🐷';
  const t = normalizar(grupo);
  return ICONOS_GRUPO.find(([re]) => re.test(t))?.[1] ?? '🧾';
}

/**
 * Reparte un pago entre la cuenta principal y otras: la principal pone lo que falta para el total.
 * `otras`: [{cuenta_id, monto}] (las filas totalmente vacías se ignoran). Devuelve { partes, error }:
 * `partes` empieza por la principal y `error` es el primer problema encontrado (o null).
 */
export function repartirPago(total, cuentaId, otras = []) {
  const centavos = (n) => Math.round(n * 100) / 100;
  const filas = otras.filter((o) => o.cuenta_id || o.monto);
  const partes = [{ cuenta_id: cuentaId || null, monto: total }, ...filas.map((o) => ({ cuenta_id: o.cuenta_id || null, monto: o.monto }))];
  if (!filas.length) return { partes, error: null };
  partes[0].monto = centavos(total - filas.reduce((s, o) => s + (o.monto > 0 ? o.monto : 0), 0));
  let error = null;
  if (partes.some((p) => !p.cuenta_id)) error = 'Elige la cuenta de cada parte del pago.';
  else if (new Set(partes.map((p) => Number(p.cuenta_id))).size !== partes.length) error = 'No repitas la misma cuenta en el pago.';
  else if (filas.some((o) => !(o.monto > 0))) error = 'Cada parte debe tener un valor mayor que cero.';
  else if (!(partes[0].monto > 0)) error = 'Las otras cuentas deben sumar menos que el total del pago.';
  return { partes, error };
}

/** Efectos posibles de un abono a una tarjeta sobre lo que sobra después de las cuotas del mes. */
export const EFECTOS_ABONO = [
  ['plazo', 'Reducir el plazo (misma cuota, menos meses)'],
  ['cuota', 'Reducir la cuota (mismos meses)'],
  ['adelantar', 'Adelantar cuotas (quedan pagadas)'],
  ['proxima', 'Reducir solo la próxima cuota'],
];

/**
 * Cuotas para `capital` pagando lo mismo que se venía pagando (la mediana de las pendientes, que ignora una primera o
 * última más pequeña): todas iguales y la última con lo que falte. Nunca más cuotas que las que había.
 */
function conLaMismaCuota(capital, pendientes, tasaMensual = 0) {
  const cuota = pendientes.map((q) => q.valor).sort((a, b) => a - b)[Math.floor(pendientes.length / 2)];
  const out = [];
  let saldo = capital;
  while (saldo > 0.005 && out.length < pendientes.length) {
    const interes = Math.round(saldo * tasaMensual);
    let k = Math.min(saldo, cuota - interes);
    // unos pesos de redondeo no forman una cuota aparte
    if (saldo - k <= pendientes.length || out.length === pendientes.length - 1) k = saldo;
    out.push({ capital: k, interes, valor: k + interes });
    saldo -= k;
  }
  return out;
}

/**
 * Qué hace un abono a una tarjeta, sin tocar la base.
 * compras: [{id, descripcion, fecha, num_cuotas, tasa_mensual, pendientes: [{id, anio, mes, capital, interes, valor}] (en orden)}].
 * `cargos` son intereses o cobros del banco incluidos en `monto` (no bajan deuda). Con `primeroUnaCuota` se cubren antes
 * que nada las compras a 1 cuota (aunque se cobren después), de la más antigua a la más nueva; si no alcanza, ahí termina.
 * Con `pagarMes`, luego se pagan las cuotas del mes del abono y las vencidas. El sobrante va a `destino`
 * ([{compra_id, monto}], que debe sumar exactamente el sobrante) o, si va vacío, se reparte por tasa más alta y luego
 * compra más antigua, con el `efecto` elegido.
 * Devuelve { error, unaCuota, delMes, sobrante, debe: {compra_id: máximo que admite},
 *   porCompra: [{compra_id, despues, pagar: [ids], capital}] }: `despues` son las cuotas que quedan (las de `pagar` salen
 * pagadas) y `capital` lo abonado sin pasar por una cuota.
 */
export function planearAbono({ compras, fecha, monto, cargos = 0, pagarMes = true, primeroUnaCuota = false, efecto = 'plazo', destino = [] }) {
  const mes = fecha.slice(0, 7);
  const info = { unaCuota: 0, delMes: 0, sobrante: 0, debe: {} };
  const falla = (error) => ({ ...info, error, porCompra: [] });
  const cifra = (n) => Math.round(n).toLocaleString('es-CO');
  const suma = (lista, k) => lista.reduce((t, q) => t + q[k], 0);
  if (!(monto > 0)) return falla('El abono debe ser mayor que cero.');
  if (!(cargos >= 0) || cargos > monto) return falla('Los intereses o cargos no pueden pasar del valor del abono.');
  const estado = compras.map((c) => ({ c, filas: c.pendientes.map((q) => ({ ...q })), pagar: new Set() }));
  const libres = (e) => e.filas.filter((q) => !e.pagar.has(q.id) && claveMes(q.anio, q.mes) >= mes);
  let resto = monto - cargos, alcanzo = true;
  const esUnaCuota = (e) => primeroUnaCuota && e.c.num_cuotas === 1;
  const porAntiguedad = (a, b) => a.c.fecha.localeCompare(b.c.fecha) || a.c.id - b.c.id;
  for (const e of estado.filter(esUnaCuota).sort(porAntiguedad)) {
    for (const q of [...e.filas]) {
      if (resto + 0.5 >= q.valor) { e.pagar.add(q.id); resto -= q.valor; info.unaCuota += q.valor; continue; }
      alcanzo = false;
      const k = Math.min(Math.max(0, resto), q.capital);
      q.capital -= k; q.valor = q.capital + q.interes; resto -= k; info.unaCuota += k;
      if (q.capital <= 0.005) e.filas.splice(e.filas.indexOf(q), 1);
    }
  }
  if (pagarMes && alcanzo) {
    for (const e of estado.filter((x) => !esUnaCuota(x))) {
      for (const q of e.filas.filter((x) => claveMes(x.anio, x.mes) <= mes)) { info.delMes += q.valor; e.pagar.add(q.id); }
    }
    if (info.delMes > resto + 0.5) return falla(`No alcanza para las cuotas del mes y vencidas (${cifra(info.delMes)}). Desmarca «Primero pagar» para aplicar el abono de otra forma.`);
    resto -= info.delMes;
  }
  resto = Math.max(0, Math.round(resto * 100) / 100);
  info.sobrante = resto;
  const capacidad = (e) => (esUnaCuota(e) ? 0 : suma(libres(e), efecto === 'adelantar' ? 'valor' : 'capital'));
  for (const e of estado) info.debe[e.c.id] = capacidad(e);
  const asignado = new Map();
  const elegidos = destino.filter((d) => d.monto);
  if (elegidos.length) {
    if (elegidos.some((d) => !(d.monto > 0))) return falla('Los valores de las compras deben ser mayores que cero.');
    for (const d of elegidos) asignado.set(d.compra_id, d.monto);
    const total = [...asignado.values()].reduce((t, v) => t + v, 0);
    if (total - resto > 0.5) return falla(`Te pasaste por ${cifra(total - resto)}: para repartir hay ${cifra(resto)}.`);
    if (resto - total > 0.5) return falla(`Faltan ${cifra(resto - total)} por repartir.`);
    for (const [id, v] of asignado) {
      const e = estado.find((x) => x.c.id === id);
      const tope = e ? capacidad(e) : 0;
      if (v > tope + 0.5) return falla(`«${e?.c.descripcion ?? 'Esa compra'}» solo admite ${cifra(tope)}.`);
    }
  } else if (resto > 0.5) {
    let queda = resto;
    for (const e of [...estado].sort((a, b) => b.c.tasa_mensual - a.c.tasa_mensual || porAntiguedad(a, b))) {
      const v = Math.min(queda, capacidad(e));
      if (v > 0) { asignado.set(e.c.id, v); queda -= v; }
    }
    if (queda > 0.5) return falla(`El abono pasa de lo que se debe: sobran ${cifra(queda)}.`);
  }

  /** Baja capital de las próximas cuotas, en orden; la que queda sin capital desaparece. */
  const reducirProximas = (e, x) => {
    for (const q of libres(e)) {
      if (x <= 0.005) break;
      const k = Math.min(x, q.capital);
      q.capital -= k; q.valor = q.capital + q.interes; x -= k;
      if (q.capital <= 0.005) e.filas.splice(e.filas.indexOf(q), 1);
    }
  };
  for (const e of estado) {
    let x = asignado.get(e.c.id) ?? 0;
    if (!(x > 0)) continue;
    if (efecto === 'adelantar') {
      for (const q of libres(e)) {
        if (x + 0.5 < q.valor) break;
        e.pagar.add(q.id); x -= q.valor;
      }
      reducirProximas(e, x);
    } else if (efecto === 'proxima') {
      reducirProximas(e, x);
    } else {
      const quedan = libres(e);
      const capital = suma(quedan, 'capital') - x;
      e.filas = e.filas.filter((q) => !quedan.includes(q));
      if (capital <= 0.5) continue;
      // «cuota»: los mismos meses, recalculando el valor; «plazo»: el valor de siempre y el sobrante en la última
      const nuevas = efecto === 'cuota'
        ? calendarioCuotas({ monto: capital, cuotas: quedan.length, tasaMensual: e.c.tasa_mensual, anio: quedan[0].anio, mes: quedan[0].mes })
        : conLaMismaCuota(capital, quedan, e.c.tasa_mensual);
      // cada cuota nueva ocupa el mes (y el registro) de las que había
      e.filas.push(...nuevas.map((q, i) => ({ id: quedan[i].id, anio: quedan[i].anio, mes: quedan[i].mes, capital: q.capital, interes: q.interes, valor: q.valor })));
    }
  }
  const porCompra = estado.map((e) => ({
    compra_id: e.c.id, despues: e.filas, pagar: [...e.pagar],
    capital: Math.round((suma(e.c.pendientes, 'capital') - suma(e.filas, 'capital')) * 100) / 100,
  })).filter((p) => p.pagar.length || p.capital > 0);
  return { ...info, error: porCompra.length || cargos > 0 ? null : 'El abono no cambia ninguna cuota.', porCompra };
}

/**
 * Las cuotas pendientes de una tarjeta agrupadas por compra, mirando desde el mes `clave` (AAAA-MM): por cada una lo
 * vencido (meses anteriores), lo de ese mes y el total que falta; primero las de más vencido. `aPagar` son los ids de lo
 * vencido y del mes o, si no debe nada todavía, el de su próxima cuota. `cuotas` en orden, como llegan.
 */
export function agruparPorCompra(cuotas, clave) {
  const grupos = new Map();
  for (const q of cuotas) {
    const g = grupos.get(q.compra_id) ?? { compra_id: q.compra_id, descripcion: q.descripcion, fecha_compra: q.fecha_compra,
      cuotas: [], vencido: 0, nVencidas: 0, delMes: 0, deuda: 0, interes: 0, aPagar: [] };
    const k = claveMes(q.anio, q.mes);
    g.cuotas.push(q);
    g.deuda += q.valor; g.interes += q.interes;
    if (k < clave) { g.vencido += q.valor; g.nVencidas++; } else if (k === clave) g.delMes += q.valor;
    if (k <= clave) g.aPagar.push(q.id);
    grupos.set(q.compra_id, g);
  }
  return [...grupos.values()].map((g) => ({ ...g, aPagar: g.aPagar.length ? g.aPagar : [g.cuotas[0].id] }))
    .sort((a, b) => b.vencido - a.vencido || b.delMes - a.delMes || a.descripcion.localeCompare(b.descripcion));
}
