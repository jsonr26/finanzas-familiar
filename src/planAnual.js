// Lógica pura del presupuesto anual sugerido (sin DOM ni base de datos).
import { MESES, cop, claveMes, aplicaEnMes } from './calc.js';

const redondear = (n) => (n >= 1000 ? Math.round(n / 1000) * 1000 : Math.round(n));
const suma = (l) => l.reduce((s, v) => s + v, 0);
const media = (l) => suma(l) / l.length;
const mediana = (l) => {
  const o = [...l].sort((a, b) => a - b), n = o.length;
  return n % 2 ? o[(n - 1) / 2] : (o[n / 2 - 1] + o[n / 2]) / 2;
};
const nombreMes = (clave) => `${MESES[Number(clave.slice(5, 7)) - 1].toLowerCase()} ${clave.slice(0, 4)}`;

/**
 * Valor sugerido para un concepto.
 * historia: [{ clave, ejecutado, previsto }] de los meses analizados, del más antiguo al más reciente.
 * ultimoPago: { clave, monto } del último mes con pagos (para los que no se pagan cada mes).
 * `monto` es lo de cada mes en que toca; con `todos` se reparte en los 12 meses (gasto ocasional).
 */
export function sugerir(concepto, historia, ultimoPago = null) {
  const base = concepto.presupuestado ? (concepto.monto_estimado || 0) * (concepto.quincenal ? 2 : 1) : 0;
  const periodico = (concepto.periodicidad && concepto.periodicidad !== 'mensual') || (concepto.cada_meses || 1) > 1;
  const gastados = historia.filter((h) => h.ejecutado > 0);
  const valores = gastados.map((h) => h.ejecutado);
  const n = historia.length;

  const avisos = [];
  if (!concepto.presupuestado && valores.length) avisos.push('Hoy no está presupuestado.');
  const conTope = historia.filter((h) => h.previsto > 0);
  const excedidos = conTope.filter((h) => h.ejecutado > h.previsto).length;
  if (excedidos >= 2 && excedidos / conTope.length >= 2 / 3) avisos.push(`Gastaste más de lo presupuestado en ${excedidos} de ${conTope.length} meses.`);
  const res = (tipo, monto, confianza, motivo, todos = false) => ({ tipo, monto: redondear(monto), todos, confianza, motivo, aviso: avisos.join(' ') });

  if (periodico) {
    const cada = concepto.periodicidad === 'anual' ? 'anual' : concepto.periodicidad === 'manual' ? 'puntual' : `cada ${concepto.cada_meses} meses`;
    return ultimoPago
      ? res('periodico', ultimoPago.monto, 'alta', `Pago ${cada}: el último fue de ${cop(ultimoPago.monto)} en ${nombreMes(ultimoPago.clave)}.`)
      : res('periodico', base, 'baja', `Pago ${cada} sin pagos registrados: se mantiene el valor actual.`);
  }
  if (n < 3) {
    return res('poco', base || (valores.length ? mediana(valores) : 0), 'baja',
      `Poco historial (${n} ${n === 1 ? 'mes' : 'meses'}): ${base ? 'se mantiene el valor actual' : 'se toma lo gastado'}.`);
  }
  if (!valores.length) return res('sin', base, 'baja', `Sin gastos en los últimos ${n} meses: se mantiene el valor actual.`);
  if (valores.length <= n / 2) {
    return res('ocasional', suma(valores) / n, 'media',
      `Solo hubo gasto en ${valores.length} de ${n} meses: conviene reservar una parte cada mes.`, true);
  }
  const ultimo = valores.at(-1);
  if (valores.every((v) => Math.abs(v - ultimo) <= ultimo * 0.05)) {
    return res('estable', ultimo, 'alta', `Casi no cambia en los últimos ${n} meses: se toma el último valor.`);
  }
  if (valores.length >= 6) {
    const recientes = valores.slice(-3), previos = media(valores.slice(-6, -3));
    const cambio = (media(recientes) - previos) / previos;
    const sube = cambio > 0.1 && Math.min(...recientes) > previos, baja = cambio < -0.1 && Math.max(...recientes) < previos;
    if (sube || baja) {
      return res('tendencia', media(recientes), 'media',
        `${sube ? 'Subió' : 'Bajó'} ${Math.round(Math.abs(cambio) * 100)} % frente a los 3 meses anteriores: se promedian los últimos 3.`);
    }
  }
  const med = mediana(valores), min = Math.min(...valores), max = Math.max(...valores);
  const atipicos = gastados.filter((h) => h.ejecutado > med * 1.5).map((h) => nombreMes(h.clave));
  return res('variable', med, atipicos.length || max - min > med * 0.6 ? 'baja' : 'media',
    `Varía entre ${cop(min)} y ${cop(max)}: se toma el valor del medio (mediana)${atipicos.length ? `; ${atipicos.join(', ')} fue atípico` : ''}.`);
}

