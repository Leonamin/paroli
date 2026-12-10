/**
 * YouTube 영상 다운로드 큐 (docs/plans/paroli-server-sync.md).
 *
 * - 같은 영상은 계정과 관계없이 한 번만 받는다. 상태는 videos 테이블에 둔다.
 * - 한 번에 하나씩 yt-dlp 로 받는다. 원본 언어 음성, 720p 이하, H.264 + AAC 를 우선해 mp4 로 합친다.
 *   iOS Safari 가 AV1·VP9 를 못 트는 경우가 있어서 코덱을 고른다.
 * - 서버가 다시 켜지면 끝나지 않은 작업을 다시 큐에 넣는다.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

import { getDb, videosDir } from './db';

export type VideoStatus = 'queued' | 'downloading' | 'ready' | 'failed';

export interface VideoRecord {
  videoId: string;
  status: VideoStatus;
  title: string | null;
  progress: number;
  sizeBytes: number | null;
  error: string | null;
  updatedAt: number;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const JOB_TIMEOUT_MS = 30 * 60 * 1000;

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && VIDEO_ID.test(value);
}

export function videoFilePath(videoId: string): string {
  return path.join(videosDir(), `${videoId}.mp4`);
}

interface Row {
  video_id: string;
  status: VideoStatus;
  title: string | null;
  progress: number;
  size_bytes: number | null;
  error: string | null;
  updated_at: number;
}

function toRecord(row: Row): VideoRecord {
  return {
    videoId: row.video_id,
    status: row.status,
    title: row.title,
    progress: row.progress,
    sizeBytes: row.size_bytes,
    error: row.error,
    updatedAt: row.updated_at,
  };
}

type QueueState = { running: Promise<void> | null; recovered: boolean };
const queue: QueueState = ((globalThis as { __paroliQueue?: QueueState }).__paroliQueue ??= {
  running: null,
  recovered: false,
});

function recoverOnce(): void {
  if (queue.recovered) return;
  queue.recovered = true;
  getDb()
    .prepare(`UPDATE videos SET status = 'queued', progress = 0 WHERE status = 'downloading'`)
    .run();
  if (nextQueued()) void runQueue();
}

export function getVideo(videoId: string): VideoRecord | null {
  recoverOnce();
  const row = getDb().prepare('SELECT * FROM videos WHERE video_id = ?').get(videoId) as
    | Row
    | undefined;
  if (!row) return null;

  // 파일이 지워졌으면 다시 받을 수 있게 실패로 돌린다.
  if (row.status === 'ready' && !existsSync(videoFilePath(videoId))) {
    setStatus(videoId, { status: 'failed', error: '서버에서 파일을 찾지 못했습니다.' });
    return getVideo(videoId);
  }
  return toRecord(row);
}

function setStatus(
  videoId: string,
  patch: Partial<{ status: VideoStatus; title: string | null; progress: number; sizeBytes: number | null; error: string | null }>,
): void {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  const map: Record<string, string> = {
    status: 'status',
    title: 'title',
    progress: 'progress',
    sizeBytes: 'size_bytes',
    error: 'error',
  };
  for (const [key, value] of Object.entries(patch)) {
    fields.push(`${map[key]} = ?`);
    values.push(value as string | number | null);
  }
  fields.push('updated_at = ?');
  values.push(Date.now());
  getDb()
    .prepare(`UPDATE videos SET ${fields.join(', ')} WHERE video_id = ?`)
    .run(...values, videoId);
}

/** 다운로드를 요청한다. 이미 받았거나 받는 중이면 그 상태를 돌려준다. 실패한 것은 다시 시도한다. */
export function requestDownload(videoId: string, userId: string): VideoRecord {
  recoverOnce();
  const existing = getVideo(videoId);
  const now = Date.now();

  if (!existing) {
    getDb()
      .prepare(
        `INSERT INTO videos (video_id, status, progress, requested_by, created_at, updated_at)
         VALUES (?, 'queued', 0, ?, ?, ?)`,
      )
      .run(videoId, userId, now, now);
  } else if (existing.status === 'failed') {
    setStatus(videoId, { status: 'queued', progress: 0, error: null });
  }

  void runQueue();
  return getVideo(videoId)!;
}

function nextQueued(): string | null {
  const row = getDb()
    .prepare(`SELECT video_id FROM videos WHERE status = 'queued' ORDER BY created_at LIMIT 1`)
    .get() as { video_id: string } | undefined;
  return row?.video_id ?? null;
}

