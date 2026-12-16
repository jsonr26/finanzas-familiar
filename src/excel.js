// Generador mínimo de archivos .xlsx (un ZIP sin compresión con XML dentro). Lógica pura, sin DOM ni librerías.
// hojas: [{ nombre, columnas: [{ titulo, tipo, ancho }], filas: [[valor, …]] }]
// tipo: 'texto' | 'numero' | 'dinero' | 'porcentaje' (fracción) | 'fecha' (AAAA-MM-DD) | 'mes' (AAAA-MM-DD, se ve «dic 2026»).

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** ZIP con los archivos almacenados tal cual: [[ruta, texto]] → Uint8Array. */
function zip(archivos) {
  const utf8 = new TextEncoder();
  const partes = [], central = [];
  let posicion = 0;
  const bloque = (campos) => {
    const out = new Uint8Array(campos.reduce((t, [n]) => t + n, 0));
    const v = new DataView(out.buffer);
    let p = 0;
    for (const [n, x] of campos) { if (n === 2) v.setUint16(p, x, true); else v.setUint32(p, x, true); p += n; }
    return out;
  };
  const FECHA = 0x21; // 1980-01-01: la fecha interna del ZIP no se usa
  for (const [ruta, texto] of archivos) {
    const nombre = utf8.encode(ruta), datos = utf8.encode(texto), crc = crc32(datos);
    // versión, bandera UTF-8, sin compresión, hora, fecha, crc, tamaños y largo del nombre
    const comun = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, FECHA], [4, crc], [4, datos.length], [4, datos.length], [2, nombre.length], [2, 0]];
    const local = bloque([[4, 0x04034b50], ...comun]);
    central.push(bloque([[4, 0x02014b50], [2, 20], ...comun, [2, 0], [2, 0], [2, 0], [4, 0], [4, posicion]]), nombre);
    partes.push(local, nombre, datos);
    posicion += local.length + nombre.length + datos.length;
  }
  const largoCentral = central.reduce((t, x) => t + x.length, 0);
  const fin = bloque([[4, 0x06054b50], [2, 0], [2, 0], [2, archivos.length], [2, archivos.length], [4, largoCentral], [4, posicion], [2, 0]]);
  const todo = [...partes, ...central, fin];
  const out = new Uint8Array(todo.reduce((t, x) => t + x.length, 0));
  todo.reduce((p, x) => { out.set(x, p); return p + x.length; }, 0);
  return out;
}

// XML no admite caracteres de control (salvo tabulador y saltos de línea)
const xml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const letra = (i) => (i >= 26 ? letra(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
/** Número de serie de Excel (días desde 1899-12-30). */
const serie = (iso) => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000);

// índices en cellXfs de ESTILOS
const ENCABEZADO = 1, FECHA_ = 2, ENTERO = 3, DECIMALES = 4, PORCENTAJE = 5, MES = 6;

function celda(ref, valor, tipo) {
  if (valor === null || valor === undefined || valor === '') return '';
  if (tipo === 'fecha' || tipo === 'mes') return `<c r="${ref}" s="${tipo === 'mes' ? MES : FECHA_}"><v>${serie(valor)}</v></c>`;
  if (tipo === 'porcentaje') return `<c r="${ref}" s="${PORCENTAJE}"><v>${Number(valor)}</v></c>`;
  if (tipo === 'dinero') return `<c r="${ref}" s="${Number.isInteger(valor) ? ENTERO : DECIMALES}"><v>${Number(valor)}</v></c>`;
  if (tipo === 'numero') return `<c r="${ref}"><v>${Number(valor)}</v></c>`;
  // texto «en línea»: Excel nunca lo interpreta como fórmula
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xml(valor)}</t></is></c>`;
}

function hojaXML({ columnas, filas }) {
  const ultima = `${letra(columnas.length - 1)}${filas.length + 1}`;
  const cabecera = columnas.map((c, i) => `<c r="${letra(i)}1" s="${ENCABEZADO}" t="inlineStr"><is><t>${xml(c.titulo)}</t></is></c>`).join('');
  const cuerpo = filas.map((f, n) => `<row r="${n + 2}">${columnas.map((c, i) => celda(`${letra(i)}${n + 2}`, f[i], c.tipo)).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${columnas.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.ancho ?? 16}" customWidth="1"/>`).join('')}</cols>
<sheetData><row r="1">${cabecera}</row>${cuerpo}</sheetData>
<autoFilter ref="A1:${ultima}"/>
</worksheet>`;
}

const ESTILOS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="mmm yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7E9F0"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TIPO = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

/** Arma el archivo .xlsx (Uint8Array) con las hojas dadas. */
export function crearXLSX(hojas) {
  const cab = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const rutas = hojas.map((_, i) => `worksheets/sheet${i + 1}.xml`);
  // el filtro automático necesita además su nombre definido en el libro
  const filtros = hojas.map((h, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(h.nombre)}'!$A$1:$${letra(h.columnas.length - 1)}$${h.filas.length + 1}</definedName>`).join('');
  return zip([
    ['[Content_Types].xml', `${cab}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TIPO}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TIPO}.styles+xml"/>${rutas.map((r) => `<Override PartName="/xl/${r}" ContentType="${TIPO}.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${cab}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${cab}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_REL}"><sheets>${hojas.map((h, i) => `<sheet name="${xml(h.nombre)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${filtros}</definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${cab}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rutas.map((r, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="${r}"/>`).join('')}<Relationship Id="rId${rutas.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', ESTILOS],
    ...hojas.map((h, i) => [`xl/${rutas[i]}`, hojaXML(h)]),
  ]);
}
