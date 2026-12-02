import { describe, it, expect } from 'vitest';
import { crearHoja, colNombre, colIndice, parseRef, refDe, mostrar, resumenRango, parsearTabulado, textoParaCopiar } from '../src/hoja.js';

const hoja = (o) => crearHoja(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { v }])));

describe('hoja de cálculo', () => {
  it('nombres de columna y referencias', () => {
    expect([0, 25, 26, 51].map(colNombre)).toEqual(['A', 'Z', 'AA', 'AZ']);
    expect(colIndice('AA')).toBe(26);
    expect(parseRef('b3')).toEqual({ f: 2, c: 1 });
    expect(parseRef('3B')).toBeNull();
    expect(refDe(0, 0)).toBe('A1');
  });

  it('literales: números con las reglas de la app, texto y vacío', () => {
    const h = hoja({ A1: '1.500.000', A2: '12,5', A3: '1.5', A4: '$ 2.000', A5: '10%', A6: 'hola', A7: '-45.000' });
    expect(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'].map(h.valor)).toEqual([1_500_000, 12.5, 1.5, 2000, 0.1, 'hola', -45000, null]);
  });

  it('operaciones, precedencia, paréntesis, porcentaje y potencia', () => {
    const h = hoja({ A1: '=1.200.000 + 350.000 * 2', A2: '=(2+3)*4', A3: '=200*10%', A4: '=2^3^2', A5: '=-A2+1', A6: '=10/4' });
    expect([h.valor('A1'), h.valor('A2'), h.valor('A3'), h.valor('A4'), h.valor('A5'), h.valor('A6')]).toEqual([1_900_000, 20, 20, 512, -19, 2.5]);
  });

  it('referencias, rangos y funciones', () => {
    const h = hoja({ A1: '10', A2: '20', A3: 'texto', A4: '30', B1: '=SUMA(A1:A4)', B2: '=PROMEDIO(A1:A4)', B3: '=MAX(A1:A4;5)', B4: '=MIN(A1:A2)',
      B5: '=CONTAR(A1:A4)', B6: '=A1+A2*2', B7: '=REDONDEAR(10/3;2)', B8: '=sum(A1,A2)', B9: '=SUMA(A1:A2;A4)' });
    expect(['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9'].map(h.valor)).toEqual([60, 20, 30, 10, 3, 50, 3.33, 30, 60]);
  });

  it('las referencias se recalculan encadenadas', () => {
    const h = hoja({ A1: '5', A2: '=A1*2', A3: '=A2+A1' });
    expect(h.valor('A3')).toBe(15);
  });

  it('errores: división por cero, texto, ciclo, nombre y sintaxis', () => {
    const h = hoja({ A1: '=1/0', A2: 'x', A3: '=A2+1', A4: '=A5', A5: '=A4', A6: '=FOO(1)', A7: '=2+', A8: '=A1+1', B1: '=SUMA(A1:A2)' });
    expect(h.valor('A1')).toEqual({ error: '#DIV/0!' });
    expect(h.valor('A3')).toEqual({ error: '#VALOR!' });
    expect(h.valor('A4')).toEqual({ error: '#CIRCULAR!' });
    expect(h.valor('A5')).toEqual({ error: '#CIRCULAR!' });
    expect(h.valor('A6')).toEqual({ error: '#NOMBRE?' });
    expect(h.valor('A7')).toEqual({ error: '#ERROR!' });
    expect(h.valor('A8')).toEqual({ error: '#DIV/0!' });
    expect(h.valor('B1')).toEqual({ error: '#DIV/0!' });
  });

  it('mostrar, copiar, resumen y pegado tabulado', () => {
    const h = hoja({ A1: '1234567.891', A2: '=A1*2', B1: '3', B2: 'a' });
    expect(mostrar(1234567.891)).toBe('1.234.567,89');
    expect(mostrar(null)).toBe('');
    expect(mostrar({ error: '#REF!' })).toBe('#REF!');
    expect(textoParaCopiar(12.5)).toBe('12,5');
    const r = resumenRango(h, { f: 0, c: 0 }, { f: 1, c: 1 });
    expect(r.n).toBe(3);
    expect(parsearTabulado('1\t2\r\n3\t4\n')).toEqual([['1', '2'], ['3', '4']]);
  });
});
