// Lógica pura de la mini hoja de cálculo (sin DOM ni base de datos).
// Una celda guarda su texto tal como se escribió (`v`); si empieza por «=» es una fórmula. Los números siguen las
// reglas de la app (punto = miles, coma = decimal; «1.5» = decimal). Argumentos de funciones: «;» (o «,» fuera de números).

export const MAX_FILAS = 500;
export const MAX_COLS = 52;

/** 0 → A, 25 → Z, 26 → AA */
export function colNombre(i) {
  let n = i + 1, s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
export const colIndice = (txt) => [...txt.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
export const refDe = (f, c) => `${colNombre(c)}${f + 1}`;
/** «B3» → {f: 2, c: 1}; null si no es una referencia. */
export function parseRef(txt) {
  const m = /^\$?([A-Za-z]{1,2})\$?(\d{1,4})$/.exec(String(txt).trim());
  return m ? { f: Number(m[2]) - 1, c: colIndice(m[1]) } : null;
}

/** Texto de un número tal como se escribe en una celda: coma decimal, sin ruido de coma flotante. */
export const numeroATexto = (n) => String(Math.round(n * 1e10) / 1e10).replace('.', ',');

class ErrorHoja extends Error { constructor(codigo) { super(codigo); this.codigo = codigo; } }

const NUM_TXT = /^[-+]?\s*\$?\s*\d[\d.,]*\s*%?$/;
/** Valor de un texto que no es fórmula: número si lo parece, si no el texto; vacío = null. */
export function valorLiteral(txt) {
  const t = String(txt ?? '').trim();
  if (t === '') return null;
  if (!NUM_TXT.test(t)) return t;
  const pct = t.endsWith('%');
  const n = leerNumero(t.replace(/[%$\s]/g, '').replace(/^\+/, ''));
  return Number.isFinite(n) ? (pct ? n / 100 : n) : t;
}

/** «1.200.000», «1.234,5», «1.5», «1,5» → número (varios puntos o punto + 3 dígitos = miles). */
function leerNumero(s) {
  const neg = s.startsWith('-');
  const t = neg ? s.slice(1) : s;
  let n;
  if (/^\d+(?:\.\d{3})+(?:,\d+)?$/.test(t)) n = Number(t.replace(/\./g, '').replace(',', '.'));
  else if (/^\d+(?:[.,]\d+)?$/.test(t)) n = Number(t.replace(',', '.'));
  else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(t)) n = Number(t.replace(/,/g, ''));
  else n = NaN;
  return neg ? -n : n;
}

const FUNCIONES = {
  SUMA: (v) => v.reduce((a, b) => a + b, 0),
  SUM: (v) => v.reduce((a, b) => a + b, 0),
  PROMEDIO: (v) => { if (!v.length) throw new ErrorHoja('#DIV/0!'); return v.reduce((a, b) => a + b, 0) / v.length; },
  MIN: (v) => (v.length ? Math.min(...v) : 0),
  MAX: (v) => (v.length ? Math.max(...v) : 0),
  CONTAR: (v) => v.length,
  ABS: (v) => Math.abs(v[0] ?? 0),
  REDONDEAR: (v) => { const d = v[1] ?? 0, k = 10 ** d; return Math.round((v[0] ?? 0) * k) / k; },
};
FUNCIONES.AVERAGE = FUNCIONES.PROMEDIO; FUNCIONES.COUNT = FUNCIONES.CONTAR; FUNCIONES.ROUND = FUNCIONES.REDONDEAR;

/**
 * Crea el evaluador de una hoja: `celdas` = { 'A1': { v: 'texto o =fórmula' }, ... }.
 * Devuelve `valor(ref)` → número | texto | null (vacía) | { error: '#REF!' }. Detecta referencias circulares.
 */
export function crearHoja(celdas) {
  const memo = new Map(), enCurso = new Set();

  const evaluarRef = (ref) => {
    const v = valorCelda(ref);
    if (v && typeof v === 'object') throw new ErrorHoja(v.error);
    return v;
  };
  const numeroDe = (v) => {
    if (v === null) return 0;
    if (typeof v === 'number') return v;
    throw new ErrorHoja('#VALOR!');
  };

  function valorCelda(ref) {
    if (memo.has(ref)) return memo.get(ref);
    if (enCurso.has(ref)) return { error: '#CIRCULAR!' };
    const crudo = celdas[ref]?.v;
    let r;
    if (typeof crudo === 'string' && crudo.trim().startsWith('=')) {
      enCurso.add(ref);
      try { r = evaluarFormula(crudo.trim().slice(1)); }
      catch (e) { r = { error: e instanceof ErrorHoja ? e.codigo : '#ERROR!' }; }
      enCurso.delete(ref);
    } else r = valorLiteral(crudo);
    // un resultado marcado por un ciclo no se memoiza: depende de desde dónde se empezó
    if (!(r && r.error === '#CIRCULAR!')) memo.set(ref, r);
    return r;
  }

  function evaluarFormula(txt) {
    const t = txt.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\s+/g, '');
    if (!t) throw new ErrorHoja('#ERROR!');
    let i = 0;
    const mal = () => new ErrorHoja('#ERROR!');
    const rx = (re) => { const m = re.exec(t.slice(i)); if (m) i += m[0].length; return m; };

    const celdasDeRango = (a, b) => {
      const f1 = Math.min(a.f, b.f), f2 = Math.max(a.f, b.f), c1 = Math.min(a.c, b.c), c2 = Math.max(a.c, b.c);
      if ((f2 - f1 + 1) * (c2 - c1 + 1) > 50000) throw mal();
      const out = [];
      for (let f = f1; f <= f2; f++) for (let c = c1; c <= c2; c++) out.push(valorCelda(refDe(f, c)));
      return out;
    };

    // argumento de función: un rango devuelve lista de valores; cualquier otra cosa, un número
    const argumento = () => {
      const m = /^\$?[A-Za-z]{1,2}\$?\d{1,4}:\$?[A-Za-z]{1,2}\$?\d{1,4}/.exec(t.slice(i));
      if (m) {
        const [a, b] = m[0].split(':').map(parseRef);
        if (!a || !b) throw mal();
        i += m[0].length;
        const vals = celdasDeRango(a, b);
        const err = vals.find((v) => v && typeof v === 'object');
        if (err) throw new ErrorHoja(err.error);
        return vals.filter((v) => typeof v === 'number');
      }
      return [suma()];
    };

    const primario = () => {
      if (t[i] === '(') { i++; const v = suma(); if (t[i] !== ')') throw mal(); i++; return v; }
      let m = rx(/^\d+(?:\.\d{3})+(?:,\d+)?|^\d+(?:[.,]\d+)?/);
      if (m) return leerNumero(m[0]);
      m = rx(/^([A-Za-zÁÉÍÓÚáéíóú.]{2,12})\(/);
      if (m) {
        const nombre = m[1].toUpperCase().replace(/Í/g, 'I').replace(/Ó/g, 'O').replace(/Á/g, 'A').replace(/É/g, 'E').replace(/Ú/g, 'U');
        const fn = FUNCIONES[nombre];
        if (!fn) throw new ErrorHoja('#NOMBRE?');
        const args = [];
        if (t[i] !== ')') {
          do { args.push(...argumento()); } while ((t[i] === ';' || t[i] === ',') && ++i);
        }
        if (t[i] !== ')') throw mal();
        i++;
        return fn(args);
      }
      m = rx(/^\$?[A-Za-z]{1,2}\$?\d{1,4}/);
      if (m) return numeroDe(evaluarRef(m[0].replace(/\$/g, '').toUpperCase()));
      throw mal();
    };
    const potencia = () => {
      let v = primario();
      while (t[i] === '%') { i++; v /= 100; }
      if (t[i] === '^') { i++; v **= factor(); }
      return v;
    };
    function factor() {
      if (t[i] === '-') { i++; return -factor(); }
      if (t[i] === '+') { i++; return factor(); }
      return potencia();
    }
    const termino = () => {
      let v = factor();
      while (t[i] === '*' || t[i] === '/') {
        const op = t[i++], d = factor();
        if (op === '/' && d === 0) throw new ErrorHoja('#DIV/0!');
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
    if (i < t.length || !Number.isFinite(r)) throw mal();
    return r;
  }

  return { valor: valorCelda };
}

const formatoNumero = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });
/** Texto que se muestra en la celda. */
export function mostrar(valor) {
  if (valor === null || valor === undefined) return '';
  if (typeof valor === 'object') return valor.error;
  return typeof valor === 'number' ? formatoNumero.format(valor) : String(valor);
}
/** Texto que se copia (números sin miles, con coma decimal), para pegarlo en Excel o en la calculadora. */
export const textoParaCopiar = (valor) => (valor === null || valor === undefined ? '' : typeof valor === 'object' ? valor.error : typeof valor === 'number' ? numeroATexto(valor) : String(valor));

/** Suma, promedio y cuántas celdas numéricas hay en un rango. */
export function resumenRango(hoja, a, b) {
  const nums = [];
  for (let f = Math.min(a.f, b.f); f <= Math.max(a.f, b.f); f++) for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) {
    const v = hoja.valor(refDe(f, c));
    if (typeof v === 'number') nums.push(v);
  }
  const suma = nums.reduce((x, y) => x + y, 0);
  return { n: nums.length, suma, promedio: nums.length ? suma / nums.length : 0 };
}

/** Texto tabulado (lo que copia Excel) → matriz de filas × columnas. */
export function parsearTabulado(texto) {
  const filas = String(texto).replace(/\r/g, '').replace(/\n$/, '').split('\n');
  return filas.map((l) => l.split('\t'));
}
