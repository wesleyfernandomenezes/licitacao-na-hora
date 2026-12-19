/** GET /termos: lê copy-termos.md (Markdown simples) e mostra no visual da Política de Privacidade. */
import fs from 'node:fs';
import { esc, layout } from './pages.ts';

export const TERMOS_PATH = process.env.LNH_TERMOS_PATH ?? '/workspace/licitacoes/copy-termos.md';

/** Negrito, links [texto](url) e marcadores [..] em amarelo. Entrada já escapada. */
function inline(s: string): string {
  return esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((\/[^)\s]*|https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\[([^\]]+)\](?!\()/g, '<span class="marca">[$1]</span>')
    .replace(/([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g, '<a href="mailto:$1">$1</a>');
}

/** Markdown mínimo: #, ##, listas com "-", citação ">", parágrafos. Para antes de "## Notas para o dono". */
export function mdToHtml(md: string): string {
  const out: string[] = [];
  let lista = false;
  const fecha = () => { if (lista) out.push('</ul>'); lista = false; };
  for (const raw of md.split(/\r?\n/)) {
    const l = raw.trim();
    if (/^##\s+Notas para o dono/i.test(l)) break;
    if (/^---+$/.test(l)) { fecha(); continue; }
    if (!l) { fecha(); continue; }
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^(#{1,3})\s+(.*)$/))) { fecha(); const n = m[1].length; out.push(`<h${n}>${inline(m[2])}</h${n}>`); continue; }
    if ((m = l.match(/^[-*]\s+(.*)$/))) { if (!lista) out.push('<ul>'); lista = true; out.push(`<li>${inline(m[1])}</li>`); continue; }
    fecha();
    if ((m = l.match(/^>\s?(.*)$/))) { out.push(`<p class="nota">${inline(m[1])}</p>`); continue; }
    out.push(`<p>${inline(l)}</p>`);
  }
  fecha();
  return out.join('\n');
}

export function termosPage(file = TERMOS_PATH): string {
  let md: string | null = null;
  try {
    md = fs.readFileSync(file, 'utf8');
  } catch {
    md = null;
  }
  const inner = md
    ? mdToHtml(md)
    : '<h1>Termos de Uso em preparação</h1><p>Os Termos de Uso da Licitação na Hora estão sendo finalizados. Dúvidas: <a href="mailto:wesfdemenezes@gmail.com">wesfdemenezes@gmail.com</a>.</p>';
  return layout({
    title: 'Termos de Uso · Licitação na Hora',
    body: `${md ? '<div class="faixa-rascunho" role="note">Rascunho: há campos pendentes de preenchimento pelo responsável</div>' : ''}
    <article class="bloco politica"><div class="wrap narrow">${inner}</div></article>`,
  });
}
