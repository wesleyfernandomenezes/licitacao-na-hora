/** Dia útil brasileiro: pula sábado, domingo e feriados nacionais. */

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseIsoDate(s: string): Date {
  const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) throw new Error(`Data inválida: ${s}`);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** Domingo de Páscoa (algoritmo gregoriano anônimo). */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function shift(d: Date, days: number): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + days);
  return x;
}

/** Feriados nacionais (lei federal), inclusive móveis ligados à Páscoa. */
export function nationalHolidays(year: number): Set<string> {
  const easter = easterSunday(year);
  const dates = [
    `${year}-01-01`, // Confraternização Universal
    isoDate(shift(easter, -48)), // segunda de Carnaval (facultativo, mas o serviço público em regra não abre)
    isoDate(shift(easter, -47)), // terça de Carnaval
    isoDate(shift(easter, -2)), // Paixão de Cristo
    `${year}-04-21`, // Tiradentes
    `${year}-05-01`, // Dia do Trabalho
    isoDate(shift(easter, 60)), // Corpus Christi (ponto facultativo frequente)
    `${year}-09-07`, // Independência
    `${year}-10-12`, // Nossa Senhora Aparecida
    `${year}-11-02`, // Finados
    `${year}-11-15`, // Proclamação da República
    `${year}-11-20`, // Consciência Negra (Lei 14.759/2023)
    `${year}-12-25`, // Natal
  ];
  return new Set(dates);
}

export function isWeekend(d: Date): boolean {
  const w = d.getDay();
  return w === 0 || w === 6;
}

export function isBusinessDay(d: Date): boolean {
  if (isWeekend(d)) return false;
  return !nationalHolidays(d.getFullYear()).has(isoDate(d));
}

export function nextBusinessDay(d: Date): Date {
  let x = shift(d, 1);
  while (!isBusinessDay(x)) x = shift(x, 1);
  return x;
}

export function formatBrDate(s: string): string {
  const d = parseIsoDate(s);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}
