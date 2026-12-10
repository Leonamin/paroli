#!/usr/bin/env bash
# 배포용 빌드. deploy.conf 의 BUILD 가 부른다.
# 테스트를 통과하면 standalone 서버를 만들고 정적 파일을 옆에 복사한다.
# 빌드가 복사한 .env 는 비밀값이 들어 있을 수 있어 지운다. 실제 설정은 /etc/paroli/paroli.env 에 둔다.
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
rm -rf .next/standalone
PAROLI_STANDALONE=1 pnpm build

cp -r public .next/standalone/
cp -r .next/static .next/standalone/.next/
rm -f .next/standalone/.env .next/standalone/.env.*
