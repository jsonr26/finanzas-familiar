// «Planear año» (dentro de Presupuesto): presupuesto anual sugerido a partir de lo registrado, ajustable antes de guardarlo.
import * as repo from '../repo.js';
import { MESES, cop, parseMonto, hoyISO, coincide, esExpresion, evaluarExpresion, formatoDinero } from '../calc.js';
import { esc, el, formulario, confirmar, alerta, intentar } from '../ui.js';
import { valorMes, totalesPlan, cambiosAGuardar } from '../planAnual.js';
import { crearXLSX } from '../excel.js';

const CORTOS = MESES.map((m) => m.slice(0, 3));
const num = (n) => formatoDinero(Math.round(n));

// El borrador vive aquí para sobrevivir a los re-render; se pierde al recargar la página o al aplicar.
let anio = null;
let nMeses = 6;
const cambios = new Map();  // concepto_id → { celdas, valor, pct, desde }
const quitados = new Map(); // concepto_id → 'cero' | 'ignorar'
const marcados = new Set();
let filtro = '';
const scroll = { left: 0, top: 0 }; // posición de la tabla entre re-render

const limpiar = () => { cambios.clear(); quitados.clear(); marcados.clear(); };
const hayBorrador = () => cambios.size > 0 || quitados.size > 0;
const anioPorDefecto = () => { const h = hoyISO(); return Number(h.slice(0, 4)) + (Number(h.slice(5, 7)) >= 10 ? 1 : 0); };

const monto = (texto) => {
  const t = String(texto).trim();
  const n = !t ? 0 : esExpresion(t) ? evaluarExpresion(t) : parseMonto(t);
  if (!Number.isFinite(n) || n < 0) throw new Error('El monto debe ser un número válido (0 o mayor).');
  return n;
};
const porcentaje = (texto) => {
  const n = Number(String(texto || 0).trim().replace('%', '').replace(',', '.'));
  if (!Number.isFinite(n) || n < -100) throw new Error('El porcentaje debe ser un número (por ejemplo 8 o -5).');
  return n;
};
const OPCIONES_DESDE = MESES.map((m, i) => [i + 1, m]);

/** Cambio de fila (valor mensual y/o %) desde un mes: reemplaza las celdas escritas a mano de esos meses. */
function aplicarAFila(id, { valor, pct, desde }) {
  const celdas = Object.fromEntries(Object.entries(cambios.get(id)?.celdas ?? {}).filter(([m]) => Number(m) < desde));
  cambios.set(id, { celdas, valor, pct, desde });
}

async function detalle(f, repintar) {
  const c = cambios.get(f.id) ?? {};
  const s = f.sugerencia;
  const historial = f.historia.map((h) => `${CORTOS[Number(h.clave.slice(5)) - 1]} ${h.clave.slice(2, 4)}: <b>${cop(h.ejecutado)}</b>`).join(' · ');
  const v = await formulario({
    titulo: f.nombre,
    textoOk: f.fija ? 'Cerrar' : 'Aplicar a la fila',
    campos: f.fija ? [] : [
      { name: 'valor', label: 'Valor mensual (vacío = el sugerido)', type: 'money', value: c.valor ?? '', placeholder: `Sugerido: ${cop(s.monto)}` },
      { name: 'pct', label: 'Aumentar o bajar %', type: 'decimal', value: c.pct || '', placeholder: '0' },
      { name: 'desde', label: 'Desde', type: 'select', options: OPCIONES_DESDE, value: c.desde ?? 1 },
    ],
    extra: `<p>${esc(s.motivo)}</p><p class="muted">Confianza ${esc(s.confianza)}.${s.aviso ? ` ${esc(s.aviso)}` : ''}</p>
      ${historial ? `<p class="muted">Gastado: ${historial}</p>` : ''}`,
  });
  if (!v || f.fija) return;
  await intentar(() => {
    const valor = String(v.valor).trim() ? monto(v.valor) : undefined;
    const pct = porcentaje(v.pct);
    if (valor === undefined && !pct) cambios.delete(f.id);
    else aplicarAFila(f.id, { valor, pct, desde: Number(v.desde) });
    repintar();
  });
}

