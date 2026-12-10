import sys
sys.path.insert(0, 'output')
from patchlib import Patch
P = Patch('src/web/lib/note-images.ts')
P.rep(''' *  브라우저의 "이미지 복사"처럼 글이 없거나 주소 한 줄뿐이면 그림을 쓴다. */''', ''' *  브라우저의 "이미지 복사"처럼 글이 없거나, 주소·그림 파일 이름(탐색기에서 복사한 파일) 한 줄뿐이면 그림을 쓴다. */''')
P.rep('''  return !text || /^https?:\/\/\S+$/.test(text) ? files : [];''', '''  return !text || /^https?:\/\/\S+$/.test(text) || /^[^\n]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(text) ? files : [];''')
P.save()
