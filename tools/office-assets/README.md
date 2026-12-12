# 사무실 앱 에셋 빌드 도구

사무실 앱(`src/web/public/office/`, `src/web/lib/office/`)의 그림 묶음(아틀라스)과 좌표 데이터를 생성·검증하는 스크립트 모음입니다.

## 디렉토리 역할 분리

| 위치 | 내용 | Git 추적 |
| --- | --- | --- |
| `tools/office-assets/` | 에셋 생성·빌드·검증 스크립트 및 설정 (`cast/`, `kit/`) | 추적 (O) |
| `.local/office-work/` (기본값) | 대용량 sprite-gen 원본·중간 프레임 (`cast/`, `kit/`, `char/`) | 제외 (`.gitignore`) |
| `src/web/public/office/`, `src/web/lib/office/` | 앱이 실제로 읽는 완성 아틀라스·배경·메타데이터 | 추적 (O) |

## 작업 폴더 지정

모든 파이썬·셸 스크립트는 다음 순서로 원본 작업 폴더를 찾습니다.

1. CLI 인자: `--work-dir <경로>` (파이썬 스크립트)
2. 환경변수: `OFFICE_ASSETS_WORK_DIR=<루트 경로>` (하위 `cast/`, `kit/`, `char/` 사용)
3. 기본값: `<저장소 루트>/.local/office-work/{cast|kit}`

`sprite-gen` 실행 파일 경로는 `SPRITE_GEN`, `SPRITE_GEN_PY` 환경변수로 덮어쓸 수 있으며, 캐릭터 화풍 참조 이미지는 `OFFICE_STYLE_REF`(기본 `$WORK_ROOT/char/base-v3.png`)로 지정할 수 있습니다.

## 주요 명령

```bash
# 캐릭터·반려동물 아틀라스 및 office-data.ts / pet-data.ts 재빌드
python tools/office-assets/cast/build_cast.py [--only-avatars | --only-pets] [--preview] [--work-dir <경로>]

# 캐릭터 아틀라스 정합성·기존 몸체 픽셀 보존 검증
python tools/office-assets/cast/validate-atlas-current.py

# 사옥 그림 묶음(kit-<사옥>.png, floors-<사옥>.png, kit-<사옥>.ts) 재빌드
<sprite-gen venv python> tools/office-assets/kit/build_kit.py [--work-dir <경로>] birch|night|oak

# 프롬프트·요청 파일 생성
python tools/office-assets/cast/roster.py
python tools/office-assets/cast/requests.py
python tools/office-assets/kit/make_prompts.py
```
