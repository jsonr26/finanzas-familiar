// Consultas y comandos de dominio sobre la base de datos.
import { all, get, run, transaction } from './db.js';
import { sugerir, sugeridoAnual } from './planAnual.js';
import { inicioMes, inicioMesSig, claveMes, hoyISO, primeraCuotaPorCorte, activoEnMes, mesAnterior, saldoInicial, montoPrevisto, proyectarMeses, calendarioCuotas, estimarRendimiento, repartir, recalcularTrasAbono, interesDeAbono, vencimientoEnMes, proyectarPagosPrestamos, repartirPago, planearAbono } from './calc.js';

// --- Personas ------------------------------------------------------------------
export const personas = (soloActivas = true) =>
  all(`SELECT * FROM personas ${soloActivas ? 'WHERE activo = 1' : ''} ORDER BY nombre`);
export const crearPersona = (nombre) => run('INSERT INTO personas (nombre) VALUES (?)', [nombre]);
export const personaPorNombre = (nombre) => get('SELECT * FROM personas WHERE nombre = ?', [nombre]);

// --- Conceptos -----------------------------------------------------------------
export const TIPOS = {
  ingreso: 'Ingreso', descuento: 'Descuento', gasto_fijo: 'Gasto fijo', gasto_variable: 'Gasto variable',
};

export function conceptos({ tipo, soloActivos = false } = {}) {
  const w = [], p = [];
  if (tipo) { w.push('c.tipo = ?'); p.push(tipo); }
  if (soloActivos) w.push('c.activo = 1');
  return all(`SELECT c.*, p.nombre AS responsable, ca.nombre AS caja FROM conceptos c LEFT JOIN personas p ON p.id = c.responsable_id
    LEFT JOIN cajas_ahorro ca ON ca.id = c.caja_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY c.tipo, c.grupo, c.nombre`, p);
}

export const PERIODICIDADES = { mensual: 'Mensual', anual: 'Anual', manual: 'Manual (fecha puntual)' };

export const grupos = () => all('SELECT nombre FROM grupos ORDER BY nombre').map((g) => g.nombre);
export const crearGrupo = (nombre) => run('INSERT OR IGNORE INTO grupos (nombre) VALUES (?)', [nombre.trim()]);