async function aumentar(filas, repintar) {
  const grupos = [...new Set(filas.map((f) => f.grupo))];
  const elegidas = filas.filter((f) => !f.fija && marcados.has(f.id));
  const v = await formulario({
    titulo: 'Aumentar o bajar %',
    textoOk: 'Aplicar',
    campos: [
      { name: 'pct', label: 'Porcentaje', type: 'decimal', required: true, placeholder: 'Por ejemplo 8 o -5' },
      { name: 'alcance', label: 'A qué conceptos', type: 'select', options: [['todo', 'Todos'],
        ...(elegidas.length ? [['marcados', `Los marcados (${elegidas.length})`]] : []),
        ...grupos.map((g) => [`g:${g}`, `Grupo ${g || 'Sin grupo'}`])], value: elegidas.length ? 'marcados' : 'todo' },
      { name: 'desde', label: 'Desde', type: 'select', options: OPCIONES_DESDE, value: 1 },
    ],
    extra: '<p class="muted">Se calcula sobre lo sugerido, así que repetirlo no acumula. Las cuotas no cambian.</p>',
  });
  if (!v) return;
  await intentar(() => {
    const pct = porcentaje(v.pct);
    for (const f of filas) {
      if (f.fija || quitados.has(f.id)) continue;
      if (v.alcance === 'marcados' && !marcados.has(f.id)) continue;
      if (v.alcance.startsWith('g:') && f.grupo !== v.alcance.slice(2)) continue;
      aplicarAFila(f.id, { valor: cambios.get(f.id)?.valor, pct, desde: Number(v.desde) });
    }
    repintar();
  });
}

async function quitar(lista, repintar) {
  if (!lista.length) return;
  const editables = lista.filter((f) => !f.fija);
  let modo = 'ignorar';
  if (editables.length) {
    const v = await formulario({
      titulo: lista.length === 1 ? `Quitar «${lista[0].nombre}»` : `Quitar ${lista.length} conceptos`,
      textoOk: 'Quitar',
      campos: [{ name: 'modo', label: 'Qué hacer al aplicar', type: 'select', value: 'cero', options: [
        ['cero', 'No presupuestar (queda en 0 todo el año)'], ['ignorar', 'Ignorar la sugerencia (no cambia nada)']] }],
      extra: `<p class="muted">El concepto y sus registros no se borran.${editables.length < lista.length ? ' Las cuotas solo se ocultan: siguen sumando.' : ''}</p>`,
    });
    if (!v) return;
    modo = v.modo;
  } else if (!await confirmar('Las cuotas no se pueden dejar en 0 porque la deuda sigue. ¿Ocultar de la lista? Seguirán sumando en los totales.', 'Ocultar')) return;
  for (const f of lista) { quitados.set(f.id, f.fija ? 'ignorar' : modo); marcados.delete(f.id); }
  repintar();
}

