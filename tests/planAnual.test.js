import { describe, it, expect, beforeEach } from 'vitest';
import { openDatabase } from '../src/db.js';
import * as repo from '../src/repo.js';
import { sugerir, valorMes, totalesPlan, cambiosAGuardar } from '../src/planAnual.js';

const hist = (...v) => v.map((ejecutado, i) => ({ clave: `2026-${String(i + 1).padStart(2, '0')}`, ejecutado, previsto: 0 }));
const mensual = { presupuestado: 1, monto_estimado: 100_000, periodicidad: 'mensual', cada_meses: 1 };

describe('sugerir', () => {
  it('estable, tendencia, variable, ocasional y poco historial', () => {
    expect(sugerir(mensual, hist(100_000, 101_000, 99_000, 100_000))).toMatchObject({ tipo: 'estable', monto: 100_000 });
    expect(sugerir(mensual, hist(100_000, 100_000, 100_000, 130_000, 140_000, 150_000))).toMatchObject({ tipo: 'tendencia', monto: 140_000 });
    const v = sugerir(mensual, hist(300_000, 500_000, 320_000, 900_000, 310_000));
    expect(v).toMatchObject({ tipo: 'variable', monto: 320_000, confianza: 'baja' });
    expect(v.motivo).toMatch(/abril 2026 fue atípico/);
    expect(sugerir(mensual, hist(0, 0, 60_000, 0, 0, 0))).toMatchObject({ tipo: 'ocasional', monto: 10_000, todos: true });
    expect(sugerir(mensual, hist(500_000))).toMatchObject({ tipo: 'poco', monto: 100_000 });
  });

  it('anual usa el último pago y avisa lo no presupuestado', () => {
    const s = sugerir({ periodicidad: 'anual', presupuestado: 0 }, hist(0, 850_000, 0), { clave: '2026-02', monto: 850_000 });
    expect(s).toMatchObject({ tipo: 'periodico', monto: 850_000 });
    expect(s.aviso).toMatch(/no está presupuestado/);
  });
});

describe('plan anual', () => {
  beforeEach(() => openDatabase(null));
  const hoy = '2026-12-18';

  it('arma el año, aplica cambios y guarda solo ajustes del año', () => {
    const mercado = repo.guardarConcepto({ tipo: 'gasto_variable', nombre: 'Mercado', presupuestado: true, monto_estimado: 900_000 });
    const seguro = repo.guardarConcepto({ tipo: 'gasto_fijo', nombre: 'Seguro', presupuestado: true, periodicidad: 'anual', fecha_pago: '2026-03-10', monto_estimado: 800_000 });
    for (let m = 6; m <= 11; m++) repo.guardarMovimiento({ fecha: `2026-${String(m).padStart(2, '0')}-05`, concepto_id: mercado, monto: 1_000_000 });
    const d = repo.datosPlanAnual(2027, 6, hoy);
    expect(d.historia).toHaveLength(6);
    const [fm, fs] = [mercado, seguro].map((id) => d.filas.find((f) => f.id === id));
    expect(fm.sugerido).toEqual(Array(12).fill(1_000_000));
    expect(fs.sugerido.filter(Boolean)).toEqual([800_000]);
    expect(fs.sugerido[2]).toBe(800_000);

    const cambios = new Map([[mercado, { pct: 10, desde: 2, celdas: { 12: 5 } }]]);
    expect(valorMes(fm, 0, cambios.get(mercado)).valor).toBe(1_000_000);
    expect(valorMes(fm, 1, cambios.get(mercado)).valor).toBe(1_100_000);
    expect(totalesPlan(d.filas, d.ingresos, cambios).gastos[2]).toBe(1_900_000);

    repo.guardarPlanAnual(cambiosAGuardar(d.filas, cambios, new Map([[seguro, 'cero']])));
    expect(repo.presupuestoMes(2027, 2).find((f) => f.id === mercado).previsto).toBe(1_100_000);
    expect(repo.presupuestoMes(2027, 12).find((f) => f.id === mercado).previsto).toBe(5);
    expect(repo.gastosMes(2027, 3).find((f) => f.id === seguro).previsto).toBe(0);
    expect(repo.gastosMes(2028, 3).find((f) => f.id === seguro).previsto).toBe(800_000);
    // al reabrir se ve lo guardado
    const otra = repo.datosPlanAnual(2027, 6, hoy).filas.find((f) => f.id === mercado);
    expect(valorMes(otra, 1)).toEqual({ valor: 1_100_000, origen: 'guardado' });
  });

  it('ignorar no escribe y los meses pasados no se tocan', () => {
    const id = repo.guardarConcepto({ tipo: 'gasto_fijo', nombre: 'Luz', presupuestado: true, monto_estimado: 100 });
    const d = repo.datosPlanAnual(2026, 6, '2026-10-01');
    expect(cambiosAGuardar(d.filas, new Map(), new Map([[id, 'ignorar']]))).toEqual([]);
    expect(cambiosAGuardar(d.filas).map((c) => c.mes)).toEqual([10, 11, 12]);
  });
});