export function guardarConcepto(c) {
  const grupo = c.grupo?.trim() || null;
  const fecha = c.fecha_pago || null;
  const notas = c.notas?.trim() || null;
  const inactivo = c.activo === false;
  const baja = inactivo ? c.fecha_baja || hoyISO() : null;
  if (baja && baja.slice(0, 7) > hoyISO().slice(0, 7)) throw new Error('«Inactivo desde» no puede ser de un mes futuro.');
  const caja = c.caja_id ? Number(c.caja_id) : null;
  const categoria = caja ? 'Ahorro' : c.categoria || 'Gasto'; // un concepto que abona a una caja es siempre ahorro
  const cada = (c.periodicidad || 'mensual') === 'mensual' ? Math.round(Number(c.cada_meses) || 1) : 1;
  if (!(cada >= 1 && cada <= 12)) throw new Error('La frecuencia debe ser entre 1 y 12 meses.');
  const quincenal = (c.periodicidad || 'mensual') === 'mensual' && c.quincenal ? 1 : 0;
  if (quincenal && cada > 1) throw new Error('Quincenal no se combina con «cada N meses».');
  if (cada > 1 && !fecha) throw new Error('Indica la fecha de pago: su mes marca en qué meses toca pagar.');
  const vals = [c.tipo, c.nombre.trim(), grupo, categoria, fecha ? Number(fecha.slice(8, 10)) : null,
    c.responsable_id || null, c.presupuestado ? 1 : 0, fecha, c.periodicidad || 'mensual', Number(c.monto_estimado) || 0, cada, caja, notas, quincenal];
  return transaction(() => {
    if (grupo) run('INSERT OR IGNORE INTO grupos (nombre) VALUES (?)', [grupo]);
    if (c.id) {
      run(`UPDATE conceptos SET tipo=?, nombre=?, grupo=?, categoria=?, dia_pago=?, responsable_id=?, presupuestado=?, fecha_pago=?, periodicidad=?, monto_estimado=?, cada_meses=?, caja_id=?, notas=?, quincenal=? WHERE id=?`, [...vals, c.id]);
      // el estado solo cambia si el formulario lo envía (activo explícito)
      if (c.activo !== undefined) run('UPDATE conceptos SET activo=?, fecha_baja=? WHERE id=?', [inactivo ? 0 : 1, baja, c.id]);
      return c.id;
    }
    return run(`INSERT INTO conceptos (tipo, nombre, grupo, categoria, dia_pago, responsable_id, presupuestado, fecha_pago, periodicidad, monto_estimado, cada_meses, caja_id, notas, quincenal) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, vals);
  });
}

/** Lo que aún se debe por cuotas de tarjeta o autopréstamo ligadas a un concepto (para avisar antes de darlo de baja). */
export const deudaPendienteConcepto = (id) => get(
  `SELECT COALESCE((SELECT SUM(q.valor) FROM tarjetas t JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id JOIN cuotas_tarjeta q ON q.compra_id = ct.id
                     WHERE t.concepto_id = ? AND q.movimiento_id IS NULL), 0)
        + COALESCE((SELECT SUM(q.valor) FROM autoprestamos a JOIN cuotas q ON q.prestamo_id = a.id
                     WHERE a.concepto_id = ? AND q.movimiento_id IS NULL), 0) AS total`, [id, id]).total;

/** Dar de baja no borra: conserva el historial y deja de ofrecerse en formularios. */
export const darDeBaja = (id, desde = hoyISO()) => run(`UPDATE conceptos SET activo=0, fecha_baja=? WHERE id=?`, [desde, id]);
export const reactivar = (id) => run(`UPDATE conceptos SET activo=1, fecha_baja=NULL WHERE id=?`, [id]);
export const usosConcepto = (id) =>
  get(`SELECT (SELECT COUNT(*) FROM movimientos WHERE concepto_id=?)
            + (SELECT COUNT(*) FROM ingresos WHERE concepto_id=?)
            + (SELECT COUNT(*) FROM presupuesto WHERE concepto_id=?)
            + (SELECT COUNT(*) FROM tarjetas WHERE concepto_id=?)
            + (SELECT COUNT(*) FROM autoprestamos WHERE concepto_id=?)
            + (SELECT COUNT(*) FROM compras_cubre WHERE concepto_id=?) AS n`, [id, id, id, id, id, id]).n;
export const eliminarConcepto = (id) => {
  if (usosConcepto(id) > 0) throw new Error('El concepto tiene historial; dalo de baja en lugar de eliminarlo.');
  run('DELETE FROM conceptos WHERE id=?', [id]);
};

// --- Ingresos ------------------------------------------------------------------
export const ingresosMes = (anio, mes) => all(
  `SELECT i.*, c.nombre AS concepto, p.nombre AS persona, cu.nombre AS cuenta FROM ingresos i
     JOIN conceptos c ON c.id = i.concepto_id LEFT JOIN personas p ON p.id = i.persona_id
     LEFT JOIN cuentas cu ON cu.id = i.cuenta_id
    WHERE anio=? AND mes=? ORDER BY i.quincena, p.nombre, i.clase = 'descuento', c.nombre`, [anio, mes]);

export function guardarIngreso(x) {
  const v = [x.anio, x.mes, x.quincena, x.persona_id || null, x.concepto_id, x.clase, x.monto, x.nota || null, x.cuenta_id || null];
  if (x.id) {
    run(`UPDATE ingresos SET anio=?, mes=?, quincena=?, persona_id=?, concepto_id=?, clase=?, monto=?, nota=?, cuenta_id=? WHERE id=?`, [...v, x.id]);
    return x.id;
  }
  return run(`INSERT INTO ingresos (anio, mes, quincena, persona_id, concepto_id, clase, monto, nota, cuenta_id, creado_en) VALUES (?,?,?,?,?,?,?,?,?,?)`, [...v, ahoraISO()]);
}
/** Momento actual en ISO (UTC): se guarda en `creado_en` al anotar un movimiento o un ingreso. */
const ahoraISO = () => new Date().toISOString();

export const eliminarIngreso = (id) => run('DELETE FROM ingresos WHERE id=?', [id]);

/** Copia las líneas del mes anterior (solo de conceptos activos) a un mes que aún no tiene ingresos. */
export function copiarIngresos(anio, mes) {
  if (ingresosMes(anio, mes).length) throw new Error('Este mes ya tiene ingresos registrados.');
  const ant = mesAnterior(anio, mes);
  run(`INSERT INTO ingresos (anio, mes, persona_id, concepto_id, clase, monto, nota, quincena, cuenta_id, creado_en)
       SELECT ?, ?, i.persona_id, i.concepto_id, i.clase, i.monto, i.nota, i.quincena, i.cuenta_id, ?
         FROM ingresos i JOIN conceptos c ON c.id = i.concepto_id
        WHERE i.anio = ? AND i.mes = ? AND c.activo = 1`, [anio, mes, ahoraISO(), ant.anio, ant.mes]);
  const n = get('SELECT changes() AS n').n;
  if (!n) throw new Error('El mes anterior no tiene ingresos para copiar.');
  return n;
}

/**
 * El último movimiento o ingreso anotado (por `creado_en`; los viejos sin hora cuentan como anteriores a los nuevos y entre
 * sí se ordenan por id). Devuelve { tipo: 'movimiento'|'ingreso', id, anio, mes, fecha, concepto, monto, cuenta, clase, creado_en } o null.
 */
export function ultimoRegistro() {
  const mov = get(`SELECT m.id, m.fecha, c.nombre AS concepto, m.monto, cu.nombre AS cuenta, m.creado_en FROM movimientos m
      JOIN conceptos c ON c.id = m.concepto_id LEFT JOIN cuentas cu ON cu.id = m.cuenta_id
     ORDER BY COALESCE(m.creado_en, '') DESC, m.id DESC LIMIT 1`);
  const ing = get(`SELECT i.id, i.anio, i.mes, i.clase, c.nombre AS concepto, i.monto, cu.nombre AS cuenta, i.creado_en FROM ingresos i
      JOIN conceptos c ON c.id = i.concepto_id LEFT JOIN cuentas cu ON cu.id = i.cuenta_id
     ORDER BY COALESCE(i.creado_en, '') DESC, i.id DESC LIMIT 1`);
  const m = mov ? { tipo: 'movimiento', ...mov, anio: Number(mov.fecha.slice(0, 4)), mes: Number(mov.fecha.slice(5, 7)) } : null;
  const i = ing ? { tipo: 'ingreso', ...ing, fecha: null } : null;
  if (!m || !i) return m ?? i;
  return (i.creado_en ?? '') > (m.creado_en ?? '') ? i : m;
}

/**
 * El último movimiento o ingreso anotado en cada cuenta (mismo criterio que `ultimoRegistro`), de cualquier mes.
 * Las cuentas sin registros y lo anotado sin cuenta no salen. En el orden de `cuentas()`.
 */
export function ultimosPorCuenta() {
  const filas = all(`SELECT * FROM (
      SELECT 'movimiento' AS tipo, m.id, m.cuenta_id, m.fecha, c.nombre AS concepto, m.monto, NULL AS clase,
             CAST(substr(m.fecha, 1, 4) AS INTEGER) AS anio, CAST(substr(m.fecha, 6, 2) AS INTEGER) AS mes, COALESCE(m.creado_en, '') AS creado
        FROM movimientos m JOIN conceptos c ON c.id = m.concepto_id WHERE m.cuenta_id IS NOT NULL
      UNION ALL
      SELECT 'ingreso', i.id, i.cuenta_id, NULL, c.nombre, i.monto, i.clase, i.anio, i.mes, COALESCE(i.creado_en, '')
        FROM ingresos i JOIN conceptos c ON c.id = i.concepto_id WHERE i.cuenta_id IS NOT NULL)
    ORDER BY creado DESC, tipo = 'ingreso', id DESC`);
  return cuentas().flatMap((cu) => {
    const f = filas.find((x) => x.cuenta_id === cu.id);
    return f ? [{ ...f, cuenta: cu.nombre }] : [];
  });
}

/** Saldo con el que arranca el mes: el escrito a mano o, si no hay, el que arrastran los meses previos. */
function mapasHistoricos() {
  const neto = {}, gasto = {}, manual = {};
  for (const r of all('SELECT anio, mes, clase, SUM(monto) AS t FROM ingresos GROUP BY anio, mes, clase')) {
    const k = claveMes(r.anio, r.mes);
    neto[k] = (neto[k] ?? 0) + (r.clase === 'descuento' ? -r.t : r.t);
  }
  for (const r of all('SELECT substr(fecha, 1, 7) AS k, SUM(monto) AS t FROM movimientos WHERE autoprestamo_id IS NULL GROUP BY k')) gasto[r.k] = r.t;
  for (const r of all('SELECT anio, mes, saldo_anterior AS s FROM saldos_mes')) manual[claveMes(r.anio, r.mes)] = r.s;
  return { neto, gasto, manual, base: saldoBaseCuentas() };
}
/**
 * Suma de los saldos iniciales de las cuentas que cuenta la vista Cuentas (activas o con movimientos): es con lo
 * que arranca la cadena de saldos de Mes, Inicio, Resumen anual y la proyección.
 */
export const saldoBaseCuentas = () => get(
  `SELECT COALESCE(SUM(saldo_inicial), 0) AS t FROM cuentas c
    WHERE activo = 1 OR EXISTS (SELECT 1 FROM ingresos WHERE cuenta_id = c.id) OR EXISTS (SELECT 1 FROM movimientos WHERE cuenta_id = c.id)`).t;
export const saldoAnteriorInfo = (anio, mes) => saldoInicial(mapasHistoricos(), anio, mes);
export const saldoAnterior = (anio, mes) => saldoAnteriorInfo(anio, mes).valor;
export const guardarSaldoAnterior = (anio, mes, s) =>
  run(`INSERT INTO saldos_mes (anio, mes, saldo_anterior) VALUES (?,?,?)
       ON CONFLICT(anio, mes) DO UPDATE SET saldo_anterior = excluded.saldo_anterior`, [anio, mes, s]);
/** Vuelve al saldo automático (el que arrastran los meses previos). */
export const quitarSaldoAnterior = (anio, mes) => run('DELETE FROM saldos_mes WHERE anio=? AND mes=?', [anio, mes]);

// --- Movimientos ---------------------------------------------------------------
export const movimientosMes = (anio, mes) => all(
  `SELECT m.*, c.nombre AS concepto, c.grupo, c.categoria, p.nombre AS persona, cu.nombre AS cuenta FROM movimientos m
     JOIN conceptos c ON c.id = m.concepto_id LEFT JOIN personas p ON p.id = m.persona_id
     LEFT JOIN cuentas cu ON cu.id = m.cuenta_id
    WHERE m.fecha >= ? AND m.fecha < ? ORDER BY m.fecha DESC, m.id DESC`, [inicioMes(anio, mes), inicioMesSig(anio, mes)]);

export function guardarMovimiento(x) {
  const v = [x.fecha, x.concepto_id, x.persona_id || null, x.monto, x.nota || null, x.cuenta_id || null];
  return transaction(() => {
    let id = x.id;
    const previo = id ? get('SELECT autoprestamo_id, pago_id, concepto_id FROM movimientos WHERE id=?', [id]) : null;
    if (previo?.autoprestamo_id) v[5] = null; // pagado con un autopréstamo: no sale de ninguna cuenta
    if (previo && Number(x.concepto_id) !== previo.concepto_id && abonoDeMovimiento(id)) throw new Error('Es un abono a la tarjeta: no se puede cambiar el concepto.');
    if (previo?.pago_id) {
      if (Number(x.concepto_id) !== previo.concepto_id) throw new Error('Es parte de un pago dividido entre cuentas: no se puede cambiar el concepto.');
      // las partes de un pago comparten fecha
      run('UPDATE movimientos SET fecha=? WHERE pago_id=?', [x.fecha, previo.pago_id]);
      run('UPDATE cajas_movs SET fecha=? WHERE movimiento_id IN (SELECT id FROM movimientos WHERE pago_id=?)', [x.fecha, previo.pago_id]);
    }
    if (id) run(`UPDATE movimientos SET fecha=?, concepto_id=?, persona_id=?, monto=?, nota=?, cuenta_id=? WHERE id=?`, [...v, id]);
    else id = run(`INSERT INTO movimientos (fecha, concepto_id, persona_id, monto, nota, cuenta_id, creado_en) VALUES (?,?,?,?,?,?,?)`, [...v, ahoraISO()]);
    sincronizarCajaDelMovimiento(id, x);
    return id;
  });
}

/**
 * Si el concepto abona a una caja de ahorro, mantiene el aporte de la caja ligado a este movimiento (se crea, se
 * actualiza o se mueve de caja al editar, y se borra si el concepto ya no tiene caja). Un monto negativo es un retiro.
 */
function sincronizarCajaDelMovimiento(id, x) {
  const c = get('SELECT caja_id, nombre FROM conceptos WHERE id=?', [x.concepto_id]);
  const previo = get('SELECT id FROM cajas_movs WHERE movimiento_id=?', [id]);
  if (!c?.caja_id) { if (previo) run('DELETE FROM cajas_movs WHERE id=?', [previo.id]); return; }
  const datos = [c.caja_id, x.fecha, x.monto < 0 ? 'retiro' : 'aporte', Math.abs(x.monto), `Pago de «${c.nombre}»`];
  if (previo) run('UPDATE cajas_movs SET caja_id=?, fecha=?, tipo=?, monto=?, nota=? WHERE id=?', [...datos, previo.id]);
  else run('INSERT INTO cajas_movs (caja_id, fecha, tipo, monto, nota, movimiento_id) VALUES (?,?,?,?,?,?)', [...datos, id]);
}

/**
 * Quita un movimiento. Si pagaba cuotas de un autopréstamo, también se quitan los aportes que esas cuotas
 * hicieron a las cajas y el préstamo vuelve a quedar activo (las cuotas de tarjeta se reabren solas por la FK).
 * Si es parte de un pago dividido entre cuentas, se quitan todas las partes.
 */
export function eliminarMovimiento(id) {
  transaction(() => {
    const pago = get('SELECT pago_id FROM movimientos WHERE id=?', [id])?.pago_id;
    // un abono o ajuste ligado a este pago devuelve las cuotas a como estaban
    for (const a of all('SELECT * FROM abonos_tarjeta WHERE movimiento_id=? ORDER BY id DESC', [pago ?? id])) revertirAbonoTarjeta(a);
    if (pago) {
      run('DELETE FROM cajas_movs WHERE movimiento_id IN (SELECT id FROM movimientos WHERE pago_id=?)', [pago]);
      run('DELETE FROM movimientos WHERE pago_id=?', [pago]);
      return;
    }
    const abono = get('SELECT * FROM abonos_prestamo WHERE movimiento_id=?', [id]);
    if (abono) revertirAbono(abono);
    const prestamos = all('SELECT DISTINCT prestamo_id FROM cuotas WHERE movimiento_id=?', [id]);
    run('DELETE FROM cajas_movs WHERE cuota_id IN (SELECT id FROM cuotas WHERE movimiento_id=?) OR movimiento_id=?', [id, id]);
    run('DELETE FROM movimientos WHERE id=?', [id]);
    for (const { prestamo_id: p } of prestamos) {
      run(`UPDATE autoprestamos SET estado='activo' WHERE id=? AND estado='pagado'`, [p]);
      const a = get('SELECT concepto_id FROM autoprestamos WHERE id=?', [p]);
      if (a?.concepto_id) reactivar(a.concepto_id);
    }
  });
}

export const ejecutadoPorConcepto = (anio, mes) => all(
  `SELECT c.id, c.nombre, c.grupo, c.categoria, SUM(m.monto) AS total FROM movimientos m
     JOIN conceptos c ON c.id = m.concepto_id
    WHERE m.fecha >= ? AND m.fecha < ? GROUP BY c.id ORDER BY c.grupo, c.nombre`, [inicioMes(anio, mes), inicioMesSig(anio, mes)]);

/** Las partes del pago dividido al que pertenece el movimiento ([] si no está dividido), la principal primero. */
export const partesDelPago = (id) => all(
  `SELECT m.id, m.monto, cu.nombre AS cuenta FROM movimientos m LEFT JOIN cuentas cu ON cu.id = m.cuenta_id
    WHERE m.pago_id = (SELECT pago_id FROM movimientos WHERE id = ?) ORDER BY m.id`, [id]);

/** Gasto del mes pagado con autopréstamos: cuenta en el presupuesto, pero no salió de las cuentas (no baja el saldo). */
export const financiadoMes = (anio, mes) => get(
  'SELECT COALESCE(SUM(monto), 0) AS t FROM movimientos WHERE autoprestamo_id IS NOT NULL AND fecha >= ? AND fecha < ?',
  [inicioMes(anio, mes), inicioMesSig(anio, mes)]).t;

// --- Presupuesto ---------------------------------------------------------------------
/**
 * Todos los conceptos de gasto con lo previsto y lo ejecutado del mes. Previsto = ajuste del mes
 * (tabla presupuesto) o, si no hay, el monto base del concepto cuando aplica ese mes. Las cuotas de tarjeta que cubren
 * un concepto cuentan como ejecutado de ese concepto al pagarse (y se restan, en previsto y ejecutado, de «Tarjeta X»). n_mov cuenta
 * los movimientos del mes (sirve para saber si un pago ya se hizo).
 */
export function gastosMes(anio, mes) {
  const ini = inicioMes(anio, mes), sig = inicioMesSig(anio, mes);
  return all(
    `SELECT c.id, c.nombre, c.grupo, c.categoria, c.tipo, c.activo, c.fecha_baja, c.presupuestado, c.monto_estimado,
            c.periodicidad, c.cada_meses, c.quincenal, c.fecha_pago, p.nombre AS responsable, pr.monto AS ajuste,
            (SELECT SUM(v) FROM (
               SELECT q.valor AS v FROM tarjetas t JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id
                 JOIN cuotas_tarjeta q ON q.compra_id = ct.id
                WHERE t.concepto_id = c.id AND q.anio = ? AND q.mes = ?
               UNION ALL
               SELECT q.valor FROM autoprestamos a JOIN cuotas q ON q.prestamo_id = a.id
                WHERE a.concepto_id = c.id AND substr(q.vencimiento, 1, 7) = ?)) AS cuotas_mes,
            (SELECT SUM(q.valor * cc.monto / ct.monto) FROM compras_cubre cc JOIN compras_tarjeta ct ON ct.id = cc.compra_id
               JOIN cuotas_tarjeta q ON q.compra_id = ct.id
              WHERE cc.concepto_id = c.id AND q.anio = ? AND q.mes = ?) AS cubierto_tarjeta,
            (SELECT SUM(q.valor * cc.monto / ct.monto) FROM compras_cubre cc JOIN compras_tarjeta ct ON ct.id = cc.compra_id
               JOIN cuotas_tarjeta q ON q.compra_id = ct.id JOIN movimientos m ON m.id = q.movimiento_id
              WHERE cc.concepto_id = c.id AND m.fecha >= ? AND m.fecha < ?) AS cubierto_pagado,
            (SELECT SUM(q.valor * (SELECT COALESCE(SUM(cc.monto), 0) FROM compras_cubre cc WHERE cc.compra_id = ct.id) / ct.monto)
               FROM tarjetas t JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id JOIN cuotas_tarjeta q ON q.compra_id = ct.id
              WHERE t.concepto_id = c.id AND q.anio = ? AND q.mes = ?) AS cubre_otros_mes,
            (SELECT SUM(q.valor * (SELECT COALESCE(SUM(cc.monto), 0) FROM compras_cubre cc WHERE cc.compra_id = ct.id) / ct.monto)
               FROM tarjetas t JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id JOIN cuotas_tarjeta q ON q.compra_id = ct.id
               JOIN movimientos m ON m.id = q.movimiento_id
              WHERE t.concepto_id = c.id AND m.fecha >= ? AND m.fecha < ?) AS cubre_otros_pagado,
            (SELECT SUM(ac.capital * cc.monto / ct.monto) FROM compras_cubre cc JOIN compras_tarjeta ct ON ct.id = cc.compra_id
               JOIN abonos_tarjeta_compras ac ON ac.compra_id = ct.id JOIN abonos_tarjeta a ON a.id = ac.abono_id
               JOIN movimientos m ON m.id = a.movimiento_id
              WHERE cc.concepto_id = c.id AND m.fecha >= ? AND m.fecha < ?) AS cubierto_abono,
            (SELECT SUM(ac.capital * (SELECT COALESCE(SUM(cc.monto), 0) FROM compras_cubre cc WHERE cc.compra_id = ct.id) / ct.monto)
               FROM tarjetas t JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id
               JOIN abonos_tarjeta_compras ac ON ac.compra_id = ct.id JOIN abonos_tarjeta a ON a.id = ac.abono_id
               JOIN movimientos m ON m.id = a.movimiento_id
              WHERE t.concepto_id = c.id AND m.fecha >= ? AND m.fecha < ?) AS cubre_otros_abono,
            (SELECT SUM(CASE WHEN q.movimiento_id IS NULL THEN q.valor ELSE 0 END) FROM tarjetas t
               JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id JOIN cuotas_tarjeta q ON q.compra_id = ct.id
              WHERE t.concepto_id = c.id AND q.anio = ? AND q.mes = ?) AS cuotas_pend,
            COALESCE(e.total, 0) AS ejecutado, COALESCE(e.n, 0) AS n_mov
       FROM conceptos c
       LEFT JOIN personas p ON p.id = c.responsable_id
       LEFT JOIN (SELECT concepto_id, SUM(monto) AS total, COUNT(*) AS n FROM movimientos
                   WHERE fecha >= ? AND fecha < ? GROUP BY concepto_id) e ON e.concepto_id = c.id
       LEFT JOIN presupuesto pr ON pr.concepto_id = c.id AND pr.anio = ? AND pr.mes = ?
      WHERE c.tipo IN ('gasto_fijo', 'gasto_variable')
      ORDER BY c.grupo, c.nombre`,
    [anio, mes, claveMes(anio, mes), anio, mes, ini, sig, anio, mes, ini, sig, ini, sig, ini, sig, anio, mes, ini, sig, anio, mes],
  ).map((f) => ({
    ...f, cubierto: f.cubierto_tarjeta || 0, previsto: montoPrevisto(f, anio, mes),
    // lo que cubren cuotas de tarjeta ya pagadas se ejecuta en el concepto cubierto y se descuenta de «Tarjeta X» (el dinero cuenta una vez)
    ejecutado: Math.round((f.ejecutado + (f.cubierto_pagado || 0) + (f.cubierto_abono || 0)
      - (f.cubre_otros_pagado || 0) - (f.cubre_otros_abono || 0)) * 100) / 100,
  }));
}

/**
 * Igual que gastosMes pero para conceptos de ingreso y descuento; lo ejecutado sale de las líneas
 * de ingresos del mes (tabla ingresos), no de los movimientos.
 */
export function ingresosPresupuestoMes(anio, mes) {
  return all(
    `SELECT c.id, c.nombre, c.grupo, c.categoria, c.tipo, c.activo, c.fecha_baja, c.presupuestado, c.monto_estimado,
            c.periodicidad, c.cada_meses, c.quincenal, c.fecha_pago, pr.monto AS ajuste,
            COALESCE(e.total, 0) AS ejecutado, COALESCE(e.n, 0) AS n_mov
       FROM conceptos c
       LEFT JOIN (SELECT concepto_id, SUM(monto) AS total, COUNT(*) AS n FROM ingresos
                   WHERE anio = ? AND mes = ? GROUP BY concepto_id) e ON e.concepto_id = c.id
       LEFT JOIN presupuesto pr ON pr.concepto_id = c.id AND pr.anio = ? AND pr.mes = ?
      WHERE c.tipo IN ('ingreso', 'descuento')
      ORDER BY c.tipo, c.nombre`,
    [anio, mes, anio, mes],
  ).map((f) => ({ ...f, previsto: montoPrevisto(f, anio, mes) }));
}
// Filas con algo que mostrar: previsto, gastado o un ajuste que siga vigente (un concepto de baja ignora sus ajustes).
const conAlgo = (anio, mes) => (f) => f.previsto || f.ejecutado || f.cubierto || (f.ajuste !== null && activoEnMes(f, anio, mes));
export const presupuestoIngresosMes = (anio, mes) => ingresosPresupuestoMes(anio, mes).filter(conAlgo(anio, mes));

/** Filas con algo que mostrar en el presupuesto del mes: previsto, ajustado o ejecutado. */
export const presupuestoMes = (anio, mes) => gastosMes(anio, mes).filter(conAlgo(anio, mes));

export function resumenPresupuesto(anio, mes) {
  const filas = presupuestoMes(anio, mes).filter((f) => f.categoria !== 'Ahorro');
  return { previsto: filas.reduce((s, f) => s + f.previsto, 0), ejecutado: filas.reduce((s, f) => s + f.ejecutado, 0) };
}

/** Ajusta el monto de un concepto en un mes concreto; null borra el ajuste y vuelve al monto base. */
export const guardarAjuste = (anio, mes, conceptoId, monto) => (monto === null
  ? run('DELETE FROM presupuesto WHERE anio=? AND mes=? AND concepto_id=?', [anio, mes, conceptoId])
  : run(`INSERT INTO presupuesto (anio, mes, concepto_id, monto) VALUES (?,?,?,?)
         ON CONFLICT(anio, mes, concepto_id) DO UPDATE SET monto = excluded.monto`, [anio, mes, conceptoId, monto]));

/** Copia los ajustes del mes anterior a los conceptos que aún no tienen ajuste en este mes. */
export function copiarAjustes(anio, mes) {
  const ant = mesAnterior(anio, mes);
  run(`INSERT OR IGNORE INTO presupuesto (anio, mes, concepto_id, monto)
       SELECT ?, ?, concepto_id, monto FROM presupuesto WHERE anio = ? AND mes = ?`, [anio, mes, ant.anio, ant.mes]);
  return get('SELECT changes() AS n').n;
}

// --- Presupuesto anual sugerido ------------------------------------------------------
/**
 * Datos para planear un año: cada concepto de gasto con su sugerencia (a partir de los `nMeses` meses completos
 * anteriores a `hoy`) y el estado de cada mes del año, más los ingresos netos por mes. Solo lee.
 */
export function datosPlanAnual(anio, nMeses = 6, hoy = hoyISO()) {
  const actual = hoy.slice(0, 7);
  const primero = get('SELECT MIN(substr(fecha, 1, 7)) AS k FROM movimientos').k;
  const ventana = [];
  let p = { anio: Number(hoy.slice(0, 4)), mes: Number(hoy.slice(5, 7)) };
  for (let i = 0; i < nMeses; i++) {
    p = mesAnterior(p.anio, p.mes);
    if (primero && claveMes(p.anio, p.mes) >= primero) ventana.unshift(p);
  }
  const porId = (lista) => new Map(lista.map((f) => [f.id, f]));
  const historia = ventana.map((v) => ({ clave: claveMes(v.anio, v.mes), filas: porId(gastosMes(v.anio, v.mes)) }));
  const delAnio = Array.from({ length: 12 }, (_, i) => porId(gastosMes(anio, i + 1)));
  const fijos = new Set(all('SELECT concepto_id AS id FROM tarjetas UNION SELECT concepto_id FROM autoprestamos').map((f) => f.id));
  const ultimos = new Map(all(
    `SELECT concepto_id, substr(fecha, 1, 7) AS clave, SUM(monto) AS monto FROM movimientos
      WHERE fecha <= ? GROUP BY concepto_id, clave HAVING SUM(monto) > 0 ORDER BY clave`, [hoy],
  ).map((f) => [f.concepto_id, f]));

  const filas = [];
  for (const c of delAnio[0].values()) {
    const meses = delAnio.map((mapa, i) => {
      const f = mapa.get(c.id);
      return {
        mes: i + 1, pasado: claveMes(anio, i + 1) < actual, activo: activoEnMes(f, anio, i + 1),
        ajuste: f.ajuste, previsto: f.previsto, ejecutado: f.ejecutado,
      };
    });
    const hist = historia.map((h) => ({ clave: h.clave, ejecutado: h.filas.get(c.id).ejecutado, previsto: h.filas.get(c.id).previsto }));
    const fija = fijos.has(c.id);
    const sug = fija
      ? { tipo: 'fijo', monto: 0, confianza: 'alta', motivo: 'Cuotas ya registradas que vencen cada mes.', aviso: '' }
      : sugerir(c, hist, ultimos.get(c.id) ?? null);
    const sugerido = fija ? meses.map((m) => m.previsto) : sugeridoAnual(c, sug, anio);
    // no se listan los dados de baja ni los que no tienen nada que presupuestar
    const algo = meses.some((m, i) => m.activo && (sugerido[i] || m.previsto || m.ajuste !== null));
    if (algo) filas.push({ id: c.id, anio, nombre: c.nombre, grupo: c.grupo ?? '', categoria: c.categoria, fija, sugerencia: sug, sugerido, meses, historia: hist });
  }
  filas.sort((a, b) => (a.grupo === '') - (b.grupo === '') || a.grupo.localeCompare(b.grupo) || a.nombre.localeCompare(b.nombre));

  // Ingresos netos: los presupuestados del mes; si no hay, el promedio de lo recibido en los meses analizados.
  const { neto } = mapasHistoricos();
  const recibidos = historia.map((h) => neto[h.clave]).filter((v) => v !== undefined);
  const promedio = recibidos.length ? Math.round(recibidos.reduce((s, v) => s + v, 0) / recibidos.length) : 0;
  const ingresos = Array.from({ length: 12 }, (_, i) => {
    const lineas = ingresosPresupuestoMes(anio, i + 1);
    const pasado = claveMes(anio, i + 1) < actual;
    if (pasado) return { valor: neto[claveMes(anio, i + 1)] ?? 0, estimado: false };
    return lineas.some((f) => f.previsto)
      ? { valor: lineas.reduce((t, f) => t + (f.tipo === 'descuento' ? -f.previsto : f.previsto), 0), estimado: false }
      : { valor: promedio, estimado: true };
  });
  return { anio, filas, ingresos, historia: historia.map((h) => h.clave) };
}

/** Guarda el plan como ajustes de cada mes (no toca el monto base de los conceptos). Todo o nada. */
export const guardarPlanAnual = (cambios) => transaction(() => {
  for (const c of cambios) guardarAjuste(c.anio, c.mes, c.concepto_id, c.monto);
  return cambios.length;
});

/**
 * Proyección de saldo para n meses desde (anio, mes). Gastos y ahorro: lo presupuestado de cada mes
 * (en el mes inicial, o si el mes ya tiene registros, lo mayor entre presupuestado y ejecutado por concepto).
 * Ingresos (neto de descuentos): los presupuestados si el mes tiene alguno; si no, los registrados
 * o, sin registros, el neto del último mes que sí tenga. `origen`: presupuesto | real | repetido.
 */
export function proyeccion(anio, mes, n = 6) {
  const { neto } = mapasHistoricos();
  let ultimo = 0, a = anio, m = mes;
  const previas = Object.keys(neto).filter((k) => k <= claveMes(anio, mes)).sort();
  if (previas.length) ultimo = neto[previas.at(-1)];
  const meses = [];
  for (let i = 0; i < n; i++) {
    const k = claveMes(a, m);
    const real = neto[k] !== undefined;
    if (real) ultimo = neto[k];
    const valor = (f) => (i === 0 || f.n_mov ? Math.max(f.previsto, f.ejecutado) : f.previsto);
    let gastos = 0, ahorro = 0;
    for (const f of gastosMes(a, m)) {
      if (f.categoria === 'Ahorro') ahorro += valor(f); else gastos += valor(f);
    }
    const lineas = ingresosPresupuestoMes(a, m);
    const hayPresupuesto = lineas.some((f) => f.previsto);
    const ingresos = hayPresupuesto ? lineas.reduce((t, f) => t + (f.tipo === 'descuento' ? -valor(f) : valor(f)), 0) : ultimo;
    gastos = Math.max(0, gastos - financiadoMes(a, m)); // lo pagado con autopréstamo no sale de las cuentas
    meses.push({ anio: a, mes: m, ingresos, origen: hayPresupuesto ? 'presupuesto' : real ? 'real' : 'repetido', gastos, ahorro });
    ({ anio: a, mes: m } = m === 12 ? { anio: a + 1, mes: 1 } : { anio: a, mes: m + 1 });
  }
  return proyectarMeses(saldoAnteriorInfo(anio, mes).valor, meses);
}

// --- Cuentas bancarias -----------------------------------------------------------------
export const cuentas = (soloActivas = true) =>
  all(`SELECT c.*, p.nombre AS persona FROM cuentas c LEFT JOIN personas p ON p.id = c.persona_id
       ${soloActivas ? 'WHERE c.activo = 1' : ''} ORDER BY c.nombre`);

export function guardarCuenta(c) {
  const v = [c.nombre.trim(), c.persona_id || null, Number(c.saldo_inicial) || 0, c.activo === false ? 0 : 1];
  if (c.id) {
    run('UPDATE cuentas SET nombre=?, persona_id=?, saldo_inicial=?, activo=? WHERE id=?', [...v, c.id]);
    return c.id;
  }
  return run('INSERT INTO cuentas (nombre, persona_id, saldo_inicial, activo) VALUES (?,?,?,?)', v);
}

/** Saldo real del banco al cierre de un mes; null borra la anotación. */
export const guardarSaldoReal = (cuentaId, anio, mes, saldo) => (saldo === null
  ? run('DELETE FROM cuentas_saldos WHERE cuenta_id=? AND anio=? AND mes=?', [cuentaId, anio, mes])
  : run(`INSERT INTO cuentas_saldos (cuenta_id, anio, mes, saldo) VALUES (?,?,?,?)
         ON CONFLICT(cuenta_id, anio, mes) DO UPDATE SET saldo = excluded.saldo`, [cuentaId, anio, mes, saldo]));

/** Asigna a la cuenta los ingresos y movimientos de su persona que aún no tienen cuenta. */
export function asignarCuentaPorPersona(cuentaId) {
  const c = get('SELECT persona_id FROM cuentas WHERE id=?', [cuentaId]);
  if (!c?.persona_id) throw new Error('La cuenta no tiene una persona asociada.');
  return transaction(() => {
    run('UPDATE ingresos SET cuenta_id=? WHERE cuenta_id IS NULL AND persona_id=?', [cuentaId, c.persona_id]);
    const ing = get('SELECT changes() AS n').n;
    run('UPDATE movimientos SET cuenta_id=? WHERE cuenta_id IS NULL AND persona_id=? AND autoprestamo_id IS NULL', [cuentaId, c.persona_id]);
    return ing + get('SELECT changes() AS n').n;
  });
}

/**
 * Saldo de cada cuenta al cierre de (anio, mes): saldo inicial + ingresos netos − movimientos,
 * acumulados hasta ese mes, junto al saldo real anotado y la diferencia. `sinCuenta` agrupa lo que
 * todavía no tiene cuenta, para que el total siga cuadrando con ingresos − gastos.
 */
export function saldosCuentas(anio, mes) {
  const k = anio * 100 + mes, ini = inicioMes(anio, mes), sig = inicioMesSig(anio, mes);
  // Por cuenta: lo acumulado antes del mes (arrastre) y lo del mes.
  const ing = new Map(all(`SELECT cuenta_id, SUM(CASE WHEN anio * 100 + mes < ? THEN (CASE WHEN clase = 'descuento' THEN -monto ELSE monto END) ELSE 0 END) AS antes,
                                  SUM(CASE WHEN anio * 100 + mes = ? THEN (CASE WHEN clase = 'descuento' THEN -monto ELSE monto END) ELSE 0 END) AS mes
                             FROM ingresos WHERE anio * 100 + mes <= ? GROUP BY cuenta_id`, [k, k, k]).map((r) => [r.cuenta_id, r]));
  const gas = new Map(all(`SELECT cuenta_id, SUM(CASE WHEN fecha < ? THEN monto ELSE 0 END) AS antes, SUM(CASE WHEN fecha >= ? THEN monto ELSE 0 END) AS mes
                             FROM movimientos WHERE fecha < ? AND autoprestamo_id IS NULL GROUP BY cuenta_id`, [ini, ini, sig]).map((r) => [r.cuenta_id, r]));
  const reales = new Map(all('SELECT cuenta_id, saldo FROM cuentas_saldos WHERE anio=? AND mes=?', [anio, mes]).map((r) => [r.cuenta_id, r.saldo]));
  const filas = cuentas(false).filter((c) => c.activo || ing.has(c.id) || gas.has(c.id)).map((c) => {
    const i = ing.get(c.id), g = gas.get(c.id);
    const inicio = c.saldo_inicial + (i?.antes ?? 0) - (g?.antes ?? 0);   // cierre del mes anterior
    const ingresos = i?.mes ?? 0, gastos = g?.mes ?? 0;
    const calculado = inicio + ingresos - gastos;
    const real = reales.get(c.id) ?? null;
    return { ...c, inicio, ingresos, gastos, calculado, real, diferencia: real === null ? null : real - calculado };
  });
  const si = ing.get(null), sg = gas.get(null);
  const sinCuenta = { inicio: (si?.antes ?? 0) - (sg?.antes ?? 0), ingresos: si?.mes ?? 0, gastos: sg?.mes ?? 0 };
  const total = filas.reduce((t, f) => t + f.calculado, 0) + sinCuenta.inicio + sinCuenta.ingresos - sinCuenta.gastos;
  return { cuentas: filas, sinCuenta, total };
}

// --- Tarjetas de crédito -----------------------------------------------------------------
/** Crea la tarjeta y su concepto de gasto «Tarjeta X» (grupo Deudas), que recibe los pagos. */
export const COLORES_TARJETA = ['verde', 'morado', 'azul', 'coral', 'rosa', 'gris', 'ambar'];   // también los de las cajas de ahorro
/** Valida y normaliza los datos opcionales que se dibujan en la tarjeta: últimos 4 dígitos, cupo y color. */
function datosTarjeta({ ultimos4, cupo, color, fecha_corte }) {
  const d = String(ultimos4 ?? '').trim();
  if (d && !/^\d{4}$/.test(d)) throw new Error('Los últimos dígitos deben ser exactamente 4 números.');
  const c = cupo === '' || cupo === null || cupo === undefined ? null : Number(cupo);
  if (c !== null && !(Number.isFinite(c) && c >= 0)) throw new Error('El cupo debe ser un número de 0 o más.');
  if (color && !COLORES_TARJETA.includes(color)) throw new Error('Color de tarjeta no válido.');
  if (fecha_corte && !/^\d{4}-\d{2}-\d{2}$/.test(fecha_corte)) throw new Error('La fecha de corte no es válida.');
  return [d || null, c || null, color || null, fecha_corte || null];
}

export function crearTarjeta({ nombre, cuenta_id, fecha_pago, ultimos4, cupo, color, fecha_corte }) {
  const n = nombre.trim();
  const extra = datosTarjeta({ ultimos4, cupo, color, fecha_corte });
  return transaction(() => {
    const concepto = guardarConcepto({ tipo: 'gasto_fijo', nombre: `Tarjeta ${n}`, grupo: 'Deudas', presupuestado: true, fecha_pago: fecha_pago || null, periodicidad: 'mensual' });
    return run('INSERT INTO tarjetas (nombre, concepto_id, cuenta_id, ultimos4, cupo, color, fecha_corte) VALUES (?,?,?,?,?,?,?)', [n, concepto, cuenta_id || null, ...extra]);
  });
}
/** Cambia nombre, cuenta de pago sugerida y fecha de pago; el concepto «Tarjeta X» se renombra con ella. */
export function actualizarTarjeta({ id, nombre, cuenta_id, fecha_pago, ultimos4, cupo, color, fecha_corte }) {
  const t = get('SELECT * FROM tarjetas WHERE id=?', [id]);
  if (!t) throw new Error('Tarjeta no encontrada.');
  const n = nombre.trim();
  const extra = datosTarjeta({ ultimos4, cupo, color, fecha_corte });
  transaction(() => {
    run('UPDATE tarjetas SET nombre=?, cuenta_id=?, ultimos4=?, cupo=?, color=?, fecha_corte=? WHERE id=?', [n, cuenta_id || null, ...extra, id]);
    const fecha = fecha_pago || null;
    run('UPDATE conceptos SET nombre=?, fecha_pago=?, dia_pago=? WHERE id=?',
      [`Tarjeta ${n}`, fecha, fecha ? Number(fecha.slice(8, 10)) : null, t.concepto_id]);
  });
}

export const tarjetas = () => all(
  `SELECT t.*, (SELECT fecha_pago FROM conceptos WHERE id = t.concepto_id) AS fecha_pago,
          (SELECT nombre FROM cuentas WHERE id = t.cuenta_id) AS cuenta,
          COALESCE(SUM(CASE WHEN q.id IS NOT NULL AND q.movimiento_id IS NULL THEN q.valor END), 0) AS pendiente
     FROM tarjetas t LEFT JOIN compras_tarjeta ct ON ct.tarjeta_id = t.id LEFT JOIN cuotas_tarjeta q ON q.compra_id = ct.id
    WHERE t.activo = 1 GROUP BY t.id ORDER BY t.nombre`);

/** Tarjeta activa cuyo concepto «Tarjeta X» es este (null si el concepto no es de una tarjeta). */
export const tarjetaDeConcepto = (conceptoId) => get('SELECT * FROM tarjetas WHERE concepto_id = ? AND activo = 1', [conceptoId]) ?? null;

/** Cuotas aún sin pagar de una tarjeta, de la más antigua a la más reciente. */
export const cuotasPendientes = (tarjetaId) => all(
  `SELECT q.*, ct.descripcion, ct.fecha AS fecha_compra, ct.num_cuotas FROM cuotas_tarjeta q
     JOIN compras_tarjeta ct ON ct.id = q.compra_id
    WHERE ct.tarjeta_id = ? AND q.movimiento_id IS NULL ORDER BY q.anio, q.mes, ct.fecha, ct.id, q.numero`, [tarjetaId]);

export const cuotasPagadas = (tarjetaId, limite = 50) => all(
  `SELECT q.*, ct.descripcion, ct.num_cuotas, m.fecha AS fecha_pago FROM cuotas_tarjeta q
     JOIN compras_tarjeta ct ON ct.id = q.compra_id JOIN movimientos m ON m.id = q.movimiento_id
    WHERE ct.tarjeta_id = ? ORDER BY m.fecha DESC, q.id DESC LIMIT ?`, [tarjetaId, limite]);

/**
 * Compras de una tarjeta. `orden`: 'registro' (la última anotada primero, por defecto; editar no la mueve)
 * o 'fecha' (la de fecha de compra más reciente primero).
 */
export function comprasTarjeta(tarjetaId, orden = 'registro') {
  const compras = all(
  `SELECT ct.*, COUNT(q.id) AS n, COALESCE(SUM(q.movimiento_id IS NOT NULL), 0) AS pagadas, SUM(q.valor) AS total,
          (SELECT COALESCE(SUM(capital), 0) FROM abonos_tarjeta_compras WHERE compra_id = ct.id) AS abonado,
          EXISTS (SELECT 1 FROM abonos_tarjeta_compras WHERE compra_id = ct.id) AS con_abonos,
          COALESCE(SUM(CASE WHEN q.movimiento_id IS NOT NULL THEN q.capital END), 0) AS capital_pagado,
          MIN(CASE WHEN q.movimiento_id IS NULL THEN q.anio * 100 + q.mes END) AS proxima, MAX(q.anio * 100 + q.mes) AS ultima
     FROM compras_tarjeta ct LEFT JOIN cuotas_tarjeta q ON q.compra_id = ct.id
    WHERE ct.tarjeta_id = ? GROUP BY ct.id ORDER BY ${orden === 'fecha' ? 'ct.fecha DESC, ' : ''}ct.id DESC`, [tarjetaId]);
  const cubre = all(`SELECT cc.compra_id, cc.concepto_id, cc.monto, co.nombre FROM compras_cubre cc JOIN conceptos co ON co.id = cc.concepto_id
                      WHERE cc.compra_id IN (SELECT id FROM compras_tarjeta WHERE tarjeta_id = ?) ORDER BY co.nombre`, [tarjetaId]);
  return compras.map((c) => ({ ...c, cubre: cubre.filter((x) => x.compra_id === c.id) }));
}

/**
 * Las hojas «Compras» y «Cuotas» para exportar a Excel (formato de `excel.crearXLSX`), de una tarjeta o de todas las activas.
 * Solo lo que tiene saldo pendiente: las compras con cuotas por pagar y, de ellas, esas cuotas.
 * `orden` es el de la lista «Compras»; con varias tarjetas se aplica sobre todas juntas.
 */
export function hojasCompras({ tarjetaId = null, orden = 'registro' } = {}) {
  const compras = tarjetas().filter((t) => tarjetaId === null || t.id === tarjetaId)
    .flatMap((t) => comprasTarjeta(t.id).filter((c) => c.pagadas < c.n).map((c) => ({ ...c, tarjeta: t.nombre })))
    .sort((a, b) => (orden === 'fecha' ? b.fecha.localeCompare(a.fecha) : 0) || b.id - a.id);
  const cuotas = compras.flatMap((c) => all(
    'SELECT * FROM cuotas_tarjeta WHERE compra_id = ? AND movimiento_id IS NULL ORDER BY numero', [c.id]).map((q) => ({ ...q, compra: c })));
  const pendiente = new Map();
  for (const q of cuotas) pendiente.set(q.compra_id, (pendiente.get(q.compra_id) ?? 0) + q.valor);
  const col = (titulo, tipo, ancho) => ({ titulo, tipo, ancho });
  return [
    {
      nombre: 'Compras',
      columnas: [col('Tarjeta', 'texto', 22), col('Fecha de compra', 'fecha', 17), col('Descripción', 'texto', 32), col('Valor', 'dinero', 15),
        col('Interés mensual', 'porcentaje', 16), col('Cuotas', 'numero', 9), col('Cuotas pagadas', 'numero', 16), col('Saldo pendiente', 'dinero', 17),
        col('Conceptos que cubre', 'texto', 30)],
      filas: compras.map((c) => [c.tarjeta, c.fecha, c.descripcion, c.monto, c.tasa_mensual, c.n, c.pagadas, pendiente.get(c.id) ?? 0,
        c.cubre.map((x) => x.nombre).join(', ')]),
    },
    {
      nombre: 'Cuotas',
      columnas: [col('Tarjeta', 'texto', 22), col('Compra', 'texto', 32), col('Fecha de compra', 'fecha', 17), col('Cuota', 'numero', 8),
        col('Mes de cobro', 'mes', 15), col('Capital', 'dinero', 15), col('Interés', 'dinero', 12), col('Valor', 'dinero', 15)],
      filas: cuotas.map((q) => [q.compra.tarjeta, q.compra.descripcion, q.compra.fecha, q.numero, inicioMes(q.anio, q.mes), q.capital, q.interes, q.valor]),
    },
  ];
}

/**
 * Conceptos de gasto que una compra con tarjeta puede «cubrir»: no los quincenales (no se sabría cuál de sus dos
 * pagos cubre) ni los de tarjetas o autopréstamos (ya son deuda con cuotas propias).
 */
export const conceptosCubribles = () => conceptos({ soloActivos: true }).filter((c) => c.tipo.startsWith('gasto') && !c.quincenal
  && !get('SELECT 1 AS x FROM tarjetas WHERE concepto_id=? UNION SELECT 1 FROM autoprestamos WHERE concepto_id=?', [c.id, c.id]));

/**
 * Valida y normaliza los conceptos que cubre una compra: [{concepto_id, monto}]. Cada concepto debe poder cubrirse
 * (o ya estar cubierto por esta compra, para no perder el vínculo si luego se inactivó), sin repetirse, con monto > 0,
 * y la suma no puede pasar del valor de la compra.
 */
function validarCubre(cubre, montoCompra, yaCubiertos = []) {
  const lista = (cubre ?? []).map((x) => ({ concepto_id: Number(x.concepto_id), monto: Number(x.monto) }));
  const permitidos = new Set([...conceptosCubribles().map((c) => c.id), ...yaCubiertos]);
  if (new Set(lista.map((x) => x.concepto_id)).size !== lista.length) throw new Error('Un concepto no puede aparecer dos veces en la misma compra.');
  for (const x of lista) {
    if (!permitidos.has(x.concepto_id)) throw new Error('Ese concepto no se puede cubrir con una compra de tarjeta (debe ser un gasto activo, no quincenal ni de tarjeta o préstamo).');
    if (!(x.monto > 0)) throw new Error('Indica el monto de la compra que cubre cada concepto (mayor que cero).');
  }
  const suma = lista.reduce((t, x) => t + x.monto, 0);
  if (suma > montoCompra + 0.005) throw new Error(`Los montos asignados (${Math.round(suma).toLocaleString('es-CO')}) superan el valor de la compra (${Math.round(montoCompra).toLocaleString('es-CO')}).`);
  return lista;
}
const guardarCubre = (compraId, lista) => {
  run('DELETE FROM compras_cubre WHERE compra_id=?', [compraId]);
  for (const x of lista) run('INSERT INTO compras_cubre (compra_id, concepto_id, monto) VALUES (?,?,?)', [compraId, x.concepto_id, x.monto]);
};

/**
 * Cruza VARIAS compras con UN concepto de una sola vez: items = [{compra_id, monto}] (monto de cada compra que le
 * corresponde al concepto). Si una compra ya lo cubría, su monto se reemplaza; los demás conceptos que cubra no se
 * tocan. Todo o nada: si una compra no es válida (suma pasa de su valor, concepto no cubrible) no se guarda ninguna.
 */
export function cruzarCompras({ concepto_id, items }) {
  if (!items?.length) throw new Error('Elige al menos una compra.');
  return transaction(() => {
    for (const { compra_id, monto } of items) {
      const compra = get('SELECT id, monto FROM compras_tarjeta WHERE id=?', [compra_id]);
      if (!compra) throw new Error('Compra no encontrada.');
      const actuales = all('SELECT concepto_id, monto FROM compras_cubre WHERE compra_id=?', [compra_id]);
      const resto = actuales.filter((x) => x.concepto_id !== Number(concepto_id));
      const lista = validarCubre([...resto, { concepto_id, monto }], compra.monto, actuales.map((x) => x.concepto_id));
      guardarCubre(compra_id, lista);
    }
    return items.length;
  });
}

/** Registra una compra y genera sus cuotas; `primera` (AAAA-MM-DD) fija el mes de la primera cuota. */
export function guardarCompra({ tarjeta_id, fecha, descripcion, monto, num_cuotas, tasa_mensual = 0, primera, cubre = [] }) {
  if (!(monto > 0)) throw new Error('El monto debe ser mayor que cero.');
  const n = Math.round(num_cuotas);
  if (!(n >= 1 && n <= 120)) throw new Error('Las cuotas deben ser entre 1 y 120.');
  if (!(tasa_mensual >= 0 && tasa_mensual < 1)) throw new Error('El interés mensual no es válido.');
  // sin `primera`: según el corte de la tarjeta (si lo tiene) o, si no, el mes de la compra
  const t = get('SELECT t.fecha_corte, c.fecha_pago FROM tarjetas t LEFT JOIN conceptos c ON c.id = t.concepto_id WHERE t.id=?', [tarjeta_id]);
  const [a, m] = (primera || primeraCuotaPorCorte(fecha, t?.fecha_corte, t?.fecha_pago) || fecha).split('-').map(Number);
  const lista = validarCubre(cubre, monto);
  return transaction(() => {
    const id = run('INSERT INTO compras_tarjeta (tarjeta_id, fecha, descripcion, monto, num_cuotas, tasa_mensual) VALUES (?,?,?,?,?,?)',
      [tarjeta_id, fecha, descripcion.trim(), monto, n, tasa_mensual]);
    guardarCubre(id, lista);
    for (const q of calendarioCuotas({ monto, cuotas: n, tasaMensual: tasa_mensual, anio: a, mes: m })) {
      run('INSERT INTO cuotas_tarjeta (compra_id, numero, anio, mes, capital, interes, valor) VALUES (?,?,?,?,?,?,?)',
        [id, q.numero, q.anio, q.mes, q.capital, q.interes, q.valor]);
    }
    return id;
  });
}

/**
 * Edita una compra y recalcula sus cuotas. Sin cuotas pagadas se rehace todo el calendario; con pagos, lo pagado
 * no se toca y solo se recalculan las pendientes: capital que falta = monto − capital ya pagado, repartido en
 * (cuotas − pagadas) cuotas mes a mes desde la primera pendiente, con la tasa nueva hacia adelante. Las cuotas
 * pendientes se actualizan en su sitio (conservan su id) y se agregan o quitan al final si cambia el número.
 */
export function actualizarCompra({ id, fecha, descripcion, monto, num_cuotas, tasa_mensual = 0, primera, cubre }) {
  if (!(monto > 0)) throw new Error('El monto debe ser mayor que cero.');
  const n = Math.round(num_cuotas);
  if (!(n >= 1 && n <= 120)) throw new Error('Las cuotas deben ser entre 1 y 120.');
  if (!(tasa_mensual >= 0 && tasa_mensual < 1)) throw new Error('El interés mensual no es válido.');
  if (!get('SELECT id FROM compras_tarjeta WHERE id=?', [id])) throw new Error('Compra no encontrada.');
  // `cubre` ausente = no cambia los vínculos; presente = los reemplaza (los conceptos ya vinculados se conservan aunque se inactiven)
  const lista = cubre === undefined ? null : validarCubre(cubre, monto, all('SELECT concepto_id FROM compras_cubre WHERE compra_id=?', [id]).map((x) => x.concepto_id));
  if (lista === null) {
    const asignado = get('SELECT COALESCE(SUM(monto), 0) AS t FROM compras_cubre WHERE compra_id=?', [id]).t;
    if (asignado > monto + 0.005) throw new Error('El valor de la compra no puede ser menor que lo asignado a los conceptos que cubre.');
  }
  const cuotas = all('SELECT * FROM cuotas_tarjeta WHERE compra_id=? ORDER BY anio, mes, numero', [id]);
  const pagadas = cuotas.filter((q) => q.movimiento_id !== null);
  const pend = cuotas.filter((q) => q.movimiento_id === null);

  let base = monto, cuantas = n, anio, mes;
  const abonado = get('SELECT COALESCE(SUM(capital), 0) AS t FROM abonos_tarjeta_compras WHERE compra_id=?', [id]).t;
  const conAbonos = !!get('SELECT 1 AS x FROM abonos_tarjeta_compras WHERE compra_id=?', [id]);
  if (conAbonos && !cuotas.length) throw new Error('La compra quedó saldada con un abono; para cambiarla, deshaz primero el abono.');
  if (pagadas.length || conAbonos) {
    const capitalPagado = pagadas.reduce((t, q) => t + q.capital, 0) + abonado;
    base = monto - capitalPagado;
    if (!(base > 0)) throw new Error(`El monto debe ser mayor que el capital ya pagado (${Math.round(capitalPagado).toLocaleString('es-CO')}).`);
    cuantas = n - pagadas.length;
    if (cuantas < 1) throw new Error(`Las cuotas deben ser más que las ya pagadas (${pagadas.length}).`);
    const ref = pend[0] ?? pagadas.at(-1);
    ({ anio, mes } = pend[0] ? ref : (ref.mes === 12 ? { anio: ref.anio + 1, mes: 1 } : { anio: ref.anio, mes: ref.mes + 1 }));
  } else {
    [anio, mes] = (primera || fecha).split('-').map(Number);
  }
  const nuevas = calendarioCuotas({ monto: base, cuotas: cuantas, tasaMensual: tasa_mensual, anio, mes });
  saltarMeses(nuevas, pagadas, anio, mes);

  transaction(() => {
    run('UPDATE compras_tarjeta SET fecha=?, descripcion=?, monto=?, num_cuotas=?, tasa_mensual=? WHERE id=?', [fecha, descripcion.trim(), monto, n, tasa_mensual, id]);
    if (lista) guardarCubre(id, lista);
    reemplazarPendientes(id, pend, nuevas);
    renumerar(id);
  });
}

/** Reparte los meses de `nuevas` desde (anio, mes), saltando los de cuotas ya pagadas (no se repite mes en la compra). */
function saltarMeses(nuevas, pagadas, anio, mes) {
  const ocupados = new Set(pagadas.map((q) => claveMes(q.anio, q.mes)));
  const sig = (a, m) => (m === 12 ? [a + 1, 1] : [a, m + 1]);
  let a = anio, m = mes;
  for (const q of nuevas) {
    while (ocupados.has(claveMes(a, m))) [a, m] = sig(a, m);
    q.anio = a; q.mes = m;
    [a, m] = sig(a, m);
  }
}

/** Las cuotas pendientes se actualizan en su sitio (conservan su id); sobran o faltan al final. */
function reemplazarPendientes(compraId, pend, nuevas) {
  nuevas.forEach((q, i) => {
    if (pend[i]) run('UPDATE cuotas_tarjeta SET anio=?, mes=?, capital=?, interes=?, valor=? WHERE id=?', [q.anio, q.mes, q.capital, q.interes, q.valor, pend[i].id]);
    else run('INSERT INTO cuotas_tarjeta (compra_id, numero, anio, mes, capital, interes, valor) VALUES (?,?,?,?,?,?,?)', [compraId, 0, q.anio, q.mes, q.capital, q.interes, q.valor]);
  });
  pend.slice(nuevas.length).forEach((q) => run('DELETE FROM cuotas_tarjeta WHERE id=?', [q.id]));
}

/** Los números de cuota siguen el orden cronológico. */
function renumerar(compraId) {
  all('SELECT id FROM cuotas_tarjeta WHERE compra_id=? ORDER BY anio, mes, numero, id', [compraId])
    .forEach((q, i) => run('UPDATE cuotas_tarjeta SET numero=? WHERE id=?', [i + 1, q.id]));
}

export function eliminarCompra(id) {
  if (get('SELECT 1 AS x FROM abonos_tarjeta_compras WHERE compra_id=?', [id])) throw new Error('La compra tiene abonos o ajustes; deshazlos antes de quitarla.');
  if (get('SELECT COUNT(*) AS n FROM cuotas_tarjeta WHERE compra_id=? AND movimiento_id IS NOT NULL', [id]).n) {
    throw new Error('La compra ya tiene cuotas pagadas; no se puede quitar.');
  }
  run('DELETE FROM compras_tarjeta WHERE id=?', [id]);
}

/**
 * Paga las cuotas elegidas con UN movimiento por la suma (así entra a los registros del mes y a la cuenta).
 * Si luego se borra ese movimiento, las cuotas vuelven a quedar pendientes.
 * Con `otras` ([{cuenta_id, monto}]) el pago sale de varias cuentas: un movimiento por cuenta, unidos por `pago_id`;
 * `cuenta_id` pone el resto y las cuotas apuntan a su movimiento.
 */
export function pagarCuotas({ ids, fecha, concepto_id, cuenta_id, persona_id, nota, otras = [] }) {
  if (!ids.length) throw new Error('Selecciona al menos una cuota.');
  return transaction(() => {
    const marcas = ids.map(() => '?').join(',');
    const filas = all(`SELECT id, valor FROM cuotas_tarjeta WHERE id IN (${marcas}) AND movimiento_id IS NULL`, ids);
    if (filas.length !== ids.length) throw new Error('Alguna de las cuotas ya fue pagada. Recarga la vista.');
    const total = filas.reduce((s, f) => s + f.valor, 0);
    const movimiento = registrarPago({ total, fecha, concepto_id, cuenta_id, persona_id, nota, otras });
    run(`UPDATE cuotas_tarjeta SET movimiento_id=? WHERE id IN (${marcas})`, [movimiento, ...ids]);
    return { movimiento, total };
  });
}

/** El movimiento de un pago o, si sale de varias cuentas, uno por cuenta con el mismo `pago_id`. Devuelve el principal. */
function registrarPago({ total, fecha, concepto_id, cuenta_id, persona_id, nota, otras = [] }) {
  const { partes, error } = repartirPago(total, cuenta_id, otras);
  if (error) throw new Error(error);
  const ids = partes.map((p, i) => guardarMovimiento({ fecha, concepto_id, persona_id, cuenta_id: p.cuenta_id, monto: p.monto,
    nota: partes.length > 1 ? `${nota ? `${nota} · ` : ''}parte ${i + 1} de ${partes.length}` : nota }));
  if (ids.length > 1) run(`UPDATE movimientos SET pago_id=? WHERE id IN (${ids.map(() => '?').join(',')})`, [ids[0], ...ids]);
  return ids[0];
}

// --- Abonos a tarjeta y ajustes al extracto ------------------------------------------------
/** Compras de la tarjeta con cuotas sin pagar, con la forma que pide `calc.planearAbono`. */
export function comprasConPendientes(tarjetaId) {
  const pend = cuotasPendientes(tarjetaId);
  return all('SELECT * FROM compras_tarjeta WHERE tarjeta_id=? ORDER BY fecha, id', [tarjetaId])
    .map((c) => ({ ...c, pendientes: pend.filter((q) => q.compra_id === c.id) })).filter((c) => c.pendientes.length);
}

const cuotasDe = (compraId) => all('SELECT * FROM cuotas_tarjeta WHERE compra_id=? ORDER BY anio, mes, numero, id', [compraId]);

/**
 * Anota un abono o ajuste: guarda las cuotas pendientes de las compras antes y después de `cambiar()` (para deshacerlo)
 * y cuánto capital bajó cada una sin pasar por una cuota pagada.
 */
function anotarAbono(datos, porCompra, cambiar) {
  const antes = porCompra.flatMap((p) => cuotasDe(p.compra_id).filter((q) => q.movimiento_id === null));
  const previas = new Set(antes.map((q) => q.id));
  cambiar();
  porCompra.forEach((p) => {
    renumerar(p.compra_id);
    run('UPDATE compras_tarjeta SET num_cuotas=(SELECT COUNT(*) FROM cuotas_tarjeta WHERE compra_id=?) WHERE id=?', [p.compra_id, p.compra_id]);
  });
  const despues = porCompra.flatMap((p) => cuotasDe(p.compra_id).filter((q) => q.movimiento_id === null || previas.has(q.id)));
  const { tarjeta_id, movimiento_id = null, fecha, tipo, efecto = null, monto = 0, cargos = 0, enlazado = 0 } = datos;
  const id = run(`INSERT INTO abonos_tarjeta (tarjeta_id, movimiento_id, fecha, tipo, efecto, monto, cargos, enlazado, antes, despues) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [tarjeta_id, movimiento_id, fecha, tipo, efecto, monto, cargos, enlazado, JSON.stringify(antes), JSON.stringify(despues)]);
  porCompra.forEach((p) => run('INSERT INTO abonos_tarjeta_compras (abono_id, compra_id, capital) VALUES (?,?,?)', [id, p.compra_id, p.capital]));
  return id;
}

/** Abono a la tarjeta (ver `calc.planearAbono`): un movimiento por cuenta y las cuotas rehechas, todo o nada. */
export function abonarTarjeta({ tarjeta_id, fecha, monto, cargos = 0, pagarMes = true, primeroUnaCuota = false, efecto = 'plazo', destino = [], cuenta_id, otras, nota }) {
  const t = get('SELECT * FROM tarjetas WHERE id=?', [tarjeta_id]);
  if (!t) throw new Error('Tarjeta no encontrada.');
  return transaction(() => {
    const plan = planearAbono({ compras: comprasConPendientes(tarjeta_id), fecha, monto, cargos, pagarMes, primeroUnaCuota, efecto, destino });
    if (plan.error) throw new Error(plan.error);
    const movimiento = registrarPago({ total: monto, fecha, concepto_id: t.concepto_id, cuenta_id, otras, nota });
    const id = anotarAbono({ tarjeta_id, movimiento_id: movimiento, fecha, tipo: 'abono', efecto, monto, cargos }, plan.porCompra, () => {
      for (const p of plan.porCompra) {
        const quedan = new Map(p.despues.map((q) => [q.id, q]));
        for (const q of cuotasDe(p.compra_id).filter((x) => x.movimiento_id === null)) {
          const n = quedan.get(q.id);
          if (!n) run('DELETE FROM cuotas_tarjeta WHERE id=?', [q.id]);
          else run('UPDATE cuotas_tarjeta SET capital=?, interes=?, valor=?, movimiento_id=? WHERE id=?',
            [n.capital, n.interes, n.valor, p.pagar.includes(q.id) ? movimiento : null, q.id]);
        }
      }
    });
    return { id, movimiento };
  });
}

/** Movimientos de la tarjeta que no pagan cuotas ni vienen de «Abonar»: candidatos a ser un abono ya registrado. */
export const movimientosEnlazables = (tarjetaId) => all(
  `SELECT m.id, m.fecha, m.monto, cu.nombre AS cuenta FROM movimientos m JOIN tarjetas t ON t.concepto_id = m.concepto_id
     LEFT JOIN cuentas cu ON cu.id = m.cuenta_id
    WHERE t.id = ? AND NOT EXISTS (SELECT 1 FROM cuotas_tarjeta q WHERE q.movimiento_id IN (m.id, m.pago_id))
      AND NOT EXISTS (SELECT 1 FROM abonos_tarjeta a WHERE a.movimiento_id IN (m.id, m.pago_id) AND a.enlazado = 0)
    ORDER BY m.fecha DESC, m.id DESC LIMIT 30`, [tarjetaId]);

/**
 * Deja una compra como dice el extracto: `capital` que falta en `num_cuotas` cuotas desde el mes `primera` (AAAA-MM; sin él,
 * el de la próxima pendiente). No crea movimientos; `movimiento_id` enlaza un abono que ya estaba registrado.
 */
export function ajustarCompra({ compra_id, fecha, capital, num_cuotas, primera, movimiento_id = null }) {
  const c = get('SELECT * FROM compras_tarjeta WHERE id=?', [compra_id]);
  if (!c) throw new Error('Compra no encontrada.');
  if (!(capital >= 0)) throw new Error('El capital que falta no es válido.');
  const n = Math.round(num_cuotas);
  if (capital > 0 && !(n >= 1 && n <= 120)) throw new Error('Las cuotas deben ser entre 1 y 120.');
  const cuotas = cuotasDe(compra_id);
  const pend = cuotas.filter((q) => q.movimiento_id === null);
  if (!pend.length && !(capital > 0)) throw new Error('Esa compra ya no tiene saldo.');
  let movimiento = null;
  if (movimiento_id) {
    movimiento = movimientosEnlazables(c.tarjeta_id).find((m) => m.id === movimiento_id);
    if (!movimiento) throw new Error('Ese movimiento no se puede enlazar.');
    movimiento_id = get('SELECT COALESCE(pago_id, id) AS id FROM movimientos WHERE id=?', [movimiento_id]).id;
  }
  const ref = primera || (pend[0] ? claveMes(pend[0].anio, pend[0].mes) : fecha.slice(0, 7));
  const [anio, mes] = ref.split('-').map(Number);
  const nuevas = capital > 0 ? calendarioCuotas({ monto: capital, cuotas: n, tasaMensual: c.tasa_mensual, anio, mes }) : [];
  saltarMeses(nuevas, cuotas.filter((q) => q.movimiento_id !== null), anio, mes);
  const bajo = Math.round((pend.reduce((t, q) => t + q.capital, 0) - capital) * 100) / 100;
  return anotarAbono({ tarjeta_id: c.tarjeta_id, movimiento_id, fecha: movimiento?.fecha ?? fecha, tipo: 'ajuste', monto: movimiento?.monto ?? 0, enlazado: movimiento ? 1 : 0 },
    [{ compra_id, capital: bajo }], () => reemplazarPendientes(compra_id, pend, nuevas));
}

/** Devuelve las cuotas a como estaban antes del abono. Solo si nada las cambió después. */
function revertirAbonoTarjeta(a) {
  if (get(`SELECT 1 AS x FROM abonos_tarjeta_compras x JOIN abonos_tarjeta_compras y ON y.compra_id = x.compra_id
            WHERE x.abono_id = ? AND y.abono_id > ?`, [a.id, a.id])) {
    throw new Error('Hay abonos o ajustes posteriores sobre esas compras: deshazlos primero.');
  }
  const antes = JSON.parse(a.antes), despues = JSON.parse(a.despues);
  const campos = ['anio', 'mes', 'capital', 'interes', 'valor', 'movimiento_id'];
  for (const q of despues) {
    const actual = get('SELECT * FROM cuotas_tarjeta WHERE id=?', [q.id]);
    if (!actual || campos.some((k) => actual[k] !== q[k])) {
      throw new Error('Las cuotas cambiaron después de este abono (un pago o una edición): deshaz primero eso.');
    }
  }
  const compras = all('SELECT compra_id FROM abonos_tarjeta_compras WHERE abono_id=?', [a.id]).map((x) => x.compra_id);
  for (const q of [...despues, ...antes]) run('DELETE FROM cuotas_tarjeta WHERE id=?', [q.id]);
  for (const q of antes) {
    run('INSERT INTO cuotas_tarjeta (id, compra_id, numero, anio, mes, capital, interes, valor) VALUES (?,?,?,?,?,?,?,?)',
      [q.id, q.compra_id, q.numero, q.anio, q.mes, q.capital, q.interes, q.valor]);
  }
  run('DELETE FROM abonos_tarjeta WHERE id=?', [a.id]);
  for (const id of compras) {
    renumerar(id);
    run('UPDATE compras_tarjeta SET num_cuotas=(SELECT COUNT(*) FROM cuotas_tarjeta WHERE compra_id=?) WHERE id=?', [id, id]);
  }
}

/** Deshace un abono o ajuste. El movimiento creado por «Abonar» se quita; uno que ya existía se conserva. */
export function deshacerAbono(id) {
  const a = get('SELECT * FROM abonos_tarjeta WHERE id=?', [id]);
  if (!a) throw new Error('Abono no encontrado.');
  if (a.movimiento_id && !a.enlazado) eliminarMovimiento(a.movimiento_id);
  else transaction(() => revertirAbonoTarjeta(a));
}

/** El abono o ajuste ligado a un movimiento (o al pago dividido del que es parte), o null. */
export const abonoDeMovimiento = (id) => get(
  `SELECT a.id, a.tipo, a.enlazado FROM abonos_tarjeta a JOIN movimientos m ON a.movimiento_id IN (m.id, m.pago_id) WHERE m.id = ? LIMIT 1`, [id]);

export const abonosTarjeta = (tarjetaId) => all(
  `SELECT a.id, a.fecha, a.tipo, a.efecto, a.monto, a.cargos, GROUP_CONCAT(ct.descripcion, ', ') AS compras, SUM(x.capital) AS capital
     FROM abonos_tarjeta a LEFT JOIN abonos_tarjeta_compras x ON x.abono_id = a.id LEFT JOIN compras_tarjeta ct ON ct.id = x.compra_id
    WHERE a.tarjeta_id = ? GROUP BY a.id ORDER BY a.id DESC`, [tarjetaId]);

// --- Resumen anual -------------------------------------------------------------------
/**
 * Los 12 meses de un año: ingresos netos, gastos, ahorro, presupuesto de gastos, saldo de cierre, más
 * los grupos con más gasto y los conceptos que más se pasaron de lo presupuestado en el año.
 */
export function resumenAnual(anio) {
  const mapas = mapasHistoricos();
  const gasto = {}, ahorro = {};
  for (const r of all(`SELECT substr(m.fecha, 1, 7) AS k, c.categoria AS cat, SUM(m.monto) AS t
                         FROM movimientos m JOIN conceptos c ON c.id = m.concepto_id
                        WHERE m.fecha >= ? AND m.fecha < ? GROUP BY k, cat`, [inicioMes(anio, 1), inicioMes(anio + 1, 1)])) {
    (r.cat === 'Ahorro' ? ahorro : gasto)[r.k] = r.t;
  }
  const porConcepto = new Map(), porGrupo = new Map();
  const meses = [];
  for (let mes = 1; mes <= 12; mes++) {
    const k = claveMes(anio, mes);
    const sig = mes === 12 ? [anio + 1, 1] : [anio, mes + 1];
    let previsto = 0;
    for (const f of gastosMes(anio, mes)) {
      if (f.categoria === 'Ahorro') continue;
      previsto += f.previsto;
      const c = porConcepto.get(f.id) ?? { nombre: f.nombre, previsto: 0, ejecutado: 0 };
      c.previsto += f.previsto; c.ejecutado += f.ejecutado;
      porConcepto.set(f.id, c);
      if (f.ejecutado) porGrupo.set(f.grupo ?? 'Sin grupo', (porGrupo.get(f.grupo ?? 'Sin grupo') ?? 0) + f.ejecutado);
    }
    meses.push({
      mes, ingresos: mapas.neto[k] ?? 0, gastos: gasto[k] ?? 0, ahorro: ahorro[k] ?? 0, previsto,
      saldoFinal: saldoInicial(mapas, sig[0], sig[1]).valor,
    });
  }
  const suma = (campo) => meses.reduce((t, m) => t + m[campo], 0);
  return {
    meses,
    total: { ingresos: suma('ingresos'), gastos: suma('gastos'), ahorro: suma('ahorro'), previsto: suma('previsto') },
    grupos: [...porGrupo].sort((a, b) => b[1] - a[1]),
    excedidos: [...porConcepto.values()].filter((c) => c.previsto > 0 && c.ejecutado > c.previsto)
      .map((c) => ({ ...c, exceso: c.ejecutado - c.previsto })).sort((a, b) => b.exceso - a.exceso).slice(0, 5),
  };
}

// --- Cajas de ahorro (informativas: no tocan movimientos ni cuentas) ----------------------------------
const signo = (m) => (m.tipo === 'retiro' ? -m.monto : m.monto);

/** Color y meta de una caja; si no vienen en `c` se conservan los que ya tenía (`previo`). */
function datosCaja(c, previo = {}) {
  const color = c.color === undefined ? previo.color ?? null : c.color || null;
  if (color && !COLORES_TARJETA.includes(color)) throw new Error('Color de caja no válido.');
  const meta = c.meta === undefined ? previo.meta ?? null : c.meta === '' || c.meta === null ? null : Number(c.meta);
  if (meta !== null && !(Number.isFinite(meta) && meta >= 0)) throw new Error('La meta debe ser un número de 0 o más.');
  return [color, meta || null];
}

export function guardarCaja(c) {
  const previo = c.id ? get('SELECT color, meta FROM cajas_ahorro WHERE id=?', [c.id]) ?? {} : {};
  const v = [c.nombre.trim(), c.banco?.trim() || null, c.activo === false ? 0 : 1, ...datosCaja(c, previo)];
  if (c.id) { run('UPDATE cajas_ahorro SET nombre=?, banco=?, activo=?, color=?, meta=? WHERE id=?', [...v, c.id]); return c.id; }
  return run('INSERT INTO cajas_ahorro (nombre, banco, activo, color, meta) VALUES (?,?,?,?,?)', v);
}

export function eliminarCaja(id) {
  const n = get(`SELECT (SELECT COUNT(*) FROM cajas_movs WHERE caja_id=?) + (SELECT COUNT(*) FROM cajas_tasas WHERE caja_id=?)
    + (SELECT COUNT(*) FROM conceptos WHERE caja_id=?) AS n`, [id, id, id]).n;
  if (n) throw new Error('La caja tiene movimientos o tasas; dala de baja en lugar de eliminarla.');
  run('DELETE FROM cajas_ahorro WHERE id=?', [id]);
}

/** Cajas con su saldo (aportes − retiros + rendimientos) y los totales por tipo. */
export const cajas = (soloActivas = true) => all(
  `SELECT c.*,
     COALESCE(SUM(CASE WHEN m.tipo = 'aporte' THEN m.monto END), 0) AS aportes,
     COALESCE(SUM(CASE WHEN m.tipo = 'retiro' THEN m.monto END), 0) AS retiros,
     COALESCE(SUM(CASE WHEN m.tipo = 'rendimiento' THEN m.monto END), 0) AS rendimientos
   FROM cajas_ahorro c LEFT JOIN cajas_movs m ON m.caja_id = c.id
   ${soloActivas ? 'WHERE c.activo = 1' : ''} GROUP BY c.id ORDER BY c.nombre`)
  .map((c) => ({ ...c, saldo: c.aportes - c.retiros + c.rendimientos }));

export const cajaMovs = (cajaId) => all('SELECT * FROM cajas_movs WHERE caja_id=? ORDER BY fecha DESC, id DESC', [cajaId]);

export function guardarCajaMov(x) {
  if (!['aporte', 'retiro', 'rendimiento'].includes(x.tipo)) throw new Error('Tipo de movimiento no válido.');
  if (!(x.monto > 0)) throw new Error('El monto debe ser mayor que cero.');
  const v = [x.caja_id, x.fecha, x.tipo, x.monto, x.nota || null];
  if (x.id) { run('UPDATE cajas_movs SET caja_id=?, fecha=?, tipo=?, monto=?, nota=? WHERE id=?', [...v, x.id]); return x.id; }
  return run('INSERT INTO cajas_movs (caja_id, fecha, tipo, monto, nota) VALUES (?,?,?,?,?)', v);
}
export const eliminarCajaMov = (id) => run('DELETE FROM cajas_movs WHERE id=?', [id]);

export const cajaTasas = (cajaId) => all('SELECT * FROM cajas_tasas WHERE caja_id=? ORDER BY desde DESC, id DESC', [cajaId]);
/** tasa_ea como fracción (0.1125 = 11,25 % EA); `verificada` = fecha en que se confirmó con el banco. */
export function guardarCajaTasa({ caja_id, desde, tasa_ea, verificada }) {
  if (!(tasa_ea > 0 && tasa_ea < 1)) throw new Error('La tasa efectiva anual debe estar entre 0 y 100 %.');
  return run('INSERT INTO cajas_tasas (caja_id, desde, tasa_ea, verificada) VALUES (?,?,?,?)', [caja_id, desde, tasa_ea, verificada || null]);
}
export const eliminarCajaTasa = (id) => run('DELETE FROM cajas_tasas WHERE id=?', [id]);

/**
 * Rendimiento estimado de una caja en un mes, a partir del saldo al inicio del mes y los aportes y
 * retiros del mes; se compara con lo registrado como rendimiento en ese mes.
 */
export function estimarCajaMes(cajaId, anio, mes) {
  const inicio = inicioMes(anio, mes), sig = inicioMesSig(anio, mes);
  const movs = all('SELECT * FROM cajas_movs WHERE caja_id=? AND fecha < ?', [cajaId, sig]);
  const saldo = movs.filter((m) => m.fecha < inicio).reduce((s, m) => s + signo(m), 0);
  const flujos = movs.filter((m) => m.fecha >= inicio && m.tipo !== 'rendimiento').map((m) => ({ fecha: m.fecha, monto: signo(m) }));
  const registrado = movs.filter((m) => m.fecha >= inicio && m.tipo === 'rendimiento').reduce((s, m) => s + m.monto, 0);
  const e = estimarRendimiento({ saldo, flujos, tasas: cajaTasas(cajaId), desde: inicio, hasta: sig });
  return { ...e, saldoInicial: saldo, registrado };
}

// --- Autopréstamos (de cajas de ahorro) ----------------------------------------------------------
/**
 * Caja donde se acumulan los intereses que pagan los autopréstamos. Se crea sola la primera vez que hace falta
 * y su id queda en `config` (clave `caja_ganancias`), así se puede renombrar sin perderla.
 */
export function cajaGanancias() {
  const id = Number(get('SELECT valor FROM config WHERE clave=?', ['caja_ganancias'])?.valor);
  if (id && get('SELECT id FROM cajas_ahorro WHERE id=?', [id])) return id;
  const nueva = guardarCaja({ nombre: 'Ganancias autopréstamos' });
  run(`INSERT INTO config (clave, valor) VALUES ('caja_ganancias', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`, [String(nueva)]);
  return nueva;
}

/** La caja de ganancias con su saldo, o null si todavía no se ha creado (no la crea). */
export function gananciasActual() {
  const id = Number(get('SELECT valor FROM config WHERE clave=?', ['caja_ganancias'])?.valor);
  return (id && cajas(false).find((c) => c.id === id)) || null;
}

/** Valida los conceptos que paga un autopréstamo: gastos que se puedan cubrir, sin caja propia, sin repetir, con monto > 0 y sin pasar del préstamo. */
function validarCubreAutoprestamo(cubre, monto) {
  const lista = (cubre ?? []).map((x) => ({ concepto_id: Number(x.concepto_id), monto: Number(x.monto) }));
  if (!lista.length) return [];
  const permitidos = new Set(conceptosCubribles().filter((c) => !c.caja_id).map((c) => c.id));
  if (new Set(lista.map((x) => x.concepto_id)).size !== lista.length) throw new Error('Un concepto no puede aparecer dos veces en el mismo préstamo.');
  for (const x of lista) {
    if (!permitidos.has(x.concepto_id)) throw new Error('Ese concepto no se puede pagar con un autopréstamo (debe ser un gasto activo, no quincenal, ni de tarjeta, préstamo o caja de ahorro).');
    if (!(x.monto > 0)) throw new Error('Indica cuánto del préstamo paga cada concepto (mayor que cero).');
  }
  const suma = lista.reduce((t, x) => t + x.monto, 0);
  if (suma > monto + 0.005) throw new Error(`Los montos asignados (${Math.round(suma).toLocaleString('es-CO')}) superan el préstamo (${Math.round(monto).toLocaleString('es-CO')}).`);
  return lista;
}

/** Pagos de conceptos financiados con un autopréstamo: [{movimiento_id, fecha, concepto, monto}]. */
export const pagosFinanciados = (prestamoId) => all(
  `SELECT m.id AS movimiento_id, m.fecha, c.nombre AS concepto, m.monto FROM movimientos m JOIN conceptos c ON c.id = m.concepto_id
    WHERE m.autoprestamo_id = ? ORDER BY m.fecha, m.id`, [prestamoId]);

/**
 * Crea el préstamo, su calendario de cuotas (cuota fija) y un retiro en cada caja que presta.
 * origenes: [{caja_id, monto}]; primera = fecha de la primera cuota (las demás, mes a mes).
 * cubre: [{concepto_id, monto}] = conceptos «por pagar» que el préstamo paga en `fecha_pago` (por defecto, la del desembolso):
 * cada uno queda como un movimiento sin cuenta (`movimientos.autoprestamo_id`): es gasto del concepto, pero no sale de las cuentas.
 */
export function crearAutoprestamo({ nombre, origenes, tasa_mensual = 0, plazo, fecha_inicio, primera, cuenta_id, cubre = [], fecha_pago }) {
  const lista = origenes.filter((o) => o.monto > 0);
  if (!lista.length) throw new Error('Indica cuánto presta al menos una caja.');
  const monto = lista.reduce((t, o) => t + o.monto, 0);
  const n = Math.round(plazo);
  if (!(n >= 1 && n <= 120)) throw new Error('Las cuotas deben ser entre 1 y 120.');
  if (!(tasa_mensual >= 0 && tasa_mensual < 1)) throw new Error('El interés mensual no es válido.');
  const saldos = new Map(cajas(false).map((c) => [c.id, c]));
  for (const o of lista) {
    const c = saldos.get(o.caja_id);
    if (!c) throw new Error('Caja no encontrada.');
    if (o.monto > c.saldo) throw new Error(`La caja «${c.nombre}» solo tiene ${Math.round(c.saldo).toLocaleString('es-CO')} de saldo.`);
  }
  const [a, m] = (primera || fecha_inicio).split('-').map(Number);
  const pagos = validarCubreAutoprestamo(cubre, monto);
  return transaction(() => {
    const concepto = guardarConcepto({ tipo: 'gasto_fijo', nombre: `Autopréstamo ${nombre.trim()}`, grupo: 'Deudas', presupuestado: true, periodicidad: 'mensual' });
    const id = run(`INSERT INTO autoprestamos (nombre, monto, tasa_mensual, plazo, fecha_inicio, concepto_id, cuenta_id) VALUES (?,?,?,?,?,?,?)`,
      [nombre.trim(), monto, tasa_mensual, n, fecha_inicio, concepto, cuenta_id || null]);
    for (const o of lista) {
      run('INSERT INTO autoprestamos_origen (prestamo_id, caja_id, monto) VALUES (?,?,?)', [id, o.caja_id, o.monto]);
      run(`INSERT INTO cajas_movs (caja_id, fecha, tipo, monto, nota, autoprestamo_id) VALUES (?,?,?,?,?,?)`,
        [o.caja_id, fecha_inicio, 'retiro', o.monto, `Autopréstamo ${nombre.trim()}`, id]);
    }
    for (const q of calendarioCuotas({ monto, cuotas: n, tasaMensual: tasa_mensual, anio: a, mes: m })) {
      run('INSERT INTO cuotas (prestamo_id, numero, vencimiento, capital, interes, valor) VALUES (?,?,?,?,?,?)',
        [id, q.numero, vencimientoEnMes(primera || fecha_inicio, q.anio, q.mes), q.capital, q.interes, q.valor]);
    }
    for (const x of pagos) {
      const mov = guardarMovimiento({ fecha: fecha_pago || fecha_inicio, concepto_id: x.concepto_id, monto: x.monto, cuenta_id: null, nota: `Financiado con el autopréstamo ${nombre.trim()}` });
      run('UPDATE movimientos SET autoprestamo_id=? WHERE id=?', [id, mov]);
    }
    return id;
  });
}

/** Préstamos con su avance: cuotas pagadas, capital/interés pendientes y pagados, próxima y última cuota. */
export function autoprestamos() {
  const origenes = all(`SELECT o.*, c.nombre AS caja FROM autoprestamos_origen o JOIN cajas_ahorro c ON c.id = o.caja_id ORDER BY c.nombre`);
  return all(
    `SELECT a.*, COUNT(q.id) AS n_cuotas, COALESCE(SUM(q.movimiento_id IS NOT NULL), 0) AS pagadas,
            COALESCE(SUM(CASE WHEN q.movimiento_id IS NULL THEN q.capital END), 0) AS capital_pendiente,
            COALESCE(SUM(CASE WHEN q.movimiento_id IS NULL THEN q.interes END), 0) AS interes_pendiente,
            COALESCE(SUM(CASE WHEN q.movimiento_id IS NULL THEN q.valor END), 0) AS valor_pendiente,
            COALESCE(SUM(CASE WHEN q.movimiento_id IS NOT NULL THEN q.capital END), 0) AS capital_pagado,
            COALESCE(SUM(CASE WHEN q.movimiento_id IS NOT NULL THEN q.interes END), 0) AS interes_pagado,
            MIN(CASE WHEN q.movimiento_id IS NULL THEN q.vencimiento END) AS proxima, MAX(q.vencimiento) AS ultima,
            (SELECT valor FROM cuotas WHERE prestamo_id = a.id ORDER BY numero LIMIT 1) AS cuota
       FROM autoprestamos a LEFT JOIN cuotas q ON q.prestamo_id = a.id
      GROUP BY a.id ORDER BY a.estado, a.fecha_inicio DESC, a.id DESC`,
  ).map((a) => ({ ...a, origenes: origenes.filter((o) => o.prestamo_id === a.id) }));
}

export const cuotasPrestamo = (prestamoId) => all(
  `SELECT q.*, m.fecha AS fecha_pago_real FROM cuotas q LEFT JOIN movimientos m ON m.id = q.movimiento_id
    WHERE q.prestamo_id = ? ORDER BY q.numero`, [prestamoId]);

/**
 * Paga cuotas de un préstamo con UN movimiento por la suma (en el concepto «Autopréstamo X»). De cada cuota, el capital
 * vuelve a las cajas que prestaron (un aporte por caja, en proporción a lo que puso cada una) y el interés va como
 * aporte a la caja de ganancias (`cajaGanancias`).
 */
export function pagarCuotasPrestamo({ prestamo_id, ids, fecha, cuenta_id, persona_id, nota }) {
  if (!ids.length) throw new Error('Selecciona al menos una cuota.');
  return transaction(() => {
    const a = get('SELECT * FROM autoprestamos WHERE id=?', [prestamo_id]);
    if (!a) throw new Error('Préstamo no encontrado.');
    const marcas = ids.map(() => '?').join(',');
    const filas = all(`SELECT * FROM cuotas WHERE prestamo_id=? AND id IN (${marcas}) AND movimiento_id IS NULL ORDER BY numero`, [prestamo_id, ...ids]);
    if (filas.length !== ids.length) throw new Error('Alguna de las cuotas ya fue pagada. Recarga la vista.');
    const total = filas.reduce((t, f) => t + f.valor, 0);
    const movimiento = guardarMovimiento({ fecha, concepto_id: a.concepto_id, cuenta_id, persona_id, monto: total, nota });
    run(`UPDATE cuotas SET movimiento_id=? WHERE id IN (${marcas})`, [movimiento, ...ids]);
    const origenes = all('SELECT * FROM autoprestamos_origen WHERE prestamo_id=? ORDER BY caja_id', [prestamo_id]);
    const aporte = (caja, monto, nota, cuota) => run(
      `INSERT INTO cajas_movs (caja_id, fecha, tipo, monto, nota, cuota_id) VALUES (?,?,?,?,?,?)`, [caja, fecha, 'aporte', monto, nota, cuota]);
    for (const q of filas) {
      const cual = `cuota ${q.numero}/${a.plazo} · Autopréstamo ${a.nombre}`;
      repartir(q.capital, origenes.map((o) => o.monto)).forEach((parte, i) => {
        if (parte > 0) aporte(origenes[i].caja_id, parte, `Capital ${cual}`, q.id);
      });
      if (q.interes > 0) aporte(cajaGanancias(), q.interes, `Interés ${cual}`, q.id);
    }
    if (!get('SELECT COUNT(*) AS n FROM cuotas WHERE prestamo_id=? AND movimiento_id IS NULL', [prestamo_id]).n) {
      run(`UPDATE autoprestamos SET estado='pagado' WHERE id=?`, [prestamo_id]);
      if (a.concepto_id) darDeBaja(a.concepto_id, inicioMesSig(Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7)))); // el mes del último pago aún cuenta
    }
    return { movimiento, total };
  });
}

