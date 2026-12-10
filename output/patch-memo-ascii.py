import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/index.ts')
P.rep('process.stdout.write(c.optsWithGlobals().json ? `${JSON.stringify(data)}\n` : text.replace(/\n*$/, "\n"));\n  });\nconst withText',
      'process.stdout.write(c.optsWithGlobals().json ? `${asciiJson(data)}\n` : text.replace(/\n*$/, "\n"));\n  });\nconst withText')
P.rep('/** 메모 목록 하나로 찾기·검색을 한다.', '''/** 한글 등 ASCII 밖 글자를 \\uXXXX로 적은 JSON. Windows PowerShell 5.1은 다른 프로그램의 출력을 시스템 코드 페이지(CP949 등)로 읽어
 *  UTF-8 한글을 깨뜨리는데, 에이전트가 그 값을 고쳐 메모 API로 돌려보내면 메모가 망가진다. 이렇게 적으면 어느 셸에서 읽어도 같은 값이다. */
const asciiJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** 메모 목록 하나로 찾기·검색을 한다.''')
P.save()
