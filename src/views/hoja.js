// Mini hoja de cálculo: fórmulas básicas, negrita y colores. Varias hojas, guardadas en la base (tabla `hojas`).
import * as repo from '../repo.js';
import { isReadonly } from '../db.js';
import { esc, el, formulario, confirmar, intentar } from '../ui.js';
import { crearHoja, colNombre, refDe, mostrar, textoParaCopiar, resumenRango, parsearTabulado, MAX_FILAS, MAX_COLS } from '../hoja.js';

const FONDOS = ['#fde68a', '#bbf7d0', '#bfdbfe', '#fecaca', '#e9d5ff', '#e5e7eb'];
const TEXTOS = ['#b91c1c', '#15803d', '#1d4ed8', '#7e22ce', '#111827'];

// Estado que sobrevive a los re-renders (selección, hoja abierta, deshacer).
let actualId = null;
let sel = { a: { f: 0, c: 0 }, b: { f: 0, c: 0 } };   // a = ancla, b = celda activa (extremo)
let deshacer = [];
let guardado = null;                                   // temporizador del guardado diferido
let pendiente = null;                                  // { id, nombre, datos } esperando guardarse

const rango = () => ({ f1: Math.min(sel.a.f, sel.b.f), f2: Math.max(sel.a.f, sel.b.f), c1: Math.min(sel.a.c, sel.b.c), c2: Math.max(sel.a.c, sel.b.c) });

function volcar() {
  clearTimeout(guardado); guardado = null;
  if (!pendiente) return;
  const p = pendiente; pendiente = null;
  try { repo.guardarHoja(p); } catch { /* solo lectura: no se guarda */ }
}
const programar = (h) => { pendiente = { id: h.id, nombre: h.nombre, datos: h.datos }; clearTimeout(guardado); guardado = setTimeout(volcar, 400); };

