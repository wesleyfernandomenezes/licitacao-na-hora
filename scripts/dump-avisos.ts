// Lista crua do filterCompany (para a checagem independente do teste do painel).
import { filterCompany } from '../src/filter.ts';
const out: Record<string, unknown> = {};
for (const c of process.argv.slice(2)) {
  const r = await filterCompany(c);
  out[c] = r.alerts.map((a) => ({ uf: a.tender.uf, valor: a.tender.valor_estimado }));
}
console.log(JSON.stringify(out));
