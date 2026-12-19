const UA = 'radar-licitacoes-mvp/0.1 (local collector; polite retries)';

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function getJson(
  url: string,
  opts: { attempts?: number; firstDelayMs?: number } = {},
): Promise<{ status: number; json: unknown }> {
  const attempts = opts.attempts ?? 8;
  let delay = opts.firstDelayMs ?? 1000;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': UA },
      });
      if (res.status === 429 || res.status >= 500) {
        const ra = res.headers.get('retry-after');
        const wait =
          ra && /^\d+$/.test(ra) ? Number(ra) * 1000 : delay;
        await sleep(wait);
        delay = Math.min(delay * 2, 30_000);
        continue;
      }
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = { parseError: true, text: text.slice(0, 500) };
      }
      return { status: res.status, json };
    } catch (err) {
      lastErr = err;
      await sleep(delay);
      delay = Math.min(delay * 2, 30_000);
    }
  }
  throw new Error(`Falha após ${attempts} tentativas: ${url} (${String(lastErr)})`);
}