/** Cuotas de los autopréstamos activos (pagadas y pendientes) en el formato que espera `calc.proyectarPagosPrestamos`. */
export const cuotasDePrestamosActivos = () => all(
  `SELECT q.id, q.prestamo_id, a.nombre, a.plazo, a.cuenta_id, q.numero, q.vencimiento, q.capital, q.interes, q.valor,
          q.movimiento_id IS NOT NULL AS pagada
     FROM cuotas q JOIN autoprestamos a ON a.id = q.prestamo_id
    WHERE a.estado = 'activo' ORDER BY q.vencimiento, a.id, q.numero`).map((q) => ({ ...q, pagada: !!q.pagada }));

export const proyeccionPagosPrestamos = (hoy = hoyISO()) => proyectarPagosPrestamos(cuotasDePrestamosActivos(), hoy);

/**
 * Paga cuotas de varios préstamos de una vez: un movimiento por préstamo (cada uno con su concepto y su cuenta).
 * Todo o nada: si algo falla, no queda ningún pago a medias. pagos: [{prestamo_id, ids, cuenta_id, abono}]. `abono` (capital,
 * opcional) se aplica DESPUÉS de las cuotas, como abono a capital con su interés (`abonarPrestamo`, otro movimiento).
 */
export function pagarCuotasPrestamos({ pagos, fecha }) {
  if (!pagos.length) throw new Error('No hay cuotas para pagar.');
  return transaction(() => {
    let total = 0;
    const movimientos = [];
    for (const p of pagos) {
      const nombre = get('SELECT nombre FROM autoprestamos WHERE id=?', [p.prestamo_id])?.nombre ?? '';
      const r = pagarCuotasPrestamo({ prestamo_id: p.prestamo_id, ids: p.ids, fecha, cuenta_id: p.cuenta_id || null,
        nota: `${nombre}: ${p.ids.length} cuota${p.ids.length === 1 ? '' : 's'}` });
      total += r.total;
      movimientos.push(r.movimiento);
      if (p.abono > 0) {
        const ab = abonarPrestamo({ prestamo_id: p.prestamo_id, monto: p.abono, fecha, cuenta_id: p.cuenta_id || null });
        total += p.abono + ab.interes;
        movimientos.push(ab.movimiento);
      }
    }
    return { total, movimientos };
  });
}