function descargar(datos) {
  const columnas = [{ titulo: 'Concepto', tipo: 'texto', ancho: 28 }, { titulo: 'Grupo', tipo: 'texto' },
    ...MESES.map((m) => ({ titulo: m, tipo: 'dinero', ancho: 13 })), { titulo: 'Año', tipo: 'dinero' }, { titulo: 'Motivo', tipo: 'texto', ancho: 70 }];
  const suma = (l) => l.reduce((s, v) => s + v, 0);
  const fila = (nombre, grupo, valores, motivo = '') => [nombre, grupo, ...valores, suma(valores), motivo];
  const { gastos, sobra } = totalesPlan(datos.filas, datos.ingresos, cambios, quitados);
  const filas = [
    ...datos.filas.filter((f) => !quitados.has(f.id) || f.fija).map((f) => fila(f.nombre, f.grupo,
      f.meses.map((_, i) => valorMes(f, i, cambios.get(f.id), quitados.get(f.id)).valor), f.sugerencia.motivo)),
    fila('Total gastos y ahorro', '', gastos),
    fila('Ingresos netos', '', datos.ingresos.map((i) => i.valor)),
    fila('Sobra / falta', '', sobra),
  ];
  const url = URL.createObjectURL(new Blob([crearXLSX([{ nombre: `Presupuesto ${datos.anio}`, columnas, filas }])],
    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  Object.assign(document.createElement('a'), { href: url, download: `presupuesto-${datos.anio}.xlsx` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Pinta la pantalla dentro de `main`. `volver` regresa al presupuesto del mes. */
export function renderPlanAnual(main, { rerender, volver }) {
  anio ??= anioPorDefecto();
  const datos = repo.datosPlanAnual(anio, nMeses);
  const { filas } = datos;
  // re-render completo: guardar dispara otro por su cuenta y `main` puede haber quedado fuera de la página
  const repintar = () => rerender();
  const visibles = filas.filter((f) => !quitados.has(f.id));
  const fuera = filas.filter((f) => quitados.has(f.id));
  const actual = Number(hoyISO().slice(0, 4));
  const grupos = [...new Set(visibles.map((f) => f.grupo))];

  const celda = (f, i) => (f.fija || f.meses[i].pasado || !f.meses[i].activo
    ? `<td class="num"><span data-c="${f.id}:${i}"></span></td>`
    : `<td class="num"><input inputmode="decimal" data-c="${f.id}:${i}" aria-label="${esc(f.nombre)} ${MESES[i]}"></td>`);
  const fila = (f) => `<tr data-q="${esc(`${f.grupo} ${f.nombre}`)}">
    <th class="plan-nombre" scope="row"><input type="checkbox" data-marca="${f.id}" ${marcados.has(f.id) ? 'checked' : ''} aria-label="Marcar ${esc(f.nombre)}">
      <button class="icon danger" data-quitar="${f.id}" title="Quitar del plan">✕</button>
      <button class="link" data-detalle="${f.id}" title="${esc(f.sugerencia.motivo)}">${esc(f.nombre)}</button>
      ${f.fija ? '<span class="chip">cuotas</span>' : ''}${f.sugerencia.aviso ? `<span title="${esc(f.sugerencia.aviso)}">⚠️</span>` : ''}${f.sugerencia.confianza === 'baja' ? '<span class="chip" title="Confianza baja">?</span>' : ''}</th>
    ${f.meses.map((_, i) => celda(f, i)).join('')}<td class="num"><b data-total="${f.id}"></b></td></tr>`;
  const totalFila = (clave, texto) => `<tr><th class="plan-nombre" scope="row">${texto}</th>${MESES.map((_, i) => `<td class="num" data-pie="${clave}:${i}"></td>`).join('')}<td class="num" data-pie="${clave}:a"></td></tr>`;

  const node = el(`<div data-norerender>
    <div class="fila">
      <button class="secondary" id="volver">← Presupuesto del mes</button>
      <label>Año <select id="p-anio">${[actual, actual + 1, actual + 2].map((a) => `<option ${a === anio ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
      <label>Analizar <select id="p-meses">${[3, 6, 12].map((n) => `<option value="${n}" ${n === nMeses ? 'selected' : ''}>últimos ${n} meses</option>`).join('')}</select></label>
      <input type="search" id="p-q" placeholder="🔍  Buscar concepto o grupo…" value="${esc(filtro)}">
      <span class="sp"></span>
      <button class="secondary" id="p-pct">Aumentar %</button>
      <button class="secondary" id="p-quitar">Quitar marcados</button>
      <button class="secondary" id="p-restablecer">Restablecer</button>
      <button class="secondary" id="p-excel">Descargar Excel</button>
      <button class="primary" id="p-aplicar" data-edit>Aplicar plan ${anio}</button>
    </div>
    <p class="muted">${datos.historia.length ? `Sugerencias según ${datos.historia.length} ${datos.historia.length === 1 ? 'mes completo registrado' : 'meses completos registrados'}.` : 'Aún no hay meses completos registrados: se usan los montos base.'}
      Haz clic en un concepto para ver el motivo. Nada se guarda hasta «Aplicar».
      <span class="plan-leyenda"><i class="o-sugerido"></i> sugerido <i class="o-manual"></i> cambiado por ti <i class="o-guardado"></i> ya guardado <i class="o-fijo"></i> fijo o pasado</span></p>
    ${filas.length ? `<div class="card plan-scroll"><table class="plan">
      <thead><tr><th class="plan-nombre">Concepto</th>${CORTOS.map((m) => `<th class="num">${m}</th>`).join('')}<th class="num">Año</th></tr></thead>
      ${grupos.map((g) => `<tbody><tr class="plan-grupo"><th class="plan-nombre">${esc(g || 'Sin grupo')}</th>${MESES.map((_, i) => `<td class="num" data-grupo="${esc(g)}" data-i="${i}"></td>`).join('')}<td class="num" data-grupo="${esc(g)}" data-i="a"></td></tr>
        ${visibles.filter((f) => f.grupo === g).map(fila).join('')}</tbody>`).join('')}
      <tfoot>${totalFila('gastos', 'Total gastos y ahorro')}${totalFila('ingresos', `Ingresos netos${datos.ingresos.some((i) => i.estimado) ? ' <span class="chip" title="Sin ingresos presupuestados: promedio de lo recibido">estimado</span>' : ''}`)}${totalFila('sobra', 'Sobra / falta')}</tfoot>
    </table></div>` : '<div class="card"><p class="muted">No hay conceptos de gasto con datos ni presupuesto para este año. Registra movimientos en <b>Mes</b> o define montos en <b>Conceptos</b>.</p></div>'}
    ${fuera.length ? `<section class="card"><h3>Conceptos quitados (${fuera.length})</h3><table><tbody>${fuera.map((f) => `<tr>
      <td>${esc(f.nombre)}</td><td>${quitados.get(f.id) === 'cero' ? 'Quedará en 0' : f.fija ? 'Oculto (sigue sumando)' : 'Sin cambios'}</td>
      <td class="muted">Sugerido ${cop(f.sugerencia.monto || f.sugerido.reduce((s, v) => s + v, 0))}. ${esc(f.sugerencia.motivo)}</td>
      <td class="num"><button class="link" data-restaurar="${f.id}">Restaurar</button></td></tr>`).join('')}</tbody></table></section>` : ''}
  </div>`);

  const porId = new Map(filas.map((f) => [f.id, f]));
  const valor = (f, i) => valorMes(f, i, cambios.get(f.id), quitados.get(f.id));
  const suma = (l) => l.reduce((s, v) => s + v, 0);
  /** Vuelve a escribir cifras y colores sin reconstruir la tabla (no se pierde el foco al pasar de celda). */
  const refrescar = () => {
    for (const nodo of node.querySelectorAll('[data-c]')) {
      const [id, i] = nodo.dataset.c.split(':').map(Number);
      const { valor: v, origen } = valor(porId.get(id), i);
      const texto = origen === 'inactivo' || !v ? '—' : num(v);
      if (nodo.tagName === 'INPUT') { nodo.value = v ? num(v) : ''; nodo.placeholder = '—'; } else nodo.textContent = texto;
      nodo.parentElement.className = `num o-${origen === 'pasado' || origen === 'inactivo' ? 'fijo' : origen}`;
    }
    for (const f of visibles) {
      const b = node.querySelector(`[data-total="${f.id}"]`);
      if (b) b.textContent = num(suma(f.meses.map((_, i) => valor(f, i).valor)));
    }
    for (const g of grupos) {
      const porMes = MESES.map((_, i) => suma(visibles.filter((f) => f.grupo === g).map((f) => valor(f, i).valor)));
      for (const td of node.querySelectorAll('td[data-grupo]')) if (td.dataset.grupo === g) td.textContent = num(td.dataset.i === 'a' ? suma(porMes) : porMes[td.dataset.i]);
    }
    const t = totalesPlan(filas, datos.ingresos, cambios, quitados);
    const series = { gastos: t.gastos, ingresos: datos.ingresos.map((x) => x.valor), sobra: t.sobra };
    for (const td of node.querySelectorAll('[data-pie]')) {
      const [clave, i] = td.dataset.pie.split(':');
      const v = i === 'a' ? suma(series[clave]) : series[clave][i];
      td.textContent = num(v);
      td.classList.toggle('neg', clave === 'sobra' && v < 0);
    }
  };
  const aplicarFiltro = () => {
    for (const tr of node.querySelectorAll('tr[data-q]')) tr.hidden = !coincide(tr.dataset.q, filtro);
    for (const tb of node.querySelectorAll('table.plan tbody')) tb.hidden = ![...tb.querySelectorAll('tr[data-q]')].some((tr) => !tr.hidden);
  };

  node.querySelectorAll('input[data-c]').forEach((inp) => (inp.onchange = () => intentar(() => {
    const [id, i] = inp.dataset.c.split(':').map(Number);
    let v;
    try { v = monto(inp.value); } catch (e) { refrescar(); throw e; }
    const c = cambios.get(id) ?? {};
    cambios.set(id, { ...c, celdas: { ...c.celdas, [i + 1]: v } });
    refrescar();
  })));
  // Enter baja a la celda de abajo, como en una hoja de cálculo
  node.querySelectorAll('input[data-c]').forEach((inp) => (inp.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    const col = inp.dataset.c.split(':')[1];
    const columna = [...node.querySelectorAll('input[data-c]')].filter((x) => x.dataset.c.split(':')[1] === col);
    const sig = columna[columna.indexOf(inp) + 1];
    if (sig) { sig.focus(); sig.select(); } else inp.blur();
  }));
  node.querySelectorAll('[data-detalle]').forEach((b) => (b.onclick = () => detalle(porId.get(Number(b.dataset.detalle)), repintar)));
  node.querySelectorAll('[data-quitar]').forEach((b) => (b.onclick = () => quitar([porId.get(Number(b.dataset.quitar))], repintar)));
  node.querySelectorAll('[data-marca]').forEach((c) => (c.onchange = () => { const id = Number(c.dataset.marca); if (c.checked) marcados.add(id); else marcados.delete(id); }));
  node.querySelectorAll('[data-restaurar]').forEach((b) => (b.onclick = () => { quitados.delete(Number(b.dataset.restaurar)); repintar(); }));
  node.querySelector('#volver').onclick = () => { volver(); rerender(); };
  node.querySelector('#p-anio').onchange = async (e) => {
    const nuevo = Number(e.target.value);
    if (hayBorrador() && !await confirmar('Al cambiar de año se pierden los cambios sin aplicar.', 'Cambiar de año')) { repintar(); return; }
    limpiar(); anio = nuevo; repintar();
  };
  node.querySelector('#p-meses').onchange = (e) => { nMeses = Number(e.target.value); repintar(); };
  node.querySelector('#p-q').addEventListener('input', (e) => { filtro = e.target.value; aplicarFiltro(); });
  node.querySelector('#p-pct').onclick = () => aumentar(filas, repintar);
  node.querySelector('#p-quitar').onclick = () => {
    const lista = visibles.filter((f) => marcados.has(f.id));
    if (lista.length) quitar(lista, repintar); else alerta('Marca primero los conceptos que quieres quitar.');
  };
  node.querySelector('#p-restablecer').onclick = async () => {
    if (hayBorrador() && !await confirmar('¿Descartar los cambios que no has aplicado?', 'Descartar')) return;
    limpiar(); repintar();
  };
  node.querySelector('#p-excel').onclick = () => intentar(() => descargar(datos));
  node.querySelector('#p-aplicar').onclick = async () => {
    const lista = cambiosAGuardar(filas, cambios, quitados);
    if (!lista.length) { alerta('El plan ya está guardado: no hay cambios que aplicar.'); return; }
    const ok = await confirmar(`Se guardará el presupuesto de ${new Set(lista.map((c) => c.concepto_id)).size} conceptos en los meses de ${anio} (${lista.length} valores). El monto base de Conceptos no cambia.`, 'Aplicar');
    if (!ok) return;
    await intentar(() => { repo.guardarPlanAnual(lista); limpiar(); repintar(); });
  };

  refrescar();
  aplicarFiltro();
  main.replaceChildren(node);
  const caja = node.querySelector('.plan-scroll');
  if (!caja) return;
  // en un re-render completo `main` todavía no está en la página: la posición se repone justo después
  const { left, top } = scroll;
  queueMicrotask(() => Object.assign(caja, { scrollLeft: left, scrollTop: top }));
  // el navegador también avisa al quitar la tabla de la página (con posición 0): eso no se anota
  caja.onscroll = () => { if (caja.isConnected) Object.assign(scroll, { left: caja.scrollLeft, top: caja.scrollTop }); };
}
