import { describe, it, expect } from 'vitest';
import { valorACopiar } from '../src/copiar.js';

describe('valorACopiar', () => {
  it('quita símbolo y miles', () => {
    expect(valorACopiar('$ 1.234.567')).toBe('1234567');
    expect(valorACopiar('  1.500.000 ')).toBe('1500000');
    expect(valorACopiar('4821')).toBe('4821');
  });
  it('conserva el signo negativo', () => {
    expect(valorACopiar('-$ 45.000')).toBe('-45000');
    expect(valorACopiar('$ -45.000')).toBe('-45000');
  });
  it('porcentajes y decimales', () => {
    expect(valorACopiar('28,59 %')).toMatch(/^28[.,]59$/);
  });
  it('lo que no es una cifra no se copia', () => {
    for (const t of ['Enero 2026', '3/12', '2026-12-01', 'Visa', '', '— ', '5 cuotas']) expect(valorACopiar(t), t).toBeNull();
  });
});
