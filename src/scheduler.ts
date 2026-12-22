import { spawn } from 'node:child_process';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { runBetaDaily } from './beta-daily.ts';
import { summarizeMailTransport } from './beta-mail.ts';
import { openDb } from './db.ts';
import { ROOT } from './paths.ts';

export type SchedulerJob = 'pncp_sync' | 'beta_daily';

export type BrtParts = {
  dia: string;
  weekday: number; // 1 = seg .. 7 = dom
  hour: number;
  minute: number;
  isWeekday: boolean;
};

export type SchedulerRunRow = {
  job: SchedulerJob;
  dia: string;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'ok' | 'error';
  resumo: string | null;
};

export type JobExecutionResult = {
  job: SchedulerJob;
  dia: string;
  ran: boolean;
  status?: 'ok' | 'error';
  resumo?: string;
};

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

const brtFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Extrai data, dia da semana e hora atuais em America/Sao_Paulo. */
export function brtNowParts(now: Date = new Date()): BrtParts {
  const parts = brtFormatter.formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const weekday = WEEKDAY_MAP[get('weekday')] ?? 7;
  return {
    dia: `${year}-${month}-${day}`,
    weekday,
    hour,
    minute,
    isWeekday: weekday >= 1 && weekday <= 5,
  };
}

/**
 * Janelas de disparo (seg–sex em Brasília), com janela de catch-up para sobreviver a reinícios:
 * - pncp_sync: 06:15–06:59
 * - beta_daily: 07:00–11:59
 */
export function shouldRunJob(job: SchedulerJob, parts: BrtParts): boolean {
  if (!parts.isWeekday) return false;
  const mins = parts.hour * 60 + parts.minute;
  if (job === 'pncp_sync') return mins >= 6 * 60 + 15 && mins < 7 * 60;
  if (job === 'beta_daily') return mins >= 7 * 60 && mins < 12 * 60;
  return false;
}

export function claimSchedulerJob(db: DatabaseSync, job: SchedulerJob, dia: string, nowIso: string): boolean {
  const res = db
    .prepare(
      `INSERT OR IGNORE INTO scheduler_runs (job, dia, started_at, status)
       VALUES (?, ?, ?, 'running')`,
    )
    .run(job, dia, nowIso);
  return Number(res.changes) === 1;
}

export function finishSchedulerJob(
  db: DatabaseSync,
  job: SchedulerJob,
  dia: string,
  status: 'ok' | 'error',
  resumo: string,
  nowIso: string,
): void {
  db.prepare(
    `UPDATE scheduler_runs
     SET finished_at = ?, status = ?, resumo = ?
     WHERE job = ? AND dia = ?`,
  ).run(nowIso, status, resumo.slice(0, 500), job, dia);
}

export function getSchedulerRun(db: DatabaseSync, job: SchedulerJob, dia: string): SchedulerRunRow | undefined {
  return db
    .prepare(`SELECT * FROM scheduler_runs WHERE job = ? AND dia = ? LIMIT 1`)
    .get(job, dia) as SchedulerRunRow | undefined;
}

function runPncpCollectChild(dia: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const script = path.join(ROOT, 'src', 'collect.ts');
    const child = spawn(process.execPath, ['--import', 'tsx', script, dia, '--no-items'], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-2000);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });

    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`coleta PNCP ${dia} excedeu 20 min`));
    }, 20 * 60 * 1000);
    timeout.unref();

    child.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      if (code === 0) {
        const lastLine = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? `coleta ${dia} ok`;
        resolve(lastLine);
      } else {
        reject(new Error(`collect.ts exit ${code}: ${(stderr || stdout).trim().slice(-250)}`));
      }
    });
  });
}

function resolveBaseUrl(): string {
  if (process.env.BASE_URL?.trim()) return process.env.BASE_URL.trim();
  if (process.env.RAILWAY_PUBLIC_DOMAIN?.trim()) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}`;
  return `http://127.0.0.1:${process.env.PORT ?? '3000'}`;
}

async function defaultRunBetaDaily(dia: string): Promise<string> {
  const report = await runBetaDaily({
    hoje: dia,
    dryRun: false,
    baseUrl: resolveBaseUrl(),
  });
  if (report.skipped) return `pulado (${report.reason})`;
  const summary = `ativos=${report.processed} enviados=${report.sent} ja_enviados=${report.alreadySent} vazios=${report.empty} erros=${report.errors.length}`;
  if (report.errors.length > 0 && report.sent === 0) {
    throw new Error(`${summary} · ${report.errors[0].error}`);
  }
  return summary;
}

export async function runScheduledJobsOnce(opts: {
  now?: Date;
  db?: DatabaseSync;
  runners?: Partial<Record<SchedulerJob, (dia: string) => Promise<string>>>;
} = {}): Promise<JobExecutionResult[]> {
  const now = opts.now ?? new Date();
  const parts = brtNowParts(now);
  const db = opts.db ?? openDb();
  const runners: Record<SchedulerJob, (dia: string) => Promise<string>> = {
    pncp_sync: opts.runners?.pncp_sync ?? runPncpCollectChild,
    beta_daily: opts.runners?.beta_daily ?? defaultRunBetaDaily,
  };

  const results: JobExecutionResult[] = [];

  for (const job of ['pncp_sync', 'beta_daily'] as const) {
    if (!shouldRunJob(job, parts)) continue;

    const claimed = claimSchedulerJob(db, job, parts.dia, now.toISOString());
    if (!claimed) {
      results.push({ job, dia: parts.dia, ran: false });
      continue;
    }

    try {
      const resumo = await runners[job](parts.dia);
      finishSchedulerJob(db, job, parts.dia, 'ok', resumo, new Date().toISOString());
      console.log(`[scheduler] ${job} (${parts.dia}) ok: ${resumo}`);
      results.push({ job, dia: parts.dia, ran: true, status: 'ok', resumo });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finishSchedulerJob(db, job, parts.dia, 'error', msg, new Date().toISOString());
      console.error(`[scheduler] ${job} (${parts.dia}) erro: ${msg}`);
      results.push({ job, dia: parts.dia, ran: true, status: 'error', resumo: msg });
    }
  }

  return results;
}

/**
 * Inicia o agendador em processo (dias úteis, America/Sao_Paulo).
 * Desligável via LNH_ENABLE_SCHEDULER=0. Usa timers .unref() para não segurar shutdown/testes.
 */
export function startScheduler(opts: { intervalMs?: number; initialDelayMs?: number } = {}): () => void {
  if (process.env.LNH_ENABLE_SCHEDULER === '0') {
    return () => {};
  }

  const intervalMs = opts.intervalMs ?? 60_000;
  const initialDelayMs = opts.initialDelayMs ?? 15_000;
  let inFlight = false;
  let stopped = false;

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    void runScheduledJobsOnce()
      .catch((err) => {
        console.error('[scheduler] erro inesperado no tick:', err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        inFlight = false;
      });
  };

  console.log(
    `[scheduler] ativo (America/Sao_Paulo · seg-sex 06:15 coleta PNCP, 07:00 beta:daily · transporte: ${summarizeMailTransport()})`,
  );

  const firstTimer = setTimeout(tick, initialDelayMs);
  firstTimer.unref();
  const loopTimer = setInterval(tick, intervalMs);
  loopTimer.unref();

  return () => {
    stopped = true;
    clearTimeout(firstTimer);
    clearInterval(loopTimer);
  };
}
