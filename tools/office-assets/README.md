# 사무실 앱 에셋 빌드 도구

사무실 앱(`src/web/public/office/`, `src/web/lib/office/`)의 그림 묶음(아틀라스)과 좌표 데이터를 생성·검증하는 스크립트와 그 원본입니다.

## 다른 환경에서 무엇이 필요한가

| 하려는 일 | 필요한 것 | 어디에 있나 |
| --- | --- | --- |
| Relay 설치·실행 | 완성된 그림 12장과 좌표 데이터 | `src/web/public/office/`, `src/web/lib/office/`. 빌드할 때 `relay.exe`에 들어가므로 설치한 PC에는 따로 둘 것이 없다 |
| 그림 묶음 다시 빌드 | 잘라 낸 시트, 동작 프레임, 옛 몸체 아틀라스 | `sources/`(Git으로 관리). 저장소만 받으면 된다 |
| 그림 새로 생성 | `sprite-gen`과 Codex 로그인, 화풍 참조 그림 | 참조 그림은 `sources/char/base-v3.png`. `sprite-gen`은 PC마다 설치한다 |

`sources/`만으로 다시 빌드한 결과는 지금 앱의 그림·좌표와 픽셀 단위까지 같다(2026-12-12 확인).

## 폴더

| 위치 | 내용 | Git |
| --- | --- | --- |
| `tools/office-assets/cast/`, `kit/` | 생성·빌드·검증 스크립트 | 추적 |
| `tools/office-assets/sources/` | 다시 빌드할 때 읽는 원본만. 캐릭터·반려동물 프레임(`cast/*/*/run1/frames`), 사옥 시트(`kit/<사옥>/*_cut.png`·`textures.png`), 스크립트로 만들지 않는 프롬프트(`kit/backdrop`, `kit/birch2`) | 추적 |
| `.local/office-work/` | 새 그림을 생성할 때 쓰는 작업 폴더. 원본 시트·로그·미리 보기가 쌓이며 지워도 된다 | 제외 |

`.local/office-work`에는 앱이나 빌드가 기대는 것이 없습니다. 예전 생성 과정의 중간 그림이 필요하면 Git 이력에서 꺼냅니다: `git archive 5b8dd7d output/office/cast | tar -x -C <빈 폴더>`.

## 다시 빌드하기

```bash
# 파이썬에 numpy·Pillow가 있어야 한다. 사옥 묶음은 sprite-gen의 venv 파이썬으로 돌린다
python tools/office-assets/cast/build_cast.py [--only-avatars | --only-pets] [--preview]   # worker.png·pets.png와 office-data.ts·pet-data.ts
<sprite-gen venv python> tools/office-assets/kit/build_kit.py birch|night|oak              # kit-<사옥>.png·floors-<사옥>.png·kit-<사옥>.ts
python tools/office-assets/cast/validate-atlas-current.py                                  # 캐릭터 아틀라스 정합성, 기존 몸체가 그대로인지
```

빌드는 늘 `sources/`를 읽습니다. 작업 폴더의 그림으로 시험해 보려면 `--work-dir <cast 또는 kit 폴더>`를 붙입니다.

## 새 그림 만들기

```bash
python tools/office-assets/cast/roster.py            # 캐릭터·반려동물 프롬프트
python tools/office-assets/cast/requests.py          # 동작 요청 파일
bash tools/office-assets/cast/gen_bases.sh v1 <키>   # 정지 그림
bash tools/office-assets/cast/motion_all.sh v1 <키>  # 동작 프레임
python tools/office-assets/kit/make_prompts.py       # 사옥 시트 프롬프트
sh tools/office-assets/kit/gen_theme.sh <사옥> <참조 그림>
python tools/office-assets/collect_sources.py        # 빌드에 필요한 파일만 sources/로 옮겨 담기 → 다시 빌드 → 함께 커밋
```

- 작업 폴더는 `.local/office-work`이고 `OFFICE_ASSETS_WORK_DIR=<루트>`로 바꿀 수 있습니다(하위 `cast/`·`kit/`).
- `sprite-gen` 실행 파일은 `SPRITE_GEN`·`SPRITE_GEN_PY`, 화풍 참조 그림은 `OFFICE_STYLE_REF`로 바꿉니다.
- 사옥 배경(`backdrop-*.webp`)은 `sources/kit/backdrop/{night,oak}.prompt.txt`와 `sources/kit/birch2/backdrop.prompt.txt`로 `sprite-gen gen`을 돌려 만들고 webp로 바꾼 것입니다.
