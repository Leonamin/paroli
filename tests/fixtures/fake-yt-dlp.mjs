#!/usr/bin/env node
// 테스트용 yt-dlp 대역. 실제 네트워크 없이 진행률·제목을 출력하고 mp4 파일을 만든다.
import { copyFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const output = args[args.indexOf('-o') + 1];
const url = args.at(-1);
const videoId = new URL(url).searchParams.get('v');

if (videoId === 'privateVid1') {
  console.error('ERROR: [youtube] privateVid1: Private video. Sign in if you\'ve been granted access');
  process.exit(1);
}

console.log('PAROLI_TITLE Fake title');
for (const percent of [10, 60, 100, 5, 100]) console.log(`PAROLI_PROGRESS ${percent}.0%`);
// E2E 는 재생 가능한 샘플 영상을, 단위 테스트는 1000바이트 더미를 쓴다.
const target = output.replace('%(ext)s', 'mp4');
if (process.env.PAROLI_FAKE_VIDEO) copyFileSync(process.env.PAROLI_FAKE_VIDEO, target);
else writeFileSync(target, Buffer.alloc(1000, 7));