/**
 * Cambia la tasa mensual y recalcula las cuotas PENDIENTES: el capital que falta se vuelve a repartir entre
 * ellas (mismos números y vencimientos, cuota fija a la nueva tasa). Lo ya pagado no se toca.
 */
export function cambiarTasaAutoprestamo(id, tasa_mensual) {
  if (!(tasa_mensual >= 0 && tasa_mensual < 1)) throw new Error('El interés mensual no es válido.');
  const pend = all('SELECT * FROM cuotas WHERE prestamo_id=? AND movimiento_id IS NULL ORDER BY numero', [id]);
  if (!pend.length) throw new Error('El préstamo ya no tiene cuotas pendientes.');
  const [anio, mes] = pend[0].vencimiento.split('-').map(Number);
  const nuevas = calendarioCuotas({ monto: pend.reduce((t, q) => t + q.capital, 0), cuotas: pend.length, tasaMensual: tasa_mensual, anio, mes });
  transaction(() => {
    pend.forEach((q, i) => run('UPDATE cuotas SET capital=?, interes=?, valor=? WHERE id=?', [nuevas[i].capital, nuevas[i].interes, nuevas[i].valor, q.id]));
    run('UPDATE autoprestamos SET tasa_mensual=? WHERE id=?', [tasa_mensual, id]);
  });
}