/** 대기 중인 작업을 모두 처리한다. 이미 돌고 있으면 그 실행이 끝날 때까지 기다린다. */
export function runQueue(): Promise<void> {
  recoverOnce();
  if (queue.running) return queue.running;
  queue.running = (async () => {
    try {
      for (let videoId = nextQueued(); videoId; videoId = nextQueued()) {
        await downloadOne(videoId);
      }
    } finally {
      queue.running = null;
    }
  })();
  return queue.running;
}

function describeFailure(output: string): string {
  if (/Private video|Sign in to confirm your age|members-only/i.test(output)) {
    return '비공개이거나 로그인이 필요한 영상입니다.';
  }
  if (/Video unavailable|This video is not available/i.test(output)) {
    return '영상을 찾을 수 없습니다.';
  }
  if (/does not pass filter|duration/i.test(output) && /skip/i.test(output)) {
    return '너무 긴 영상입니다.';
  }
  if (/HTTP Error 429|rate.?limit/i.test(output)) {
    return 'YouTube 가 요청을 제한했습니다. 잠시 후 다시 시도해 주세요.';
  }
  return '영상을 받지 못했습니다.';
}

function maxMinutes(): number {
  const value = Number(process.env.PAROLI_MAX_VIDEO_MINUTES);
  return Number.isFinite(value) && value > 0 ? value : 120;
}

function downloadOne(videoId: string): Promise<void> {
  const dir = videosDir();
  const workDir = path.join(dir, `.work-${videoId}`);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  setStatus(videoId, { status: 'downloading', progress: 0, error: null });

  const binary = process.env.PAROLI_YTDLP_PATH || 'yt-dlp';
  const args = [
    '--no-playlist',
    '--newline',
    '--js-runtimes',
    'node',
    '-f',
    'bv*+ba/b',
    '-S',
    // lang: 원본 언어 음성을 먼저 고른다. 자동 더빙 음성으로 받지 않게 한다.
    'lang,res:720,vcodec:h264,acodec:m4a',
    '--merge-output-format',
    'mp4',
    '--remux-video',
    'mp4',
    '--match-filter',
    `duration <= ${Math.round(maxMinutes() * 60)}`,
    '--progress-template',
    'download:PAROLI_PROGRESS %(progress._percent_str)s',
    '--print',
    'before_dl:PAROLI_TITLE %(title)s',
    '--no-simulate',
    '-o',
    path.join(workDir, `${videoId}.%(ext)s`),
    `https://www.youtube.com/watch?v=${videoId}`,
  ];

  return new Promise<void>((resolve) => {
    let output = '';
    let streamIndex = 0;
    let lastPercent = 0;
    let lastWrite = 0;

    const child = spawn(/*turbopackIgnore: true*/ binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => child.kill('SIGKILL'), JOB_TIMEOUT_MS);

    const handleLine = (line: string) => {
      const title = line.match(/^PAROLI_TITLE (.+)$/);
      if (title) {
        setStatus(videoId, { title: title[1].slice(0, 300) });
        return;
      }
      const progress = line.match(/^PAROLI_PROGRESS\s+([\d.]+)%/);
      if (progress) {
        const percent = Number(progress[1]);
        // 영상과 음성을 따로 받으면 진행률이 두 번 0 부터 시작한다. 앞쪽을 영상(80%)으로 본다.
        if (percent + 5 < lastPercent) streamIndex += 1;
        lastPercent = percent;
        const overall = streamIndex === 0 ? percent * 0.8 : 80 + Math.min(percent, 100) * 0.2;
        const now = Date.now();
        if (now - lastWrite > 500) {
          lastWrite = now;
          setStatus(videoId, { progress: Math.min(99, Math.round(overall)) });
        }
        return;
      }
      output += `${line}\n`;
      if (output.length > 20_000) output = output.slice(-10_000);
    };

    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) handleLine(line.trim());
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (buffer) handleLine(buffer.trim());

      const produced = existsSync(workDir)
        ? readdirSync(workDir).find((name) => name.startsWith(`${videoId}.`) && name.endsWith('.mp4'))
        : undefined;

      if (ok && produced) {
        const target = videoFilePath(videoId);
        renameSync(path.join(workDir, produced), target);
        setStatus(videoId, {
          status: 'ready',
          progress: 100,
          sizeBytes: statSync(target).size,
          error: null,
        });
      } else {
        setStatus(videoId, { status: 'failed', progress: 0, error: describeFailure(output) });
      }
      rmSync(workDir, { recursive: true, force: true });
      resolve();
    };

    child.on('error', () => {
      output += 'spawn failed';
      finish(false);
    });
    child.on('close', (code) => finish(code === 0));
  });
}
