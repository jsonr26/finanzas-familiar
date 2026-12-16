import { describe, it, expect, beforeEach } from 'vitest';
import { openDatabase } from '../src/db.js';
import { crearXLSX } from '../src/excel.js';
import * as repo from '../src/repo.js';

/** Lee un ZIP sin compresión: { ruta: texto }. */
function leer(bytes) {
  const v = new DataView(bytes.buffer), txt = new TextDecoder(), out = {};
  for (let p = 0; v.getUint32(p, true) === 0x04034b50;) {
    const largo = v.getUint32(p + 18, true), n = v.getUint16(p + 26, true);
    out[txt.decode(bytes.subarray(p + 30, p + 30 + n))] = txt.decode(bytes.subarray(p + 30 + n, p + 30 + n + largo));
    p += 30 + n + largo;
  }
  return out;
}

describe('excel', () => {
  it('escribe texto escapado, números y fechas como valores de Excel', () => {
    const z = leer(crearXLSX([{ nombre: 'Uno', columnas: [{ titulo: 'T', tipo: 'texto' }, { titulo: 'F', tipo: 'fecha' }, { titulo: 'D', tipo: 'dinero' }],
      filas: [['=1+1 <Éxito & "más">', '2026-12-15', 1500], [null, null, 0]] }]));
    const h = z['xl/worksheets/sheet1.xml'];
    expect(h).toContain('=1+1 &lt;Éxito &amp; &quot;más&quot;&gt;');
    expect(h).not.toContain('<f>');
    expect(h).toContain('<c r="B2" s="2"><v>46371</v></c>');
    expect(h).toContain('<c r="C2" s="3"><v>1500</v></c>');
    expect(h).toContain('<c r="C3" s="3"><v>0</v></c>');
    expect(z['xl/workbook.xml']).toContain('name="Uno"');
  });

  describe('hojas de compras', () => {
    beforeEach(() => openDatabase(null));

    it('separa por tarjeta, respeta el orden y solo trae lo que tiene saldo pendiente', () => {
      const visa = repo.crearTarjeta({ nombre: 'Visa' }), master = repo.crearTarjeta({ nombre: 'Master' });
      repo.guardarCompra({ tarjeta_id: visa, fecha: '2026-12-10', descripcion: 'A', monto: 100, num_cuotas: 2 });
      repo.guardarCompra({ tarjeta_id: master, fecha: '2026-10-01', descripcion: 'B', monto: 50, num_cuotas: 1 });
      repo.guardarCompra({ tarjeta_id: visa, fecha: '2026-11-01', descripcion: 'Saldada', monto: 30, num_cuotas: 1 });
      const [q] = repo.cuotasPendientes(visa).filter((x) => x.descripcion === 'A');
      const saldada = repo.cuotasPendientes(visa).find((x) => x.descripcion === 'Saldada');
      repo.pagarCuotas({ ids: [saldada.id], fecha: '2026-12-15', concepto_id: repo.tarjetas().find((t) => t.id === visa).concepto_id });
      repo.pagarCuotas({ ids: [q.id], fecha: '2026-12-15', concepto_id: repo.tarjetas().find((t) => t.id === visa).concepto_id });

      const [compras, cuotas] = repo.hojasCompras();
      expect(compras.filas.map((f) => [f[0], f[2], f[6], f[7]])).toEqual([['Master', 'B', 0, 50], ['Visa', 'A', 1, 50]]);
      expect(repo.hojasCompras({ orden: 'fecha' })[0].filas.map((f) => f[2])).toEqual(['A', 'B']);
      expect(cuotas.filas.filter((f) => f[1] === 'A').map((f) => [f[3], f[4], f[7]])).toEqual([[2, '2027-01-01', 50]]);
      expect(cuotas.filas.map((f) => f[1])).not.toContain('Saldada');
      expect(repo.hojasCompras({ tarjetaId: master })[1].filas).toHaveLength(1);
    });
  });
});