/**
 * Abona capital a un préstamo (pago extra, fuera del calendario) ACORTANDO EL PLAZO: la cuota se mantiene y se quitan cuotas
 * del final (`calc.recalcularTrasAbono`). `monto` es capital; se le suma el interés de un mes sobre ese capital
 * (`calc.interesDeAbono`), como si fuera un abono a la cuota. Registra UN movimiento por capital + interés en «Autopréstamo X»
 * (cuenta como ejecutado del mes), devuelve el capital a las cajas que prestaron (en proporción a lo que puso cada una), lleva el
 * interés a la caja de ganancias y guarda las cuotas previas para poder deshacerlo.
 * Si el abono salda el capital, el préstamo queda pagado y su concepto se da de baja desde el mes siguiente.
 */
function abonarPrestamo({ prestamo_id, monto, fecha, cuenta_id, persona_id, nota }) {
  const a = get('SELECT * FROM autoprestamos WHERE id=?', [prestamo_id]);
  if (!a) throw new Error('Préstamo no encontrado.');
  if (a.estado !== 'activo') throw new Error(`«${a.nombre}» ya está pagado.`);
  if (!(monto > 0)) throw new Error('El abono debe ser mayor que cero.');
  const pend = all('SELECT * FROM cuotas WHERE prestamo_id=? AND movimiento_id IS NULL ORDER BY numero', [prestamo_id]);
  const capital = pend.reduce((t, q) => t + q.capital, 0);
  if (monto > capital + 0.005) throw new Error(`El abono a «${a.nombre}» (${Math.round(monto).toLocaleString('es-CO')}) supera lo que falta por devolver (${Math.round(capital).toLocaleString('es-CO')}).`);
  const nuevo = recalcularTrasAbono({ pendientes: pend, abono: monto, tasaMensual: a.tasa_mensual });
  const interes = interesDeAbono(monto, a.tasa_mensual);
  const movimiento = guardarMovimiento({ fecha, concepto_id: a.concepto_id, cuenta_id, persona_id, monto: monto + interes, nota: nota || `Abono a capital · ${a.nombre}` });
  const abonoId = run('INSERT INTO abonos_prestamo (prestamo_id, movimiento_id, fecha, capital, interes, antes) VALUES (?,?,?,?,?,?)', [prestamo_id, movimiento, fecha, monto, interes, JSON.stringify(pend)]);
  const origenes = all('SELECT * FROM autoprestamos_origen WHERE prestamo_id=? ORDER BY caja_id', [prestamo_id]);
  repartir(monto, origenes.map((o) => o.monto)).forEach((parte, i) => {
    if (parte > 0) run(`INSERT INTO cajas_movs (caja_id, fecha, tipo, monto, nota, abono_id) VALUES (?,?,?,?,?,?)`,
      [origenes[i].caja_id, fecha, 'aporte', parte, `Abono a capital · Autopréstamo ${a.nombre}`, abonoId]);
  });
  if (interes > 0) run(`INSERT INTO cajas_movs (caja_id, fecha, tipo, monto, nota, abono_id) VALUES (?,?,?,?,?,?)`,
    [cajaGanancias(), fecha, 'aporte', interes, `Interés abono · Autopréstamo ${a.nombre}`, abonoId]);
  nuevo.cuotas.forEach((q, i) => run('UPDATE cuotas SET capital=?, interes=?, valor=? WHERE id=?', [q.capital, q.interes, q.valor, pend[i].id]));
  for (const q of pend.slice(nuevo.cuotas.length)) run('DELETE FROM cuotas WHERE id=?', [q.id]);
  if (!nuevo.cuotas.length) {
    run(`UPDATE autoprestamos SET estado='pagado' WHERE id=?`, [prestamo_id]);
    if (a.concepto_id) darDeBaja(a.concepto_id, inicioMesSig(Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7))));
  }
  return { movimiento, interes, cuotasAntes: pend.length, cuotasDespues: nuevo.cuotas.length };
}