/** Valor sugerido de cada mes del año (índice 0 = enero) según cuándo toca pagar el concepto. */
export const sugeridoAnual = (concepto, sug, anio) => Array.from({ length: 12 }, (_, i) =>
  (sug.todos || aplicaEnMes(concepto, anio, i + 1) ? sug.monto : 0));

/**
 * Valor y origen de un mes del plan. Prioridad: fijo/pasado/inactivo, quitado «en cero», celda escrita a mano,
 * cambio de fila (`valor` y/o `pct` desde el mes `desde`, siempre sobre lo sugerido), lo ya guardado y lo sugerido.
 * fila: { fija, sugerido: [12], meses: [{ mes, pasado, activo, ajuste, previsto, ejecutado }] }
 * cambio: { celdas: {mes: valor}, valor, pct, desde }
 */
export function valorMes(fila, i, cambio = {}, quitado = null) {
  const m = fila.meses[i];
  if (m.pasado) return { valor: m.ejecutado, origen: 'pasado' };
  if (!m.activo) return { valor: 0, origen: 'inactivo' };
  if (fila.fija) return { valor: m.previsto, origen: 'fijo' };
  if (quitado === 'cero') return { valor: 0, origen: 'manual' };
  if (quitado === 'ignorar') return { valor: m.previsto, origen: 'guardado' };
  const celda = cambio.celdas?.[m.mes];
  if (celda !== undefined) return { valor: celda, origen: 'manual' };
  const porFila = (cambio.valor !== undefined || cambio.pct) && m.mes >= (cambio.desde || 1);
  if (porFila) {
    // un valor mensual va en los meses en que toca (si la sugerencia está en cero todo el año, en todos)
    const toca = fila.sugerido[i] > 0 || fila.sugerido.every((v) => !v);
    const sobre = cambio.valor === undefined ? fila.sugerido[i] : toca ? cambio.valor : 0;
    return { valor: Math.max(0, Math.round(sobre * (1 + (cambio.pct || 0) / 100))), origen: 'manual' };
  }
  if (m.ajuste !== null && m.ajuste !== undefined) return { valor: m.ajuste, origen: 'guardado' };
  return { valor: fila.sugerido[i], origen: 'sugerido' };
}

/** Totales por mes: gastos (incluido ahorro), ingresos y lo que sobra o falta. */
export function totalesPlan(filas, ingresos, cambios = new Map(), quitados = new Map()) {
  const gastos = Array(12).fill(0);
  for (const f of filas) {
    // un «ignorar» sigue sumando lo que ya tiene presupuestado
    for (let i = 0; i < 12; i++) gastos[i] += valorMes(f, i, cambios.get(f.id), quitados.get(f.id)).valor;
  }
  return { gastos, sobra: gastos.map((g, i) => ingresos[i].valor - g) };
}

/** Lo que hay que escribir en la tabla de ajustes: meses no pasados de conceptos no fijos ni ignorados. */
export function cambiosAGuardar(filas, cambios = new Map(), quitados = new Map()) {
  const out = [];
  for (const f of filas) {
    if (f.fija || quitados.get(f.id) === 'ignorar') continue;
    f.meses.forEach((m, i) => {
      if (m.pasado || !m.activo) return;
      const { valor } = valorMes(f, i, cambios.get(f.id), quitados.get(f.id));
      // un 0 sobre un mes que ya era 0 no necesita ajuste
      if (valor === m.previsto && valor === 0) return;
      if (valor !== m.ajuste) out.push({ anio: Number(f.anio), mes: m.mes, concepto_id: f.id, monto: valor, clave: claveMes(f.anio, m.mes) });
    });
  }
  return out;
}
