// Clic en cualquier cifra de la app = se copia al portapapeles (sin símbolo ni separador de miles), lista para
// pegarla en la calculadora o en Excel. Un solo oyente delegado en el documento: no hace falta marcar cada vista.
import { parseMonto } from './calc.js';

/** Texto que parece una cifra: «$ 1.234.567», «-45.000», «28,59 %», «1234». */
const CIFRA = /^[-−]?\s*\$?\s*[-−]?\s*\d[\d.,]*\s*%?$/;
/** Zonas donde un clic tiene otro significado (o que ya gestionan su propio copiado). */
const NO_COPIAR = 'input, textarea, select, button, a, label, summary, th, [data-abrir], [data-nocopiar], [contenteditable="true"]';

const decimal = (() => { try { return (1.5).toLocaleString(navigator.language).includes(',') ? ',' : '.'; } catch { return ','; } })();

/** Número a copiar (o null si el texto no es una cifra): entero sin miles; decimales con el separador del navegador. */
export function valorACopiar(texto) {
  const t = String(texto ?? '').trim();
  if (!CIFRA.test(t)) return null;
  const neg = /^[-−]/.test(t) || /\$\s*[-−]/.test(t);
  const n = parseMonto(t.replace(/[%$−-]/g, ''));
  if (!Number.isFinite(n)) return null;
  return (neg ? '-' : '') + String(Math.abs(n)).replace('.', decimal);
}

const candidato = (nodo) => {
  const e = nodo?.nodeType === 1 ? nodo : nodo?.parentElement;
  if (!e || e.closest(NO_COPIAR) || e.children.length > 0) return null;
  const v = valorACopiar(e.textContent);
  return v === null ? null : { e, v };
};

let aviso = null, temporizador = null;
function avisar(texto) {
  aviso ??= Object.assign(document.createElement('div'), { className: 'toast-copiado', role: 'status' });
  aviso.textContent = texto;
  (document.querySelector('dialog[open]') ?? document.body).appendChild(aviso);
  clearTimeout(temporizador);
  temporizador = setTimeout(() => aviso.remove(), 1400);
}

async function copiar(texto) {
  try { await navigator.clipboard.writeText(texto); return true; }
  catch {
    const t = Object.assign(document.createElement('textarea'), { value: texto });
    t.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(t); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* sin permiso */ }
    t.remove();
    return ok;
  }
}

export function activarCopiado() {
  document.addEventListener('mouseover', (ev) => {
    const c = candidato(ev.target);
    if (c && !c.e.classList.contains('copiable')) { c.e.classList.add('copiable'); if (!c.e.title) c.e.title = 'Clic para copiar'; }
  });
  document.addEventListener('click', async (ev) => {
    if (String(window.getSelection?.() ?? '')) return;   // si están seleccionando texto, no se interfiere
    const c = candidato(ev.target);
    if (c && await copiar(c.v)) avisar(`Copiado: ${c.v}`);
  });
}