/**
 * Abona a varios préstamos de una vez (un movimiento por préstamo, cada uno con su cuenta). Todo o nada.
 * abonos: [{prestamo_id, monto, cuenta_id}]; los de monto 0 se ignoran.
 */
export function abonarPrestamos({ abonos, fecha }) {
  const lista = abonos.filter((x) => x.monto > 0);
  if (!lista.length) throw new Error('Indica cuánto abonas a al menos un préstamo.');
  return transaction(() => {
    const resultados = lista.map((x) => ({ prestamo_id: x.prestamo_id, monto: x.monto, ...abonarPrestamo({ ...x, fecha, cuenta_id: x.cuenta_id || null }) }));
    return { capital: lista.reduce((t, x) => t + x.monto, 0), interes: resultados.reduce((t, x) => t + x.interes, 0), total: lista.reduce((t, x) => t + x.monto, 0) + resultados.reduce((t, x) => t + x.interes, 0), resultados };
  });
}

/** Abonos de un préstamo, del más reciente al más antiguo; `deshacer` marca el único que se puede deshacer (el último). */
export const abonosPrestamo = (prestamoId) => all(
  'SELECT id, movimiento_id, fecha, capital, interes FROM abonos_prestamo WHERE prestamo_id=? ORDER BY id DESC', [prestamoId]).map((x, i) => ({ ...x, deshacer: i === 0 }));