export default {
  titulo: 'Hoja de cálculo',
  icono: '📊',
  render(main, { rerender }) {
    volcar();
    let lista = repo.hojas();
    if (!lista.length && !isReadonly()) { actualId = repo.guardarHoja({ nombre: 'Hoja 1', datos: { filas: 40, cols: 10, celdas: {} } }); lista = repo.hojas(); }
    if (!lista.length) { main.replaceChildren(el('<div class="card"><p class="muted">Aún no hay hojas y estás en modo solo lectura.</p></div>')); return; }
    if (!lista.some((h) => h.id === actualId)) { actualId = lista[0].id; deshacer = []; }
    const h = repo.hoja(actualId);
    const d = h.datos;
    const lectura = isReadonly();

    const node = el(`<div class="hoja-vista">
      <div class="hoja-barra">
        <select id="h-sel" aria-label="Hoja">${lista.map((x) => `<option value="${x.id}" ${x.id === h.id ? 'selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select>
        <button class="link" data-edit id="h-nueva">+ Nueva</button><button class="link" data-edit id="h-ren">Renombrar</button><button class="link danger" data-edit id="h-del">Eliminar</button>
        <span class="hoja-sep"></span>
        <button class="icon" data-edit id="h-b" title="Negrita (Ctrl B)"><b>B</b></button>
        <span class="hoja-pal" title="Color de fondo">🎨${FONDOS.map((c) => `<button class="sw" data-edit data-fondo="${c}" style="background:${c}" aria-label="Fondo ${c}"></button>`).join('')}<button class="sw nada" data-edit data-fondo="" title="Sin fondo">∅</button></span>
        <span class="hoja-pal" title="Color del texto">A${TEXTOS.map((c) => `<button class="sw" data-edit data-texto="${c}" style="background:${c}" aria-label="Texto ${c}"></button>`).join('')}<button class="sw nada" data-edit data-texto="" title="Texto normal">∅</button></span>
        <span class="hoja-sep"></span>
        <button class="link" data-edit id="h-undo" title="Deshacer (Ctrl Z)">↶ Deshacer</button>
        <button class="link" data-edit id="h-fila">+ Fila</button><button class="link" data-edit id="h-col">+ Columna</button>
      </div>
      <div class="hoja-formula"><span class="hoja-ref" id="h-ref">A1</span><input id="h-in" data-edit autocomplete="off" placeholder="Escribe un valor o una fórmula: =SUMA(A1:A5), =B2*1.200.000 …" aria-label="Contenido de la celda"></div>
      <div class="hoja-scroll" data-nocopiar data-norerender tabindex="0" id="h-grid" aria-label="Hoja de cálculo"></div>
      <div class="hoja-estado" id="h-estado"></div>
      <p class="muted hoja-ayuda">Fórmulas: <code>=A1+B2*3</code>, <code>=SUMA(A1:A5)</code>, <code>PROMEDIO</code>, <code>MIN</code>, <code>MAX</code>, <code>CONTAR</code>, <code>REDONDEAR(x;2)</code>, <code>%</code> y <code>^</code>. Números como en el resto de la app (punto = miles, coma = decimal); separa argumentos con <code>;</code>. <b>Al escribir una fórmula, haz clic en una celda (o arrastra sobre varias) para insertar su referencia</b>, por ejemplo <code>=</code> clic en A1, <code>+</code>, clic en A2. Selecciona varias celdas arrastrando o con Shift; copia (Ctrl C) y pega desde/hacia Excel.</p>
    </div>`);

    // --- Datos y cálculo ---
    const celdas = d.celdas;
    let motor = crearHoja(celdas);
    const crudo = (f, c) => celdas[refDe(f, c)]?.v ?? '';
    const fmt = (f, c) => celdas[refDe(f, c)] ?? {};

    // --- Tabla ---
    const grid = node.querySelector('#h-grid');
    const encabezado = `<tr><th class="esq"></th>${Array.from({ length: d.cols }, (_, c) => `<th data-col="${c}">${colNombre(c)}</th>`).join('')}</tr>`;
    const cuerpo = Array.from({ length: d.filas }, (_, f) => `<tr><th data-fila="${f}">${f + 1}</th>${Array.from({ length: d.cols }, (_, c) => `<td data-f="${f}" data-c="${c}"></td>`).join('')}</tr>`).join('');
    grid.innerHTML = `<table class="hoja"><thead>${encabezado}</thead><tbody>${cuerpo}</tbody></table>`;
    const tds = Array.from({ length: d.filas }, (_, f) => Array.from({ length: d.cols }, (_, c) => grid.querySelector(`td[data-f="${f}"][data-c="${c}"]`)));
    const inFormula = node.querySelector('#h-in'), refEl = node.querySelector('#h-ref'), estado = node.querySelector('#h-estado');

    const pintarCelda = (f, c) => {
      const td = tds[f]?.[c];
      if (!td || td.querySelector('input')) return;
      const v = motor.valor(refDe(f, c)), x = fmt(f, c);
      td.textContent = mostrar(v);
      td.classList.toggle('num', typeof v === 'number');
      td.classList.toggle('error', !!v && typeof v === 'object');
      td.style.background = x.bg || '';
      td.style.color = x.fg || (x.bg ? '#141a2e' : '');
      td.style.fontWeight = x.b ? '700' : '';
    };
    const pintarTodo = () => { for (let f = 0; f < d.filas; f++) for (let c = 0; c < d.cols; c++) pintarCelda(f, c); };
    const pintarSeleccion = () => {
      const r = rango();
      for (let f = 0; f < d.filas; f++) for (let c = 0; c < d.cols; c++) {
        const td = tds[f][c], dentro = f >= r.f1 && f <= r.f2 && c >= r.c1 && c <= r.c2;
        td.classList.toggle('sel', dentro);
        td.classList.toggle('act', f === sel.b.f && c === sel.b.c);
      }
      refEl.textContent = refDe(sel.b.f, sel.b.c);
      if (document.activeElement !== inFormula) inFormula.value = crudo(sel.b.f, sel.b.c);
      const multi = r.f1 !== r.f2 || r.c1 !== r.c2;
      const rs = multi ? resumenRango(motor, { f: r.f1, c: r.c1 }, { f: r.f2, c: r.c2 }) : null;
      estado.innerHTML = rs && rs.n > 0
        ? `<span>Suma: <b>${mostrar(rs.suma)}</b></span><span>Promedio: <b>${mostrar(rs.promedio)}</b></span><span>Cuenta: <b>${rs.n}</b></span>`
        : '<span class="muted">Clic para elegir una celda · doble clic o Enter para escribir</span>';
      tds[sel.b.f]?.[sel.b.c]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };

    // --- Cambios (con deshacer y guardado diferido) ---
    const foto = () => { deshacer.push(JSON.stringify(celdas)); if (deshacer.length > 50) deshacer.shift(); };
    const cambiado = () => { motor = crearHoja(celdas); programar(h); pintarTodo(); pintarSeleccion(); };
    const poner = (f, c, texto) => {
      const k = refDe(f, c), { v: _viejo, ...x } = celdas[k] ?? {};
      if (texto !== '') x.v = texto;
      if (Object.keys(x).length) celdas[k] = x; else delete celdas[k];
    };
    const editable = () => !isReadonly();
    const fijar = (f, c, texto) => { if (!editable() || crudo(f, c) === texto) return; foto(); poner(f, c, texto); cambiado(); };
    const formatear = (fn) => {
      if (!editable()) return;
      foto();
      const r = rango();
      for (let f = r.f1; f <= r.f2; f++) for (let c = r.c1; c <= r.c2; c++) {
        const k = refDe(f, c), x = { ...(celdas[k] ?? {}) };
        fn(x);
        for (const p of ['b', 'bg', 'fg']) if (!x[p]) delete x[p];
        if (Object.keys(x).length) celdas[k] = x; else delete celdas[k];
      }
      cambiado();
    };
    const limpiar = () => {
      if (!editable()) return;
      foto();
      const r = rango();
      for (let f = r.f1; f <= r.f2; f++) for (let c = r.c1; c <= r.c2; c++) poner(f, c, '');
      cambiado();
    };

    // --- Selección y teclado ---
    const ir = (f, c, extender = false) => {
      f = Math.max(0, Math.min(d.filas - 1, f)); c = Math.max(0, Math.min(d.cols - 1, c));
      sel = extender ? { a: sel.a, b: { f, c } } : { a: { f, c }, b: { f, c } };
      pintarSeleccion();
    };
    const textoRango = () => {
      const r = rango(), filas = [];
      for (let f = r.f1; f <= r.f2; f++) filas.push(Array.from({ length: r.c2 - r.c1 + 1 }, (_, i) => textoParaCopiar(motor.valor(refDe(f, r.c1 + i)))).join('\t'));
      return filas.join('\n');
    };

    let editando = null;   // { f, c } mientras hay un input dentro de la celda
    const cerrarEdicion = (guardar, mover = null) => {
      if (!editando) return;
      const { f, c } = editando, inp = tds[f][c].querySelector('input');
      editando = null; punto = null; limpiarMarcas();
      const texto = inp ? inp.value : crudo(f, c);
      tds[f][c].textContent = '';
      if (guardar) fijar(f, c, texto.trim() === '' ? '' : texto);
      pintarCelda(f, c);
      if (mover) ir(sel.b.f + mover[0], sel.b.c + mover[1]);
      grid.focus({ preventScroll: true });
    };
    const editar = (f, c, inicial = null) => {
      if (!editable() || editando) return;
      editando = { f, c };
      const td = tds[f][c];
      td.textContent = '';
      const inp = Object.assign(document.createElement('input'), { className: 'hoja-edit', value: inicial ?? crudo(f, c) });
      inp.setAttribute('autocomplete', 'off');
      td.appendChild(inp);
      inp.focus();
      if (inicial === null) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); cerrarEdicion(true, [e.shiftKey ? -1 : 1, 0]); }
        else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); cerrarEdicion(true, [0, e.shiftKey ? -1 : 1]); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cerrarEdicion(false); }
        else e.stopPropagation();
      };
      inp.onblur = () => cerrarEdicion(true);
      inp.oninput = () => { punto = null; if (document.activeElement === inp) inFormula.value = inp.value; };
    };

    // --- Apuntar y hacer clic: con una fórmula en edición, un clic (o arrastre) en una celda inserta su referencia ---
    let punto = null;   // última referencia insertada { inp, ini, fin }: otro clic la reemplaza, como en Excel
    const marcadas = [];
    const limpiarMarcas = () => { marcadas.splice(0).forEach((td) => td.classList.remove('ref')); };
    const marcar = (a, b) => {
      limpiarMarcas();
      for (let f = Math.min(a.f, b.f); f <= Math.max(a.f, b.f); f++) for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) { tds[f][c].classList.add('ref'); marcadas.push(tds[f][c]); }
    };
    /** El campo donde se está escribiendo una fórmula (la celda o la barra de fórmulas), o null. */
    const editorFormula = () => {
      const inp = editando ? tds[editando.f][editando.c].querySelector('input') : document.activeElement === inFormula ? inFormula : null;
      return inp && inp.value.trim().startsWith('=') ? inp : null;
    };
    const puedeApuntar = (inp) => {
      if (punto && punto.inp === inp && inp.selectionStart === punto.fin && inp.selectionEnd === punto.fin) return true;
      const antes = inp.value.slice(0, inp.selectionStart).trimEnd();
      return antes !== '' && '=+-*/(;,^'.includes(antes.at(-1));   // tras un operador, paréntesis o «;» toca una referencia
    };
    const ponerRef = (inp, texto, reemplazar) => {
      const ini = reemplazar ? punto.ini : inp.selectionStart, fin = reemplazar ? punto.fin : inp.selectionEnd;
      inp.value = inp.value.slice(0, ini) + texto + inp.value.slice(fin);
      const nuevoFin = ini + texto.length;
      inp.setSelectionRange(nuevoFin, nuevoFin);
      punto = { inp, ini, fin: nuevoFin };
      if (inp !== inFormula) inFormula.value = inp.value; else if (editando) tds[editando.f][editando.c].querySelector('input').value = inp.value;
    };
    const apuntar = (inp, td) => {
      const a = { f: Number(td.dataset.f), c: Number(td.dataset.c) };
      const texto = (b) => (a.f === b.f && a.c === b.c ? refDe(a.f, a.c) : `${refDe(Math.min(a.f, b.f), Math.min(a.c, b.c))}:${refDe(Math.max(a.f, b.f), Math.max(a.c, b.c))}`);
      ponerRef(inp, texto(a), !!(punto && punto.inp === inp && inp.selectionStart === punto.fin));
      marcar(a, a);
      const mover = (ev) => {
        const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('td');
        if (!t || !grid.contains(t)) return;
        const b = { f: Number(t.dataset.f), c: Number(t.dataset.c) };
        ponerRef(inp, texto(b), true);
        marcar(a, b);
      };
      const soltar = () => { window.removeEventListener('mousemove', mover); window.removeEventListener('mouseup', soltar); };
      window.addEventListener('mousemove', mover); window.addEventListener('mouseup', soltar);
    };

    grid.addEventListener('mousedown', (e) => {
      const td = e.target.closest('td'), th = e.target.closest('th');
      if (td && td.querySelector('input')) return;
      const fe = td ? editorFormula() : null;
      if (fe && puedeApuntar(fe)) { e.preventDefault(); apuntar(fe, td); return; }   // sigue escribiendo la fórmula, sin cambiar de celda
      if (editando) cerrarEdicion(true);
      if (td) {
        e.preventDefault();
        const f = Number(td.dataset.f), c = Number(td.dataset.c);
        ir(f, c, e.shiftKey);
        grid.focus({ preventScroll: true });
        const mover = (ev) => { const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('td'); if (t && grid.contains(t)) ir(Number(t.dataset.f), Number(t.dataset.c), true); };
        const soltar = () => { window.removeEventListener('mousemove', mover); window.removeEventListener('mouseup', soltar); };
        window.addEventListener('mousemove', mover); window.addEventListener('mouseup', soltar);
      } else if (th?.dataset.col !== undefined) {
        e.preventDefault(); const c = Number(th.dataset.col);
        sel = { a: { f: 0, c }, b: { f: d.filas - 1, c } }; pintarSeleccion(); grid.focus({ preventScroll: true });
      } else if (th?.dataset.fila !== undefined) {
        e.preventDefault(); const f = Number(th.dataset.fila);
        sel = { a: { f, c: 0 }, b: { f, c: d.cols - 1 } }; pintarSeleccion(); grid.focus({ preventScroll: true });
      }
    });
    grid.addEventListener('dblclick', (e) => { const td = e.target.closest('td'); if (td && !td.querySelector('input')) editar(Number(td.dataset.f), Number(td.dataset.c)); });

    grid.addEventListener('keydown', (e) => {
      if (editando) return;
      const mod = e.ctrlKey || e.metaKey, { b } = sel;
      const flechas = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
      if (flechas[e.key]) { e.preventDefault(); ir(b.f + flechas[e.key][0], b.c + flechas[e.key][1], e.shiftKey); }
      else if (e.key === 'Tab') { e.preventDefault(); ir(b.f, b.c + (e.shiftKey ? -1 : 1)); }
      else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); editar(b.f, b.c); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); limpiar(); }
      else if (e.key === 'Home') { e.preventDefault(); ir(b.f, 0, e.shiftKey); }
      else if (e.key === 'End') { e.preventDefault(); ir(b.f, d.cols - 1, e.shiftKey); }
      else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); node.querySelector('#h-b').click(); }
      else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); node.querySelector('#h-undo').click(); }
      else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); sel = { a: { f: 0, c: 0 }, b: { f: d.filas - 1, c: d.cols - 1 } }; pintarSeleccion(); }
      else if (!mod && !e.altKey && e.key.length === 1) { e.preventDefault(); editar(b.f, b.c, e.key); }
    });
    grid.addEventListener('copy', (e) => { e.preventDefault(); e.clipboardData.setData('text/plain', textoRango()); });
    grid.addEventListener('cut', (e) => { e.preventDefault(); e.clipboardData.setData('text/plain', textoRango()); limpiar(); });
    grid.addEventListener('paste', (e) => {
      if (editando || !editable()) return;
      e.preventDefault();
      const filas = parsearTabulado(e.clipboardData.getData('text/plain'));
      const { f1, c1 } = rango();
      if (f1 + filas.length > MAX_FILAS || c1 + Math.max(...filas.map((x) => x.length)) > MAX_COLS) return;
      foto();
      // la hoja crece si lo pegado no cabe
      d.filas = Math.max(d.filas, f1 + filas.length); d.cols = Math.max(d.cols, c1 + Math.max(...filas.map((x) => x.length)));
      filas.forEach((fila, i) => fila.forEach((t, j) => poner(f1 + i, c1 + j, t.trim())));
      programar(h); volcar(); rerender();
    });

    // barra de fórmula = otra forma de editar la celda activa
    inFormula.oninput = () => { punto = null; };
    inFormula.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); fijar(sel.b.f, sel.b.c, inFormula.value.trim()); grid.focus({ preventScroll: true }); ir(sel.b.f + 1, sel.b.c); }
      else if (e.key === 'Escape') { inFormula.value = crudo(sel.b.f, sel.b.c); grid.focus({ preventScroll: true }); }
    };
    inFormula.onblur = () => { punto = null; limpiarMarcas(); if (inFormula.value.trim() !== crudo(sel.b.f, sel.b.c)) fijar(sel.b.f, sel.b.c, inFormula.value.trim()); };

    // --- Formato ---
    node.querySelector('#h-b').onclick = () => { const r = rango(); const todos = (() => { for (let f = r.f1; f <= r.f2; f++) for (let c = r.c1; c <= r.c2; c++) if (!fmt(f, c).b) return false; return true; })(); formatear((x) => { x.b = !todos; }); grid.focus({ preventScroll: true }); };
    node.querySelectorAll('[data-fondo]').forEach((b) => (b.onclick = () => { formatear((x) => { x.bg = b.dataset.fondo; }); grid.focus({ preventScroll: true }); }));
    node.querySelectorAll('[data-texto]').forEach((b) => (b.onclick = () => { formatear((x) => { x.fg = b.dataset.texto; }); grid.focus({ preventScroll: true }); }));
    node.querySelector('#h-undo').onclick = () => {
      const ant = deshacer.pop();
      if (!ant || !editable()) return;
      for (const k of Object.keys(celdas)) delete celdas[k];
      Object.assign(celdas, JSON.parse(ant));
      cambiado();
      grid.focus({ preventScroll: true });
    };
    node.querySelector('#h-fila').onclick = () => { if (d.filas >= MAX_FILAS) return; d.filas = Math.min(MAX_FILAS, d.filas + 10); programar(h); volcar(); rerender(); };
    node.querySelector('#h-col').onclick = () => { if (d.cols >= MAX_COLS) return; d.cols += 1; programar(h); volcar(); rerender(); };

    // --- Hojas ---
    node.querySelector('#h-sel').onchange = (e) => { volcar(); actualId = Number(e.target.value); deshacer = []; sel = { a: { f: 0, c: 0 }, b: { f: 0, c: 0 } }; rerender(); };
    node.querySelector('#h-nueva').onclick = async () => {
      const v = await formulario({ titulo: 'Nueva hoja', campos: [{ name: 'nombre', label: 'Nombre', type: 'text', value: `Hoja ${lista.length + 1}`, required: true }] });
      if (v) intentar(() => { actualId = repo.guardarHoja({ nombre: v.nombre, datos: { filas: 40, cols: 10, celdas: {} } }); deshacer = []; sel = { a: { f: 0, c: 0 }, b: { f: 0, c: 0 } }; rerender(); });
    };
    node.querySelector('#h-ren').onclick = async () => {
      const v = await formulario({ titulo: 'Renombrar hoja', campos: [{ name: 'nombre', label: 'Nombre', type: 'text', value: h.nombre, required: true }] });
      if (v) intentar(() => { volcar(); repo.guardarHoja({ id: h.id, nombre: v.nombre }); rerender(); });
    };
    node.querySelector('#h-del').onclick = async () => {
      if (await confirmar(`¿Eliminar la hoja «${h.nombre}» y todo lo que tiene? No se puede deshacer.`, 'Eliminar')) intentar(() => { pendiente = null; repo.eliminarHoja(h.id); actualId = null; rerender(); });
    };

    if (lectura) inFormula.readOnly = true;
    pintarTodo();
    pintarSeleccion();
    main.replaceChildren(node);
    // al volver a pintar (p. ej. tras guardar) se conserva el foco en la hoja
    if (document.activeElement === document.body) grid.focus({ preventScroll: true });
  },
};