/**
 * Deshace un abono (lo llama `eliminarMovimiento`): solo el último del préstamo y mientras no se haya pagado después alguna de
 * las cuotas que existían. Restaura las cuotas pendientes previas y quita los aportes que el abono hizo a las cajas.
 */
function revertirAbono(abono) {
  if (get('SELECT 1 AS x FROM abonos_prestamo WHERE prestamo_id=? AND id>?', [abono.prestamo_id, abono.id])) {
    throw new Error('Solo se puede deshacer el último abono de un préstamo. Deshaz antes los abonos posteriores.');
  }
  const antes = JSON.parse(abono.antes);
  const ids = antes.map((q) => q.id);
  if (get(`SELECT 1 AS x FROM cuotas WHERE movimiento_id IS NOT NULL AND id IN (${ids.map(() => '?').join(',')})`, ids)) {
    throw new Error('Después de este abono se pagaron cuotas del préstamo: deshaz primero esos pagos y luego el abono.');
  }
  run('DELETE FROM cuotas WHERE prestamo_id=? AND movimiento_id IS NULL', [abono.prestamo_id]);
  for (const q of antes) {
    run('INSERT INTO cuotas (id, prestamo_id, numero, vencimiento, capital, interes, valor) VALUES (?,?,?,?,?,?,?)', [q.id, q.prestamo_id, q.numero, q.vencimiento, q.capital, q.interes, q.valor]);
  }
  run('DELETE FROM cajas_movs WHERE abono_id=?', [abono.id]);
  run('DELETE FROM abonos_prestamo WHERE id=?', [abono.id]);
  run(`UPDATE autoprestamos SET estado='activo' WHERE id=? AND estado='pagado'`, [abono.prestamo_id]);
  const a = get('SELECT concepto_id FROM autoprestamos WHERE id=?', [abono.prestamo_id]);
  if (a?.concepto_id) reactivar(a.concepto_id);
}

/**
 * Elimina un préstamo como si nunca hubiera existido: devuelve el desembolso (quita los retiros), borra sus pagos de cuotas
 * (con los aportes que hicieron a las cajas y a la de ganancias), los pagos de conceptos que financió y su concepto.
 * Con cuotas pagadas solo se permite si ya no falta nada por devolver (capital pendiente = 0).
 */
export function eliminarAutoprestamo(id) {
  const pagos = all('SELECT DISTINCT movimiento_id FROM cuotas WHERE prestamo_id=? AND movimiento_id IS NOT NULL', [id]).map((x) => x.movimiento_id);
  const hayAbonos = !!get('SELECT 1 AS x FROM abonos_prestamo WHERE prestamo_id=?', [id]);
  if ((pagos.length || hayAbonos) && get('SELECT COALESCE(SUM(capital), 0) AS t FROM cuotas WHERE prestamo_id=? AND movimiento_id IS NULL', [id]).t > 0.005) {
    throw new Error('El préstamo ya tiene cuotas pagadas y aún falta por devolver: solo se puede eliminar cuando no falte nada (o quita antes esos pagos desde la vista Mes).');
  }
  const a = get('SELECT concepto_id FROM autoprestamos WHERE id=?', [id]);
  const abonos = all('SELECT movimiento_id FROM abonos_prestamo WHERE prestamo_id=?', [id]).map((x) => x.movimiento_id).filter(Boolean);
  transaction(() => {
    // los abonos se borran directo (sin «deshacer»): el préstamo desaparece entero
    run('DELETE FROM cajas_movs WHERE abono_id IN (SELECT id FROM abonos_prestamo WHERE prestamo_id=?)', [id]);
    run('DELETE FROM abonos_prestamo WHERE prestamo_id=?', [id]);
    for (const m of abonos) run('DELETE FROM movimientos WHERE id=?', [m]);
    for (const m of pagos) eliminarMovimiento(m); // quita también los aportes de cada cuota a las cajas
    run('DELETE FROM cajas_movs WHERE autoprestamo_id=?', [id]);
    run('DELETE FROM movimientos WHERE autoprestamo_id=?', [id]); // los pagos que financió: el concepto vuelve a quedar por pagar
    run('DELETE FROM autoprestamos WHERE id=?', [id]); // cuotas y orígenes caen en cascada
    if (a?.concepto_id && usosConcepto(a.concepto_id) === 0) run('DELETE FROM conceptos WHERE id=?', [a.concepto_id]);
  });
}

/**
 * Control por caja de lo que ha prestado: prestado, devuelto (capital), lo que falta, intereses cobrados y
 * por cobrar, y la fecha estimada en que termina de devolverlo (última cuota pendiente).
 */
export function prestamosPorCaja() {
  const porCaja = new Map();
  for (const a of autoprestamos()) {
    for (const o of a.origenes) {
      const parte = o.monto / a.monto;
      const c = porCaja.get(o.caja_id) ?? { caja_id: o.caja_id, caja: o.caja, prestado: 0, devuelto: 0, pendiente: 0, interesCobrado: 0, interesPorCobrar: 0, termina: null, prestamos: [] };
      const fila = {
        prestamo_id: a.id, nombre: a.nombre, estado: a.estado, prestado: o.monto, devuelto: parte * a.capital_pagado, pendiente: parte * a.capital_pendiente,
        interesCobrado: parte * a.interes_pagado, interesPorCobrar: parte * a.interes_pendiente, termina: a.proxima ? a.ultima : null,
      };
      c.prestado += fila.prestado; c.devuelto += fila.devuelto; c.pendiente += fila.pendiente;
      c.interesCobrado += fila.interesCobrado; c.interesPorCobrar += fila.interesPorCobrar;
      if (fila.termina && (!c.termina || fila.termina > c.termina)) c.termina = fila.termina;
      c.prestamos.push(fila);
      porCaja.set(o.caja_id, c);
    }
  }
  return [...porCaja.values()].sort((x, y) => x.caja.localeCompare(y.caja));
}

// --- Hojas de cálculo ------------------------------------------------------------------------
export const hojas = () => all('SELECT id, nombre FROM hojas ORDER BY id');
/** Hoja con sus datos ya convertidos: { id, nombre, datos: { filas, cols, celdas } }. */
export function hoja(id) {
  const h = get('SELECT * FROM hojas WHERE id=?', [id]);
  if (!h) return null;
  let datos = {};
  try { datos = JSON.parse(h.datos) ?? {}; } catch { datos = {}; }
  return { id: h.id, nombre: h.nombre, datos: { filas: 40, cols: 10, celdas: {}, ...datos } };
}
export function guardarHoja({ id, nombre, datos }) {
  const n = String(nombre ?? '').trim();
  if (!n) throw new Error('La hoja necesita un nombre.');
  const json = datos === undefined ? null : JSON.stringify(datos);
  const ahora = new Date().toISOString();
  if (id) {
    if (json === null) run('UPDATE hojas SET nombre=?, actualizado=? WHERE id=?', [n, ahora, id]);
    else run('UPDATE hojas SET nombre=?, datos=?, actualizado=? WHERE id=?', [n, json, ahora, id]);
    return id;
  }
  return run('INSERT INTO hojas (nombre, datos, actualizado) VALUES (?,?,?)', [n, json ?? '{}', ahora]);
}
export const eliminarHoja = (id) => { run('DELETE FROM hojas WHERE id=?', [id]); };

// --- Reinicio ------------------------------------------------------------------------------
/**
 * Borra TODOS los datos (movimientos, ingresos, conceptos, personas, cuentas, tarjetas, cajas, préstamos,
 * presupuesto, configuración…) y deja la base como recién creada: mismo esquema, grupos base y contadores en cero.
 * No se puede deshacer; quien lo llame debe haber respaldado antes (storage.respaldarAhora).
 */
export function borrarTodo() {
  // De las tablas que apuntan a otras hacia las referenciadas, para respetar las claves foráneas.
  const tablas = ['cajas_movs', 'abonos_prestamo', 'abonos_tarjeta_compras', 'abonos_tarjeta', 'cuotas_tarjeta', 'compras_cubre', 'compras_tarjeta', 'tarjetas', 'cuotas', 'autoprestamos_origen', 'autoprestamos',
    'cajas_tasas', 'cajas_ahorro', 'cuentas_saldos', 'movimientos', 'ingresos', 'presupuesto', 'saldos_mes', 'cuentas',
    'conceptos', 'personas', 'grupos', 'config', 'hojas'];
  transaction(() => {
    run('UPDATE movimientos SET autoprestamo_id = NULL'); // movimientos ↔ autoprestamos se referencian entre sí
    for (const t of tablas) run(`DELETE FROM ${t}`);
    run('DELETE FROM sqlite_sequence');
    run(`INSERT OR IGNORE INTO grupos (nombre) VALUES ('Hogar'), ('Deudas')`);
  });
}

export { transaction };
